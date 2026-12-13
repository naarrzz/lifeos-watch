// Google bits: Firestore REST (as the service account), and checking a Firebase ID token from the web apps.

const enc = new TextEncoder();
const b64url = s => btoa(s).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
const b64urlBytes = bytes => b64url(String.fromCharCode(...new Uint8Array(bytes)));
const fromB64url = s => Uint8Array.from(atob(s.replace(/-/g, "+").replace(/_/g, "/") + "===".slice((s.length + 3) % 4)), c => c.charCodeAt(0));
const jsonPart = s => JSON.parse(new TextDecoder().decode(fromB64url(s)));

// ---------- Firestore values ----------
export function toValue(v) {
  if (v === null || v === undefined) return { nullValue: null };
  if (typeof v === "boolean") return { booleanValue: v };
  if (typeof v === "number") return Number.isInteger(v) ? { integerValue: String(v) } : { doubleValue: v };
  if (typeof v === "string") return { stringValue: v };
  if (Array.isArray(v)) return { arrayValue: { values: v.map(toValue) } };
  return { mapValue: { fields: toFields(v) } };
}
export const toFields = o => Object.fromEntries(Object.entries(o).filter(([, v]) => v !== undefined).map(([k, v]) => [k, toValue(v)]));
export function fromValue(v) {
  if ("nullValue" in v) return null;
  if ("booleanValue" in v) return v.booleanValue;
  if ("integerValue" in v) return Number(v.integerValue);
  if ("doubleValue" in v) return v.doubleValue;
  if ("stringValue" in v) return v.stringValue;
  if ("timestampValue" in v) return Date.parse(v.timestampValue);
  if ("arrayValue" in v) return (v.arrayValue.values || []).map(fromValue);
  if ("mapValue" in v) return fromFields(v.mapValue.fields || {});
  return null;
}
export const fromFields = f => Object.fromEntries(Object.entries(f || {}).map(([k, v]) => [k, fromValue(v)]));

// ---------- service account → access token ----------
let cached = null;
async function accessToken(sa) {
  if (cached && cached.exp > Date.now() + 60000) return cached.token;
  const now = Math.floor(Date.now() / 1000);
  const head = b64url(JSON.stringify({ alg: "RS256", typ: "JWT" }));
  const body = b64url(JSON.stringify({ iss: sa.client_email, scope: "https://www.googleapis.com/auth/datastore", aud: "https://oauth2.googleapis.com/token", iat: now, exp: now + 3600 }));
  const pem = sa.private_key.replace(/-----[^-]+-----/g, "").replace(/\s+/g, "");
  const key = await crypto.subtle.importKey("pkcs8", Uint8Array.from(atob(pem), c => c.charCodeAt(0)), { name: "RSASSA-PKCS1-v1_5", hash: "SHA-256" }, false, ["sign"]);
  const sig = b64urlBytes(await crypto.subtle.sign("RSASSA-PKCS1-v1_5", key, enc.encode(head + "." + body)));
  const r = await fetch("https://oauth2.googleapis.com/token", {
    method: "POST", headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: "grant_type=urn%3Aietf%3Aparams%3Aoauth%3Agrant-type%3Ajwt-bearer&assertion=" + head + "." + body + "." + sig
  });
  const j = await r.json();
  if (!j.access_token) throw new Error("token: " + (j.error_description || j.error || r.status));
  cached = { token: j.access_token, exp: Date.now() + j.expires_in * 1000 };
  return cached.token;
}

// Minimal Firestore client. Paths are relative to /documents, e.g. "users/abc/state/current".
export function firestore(saJson) {
  const sa = typeof saJson === "string" ? JSON.parse(saJson) : saJson;
  const db = "projects/" + sa.project_id + "/databases/(default)/documents";
  const base = "https://firestore.googleapis.com/v1/" + db;
  const call = async (method, url, body) => {
    const r = await fetch(url, { method, headers: { Authorization: "Bearer " + await accessToken(sa), "Content-Type": "application/json" }, body: body && JSON.stringify(body) });
    const j = await r.json().catch(() => ({}));
    if (!r.ok) { const e = new Error("firestore " + r.status + ": " + ((j.error && j.error.message) || "")); e.status = r.status; e.code = j.error && j.error.status; throw e; }
    return j;
  };
  const name = path => db + "/" + path;
  return {
    projectId: sa.project_id,
    // { path: { data, updateTime } | null }
    async getMany(paths) {
      if (!paths.length) return {};
      const out = {};
      const res = await call("POST", base + ":batchGet", { documents: paths.map(name) });
      res.forEach(x => {
        const p = (x.found ? x.found.name : x.missing).slice(db.length + 1);
        out[p] = x.found ? { data: fromFields(x.found.fields), updateTime: x.found.updateTime } : null;
      });
      return out;
    },
    async get(path) { return (await this.getMany([path]))[path]; },
    async list(path, pageSize = 300) {
      const j = await call("GET", base + "/" + path + "?pageSize=" + pageSize);
      return (j.documents || []).map(d => ({ id: d.name.split("/").pop(), data: fromFields(d.fields) }));
    },
    // writes: [{ path, data, mask?: [fields], updateTime?: string, mustNotExist?: bool }]
    async commit(writes) {
      return call("POST", base + ":commit", {
        writes: writes.map(w => Object.assign(
          { update: { name: name(w.path), fields: toFields(w.data) } },
          w.mask ? { updateMask: { fieldPaths: w.mask } } : {},
          w.updateTime ? { currentDocument: { updateTime: w.updateTime } } : w.mustNotExist ? { currentDocument: { exists: false } } : {}
        ))
      });
    }
  };
}

// ---------- Firebase ID token (from the signed-in web app) ----------
let jwks = null;
export async function verifyIdToken(token, projectId) {
  const parts = String(token || "").split(".");
  if (parts.length !== 3) return null;
  let head, body;
  try { head = jsonPart(parts[0]); body = jsonPart(parts[1]); } catch (e) { return null; }
  const now = Date.now() / 1000;
  if (head.alg !== "RS256" || body.aud !== projectId || body.iss !== "https://securetoken.google.com/" + projectId) return null;
  if (!(body.exp > now) || !(body.iat <= now + 300) || !body.sub) return null;
  if (!jwks || jwks.exp < Date.now() || !jwks.keys.some(k => k.kid === head.kid)) {
    const r = await fetch("https://www.googleapis.com/service_accounts/v1/jwk/securetoken@system.gserviceaccount.com");
    jwks = { keys: (await r.json()).keys || [], exp: Date.now() + 3600000 };
  }
  const jwk = jwks.keys.find(k => k.kid === head.kid);
  if (!jwk) return null;
  const key = await crypto.subtle.importKey("jwk", jwk, { name: "RSASSA-PKCS1-v1_5", hash: "SHA-256" }, false, ["verify"]);
  const ok = await crypto.subtle.verify("RSASSA-PKCS1-v1_5", key, fromB64url(parts[2]), enc.encode(parts[0] + "." + parts[1]));
  return ok ? { uid: body.sub, email: body.email || "", name: body.name || "" } : null;
}
