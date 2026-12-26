// LifeOS watch API (Cloudflare Worker) for the Zepp OS app on the Amazfit Bip 6.
// The watch has no internet: the Zepp phone app's side service calls this, and this reads and writes Firestore
// for the paired account only, with a service account (secret FIREBASE_SA).
//
// Pairing (one time):
//   POST /pair/start   Bearer <Firebase ID token>   → { code, exp }      6 digits, 10 minutes, from Time Log or Pera Settings
//   POST /pair/claim   { code }                     → { token, name }     the Zepp settings page trades the code for a watch token
//   POST /pair/revoke  Bearer <Firebase ID token>   → { ok }              Disconnect watch: every watch token of that account stops working
// iPhone app (one token per phone, so a shortcut or widget tap is saved without opening the app):
//   POST /phone/token  Bearer <Firebase ID token>, { device }   → { token }    replaces that phone's older token
//   POST /phone/revoke Bearer <Firebase ID token>, { device }   → { ok }       sign out
//   POST /tl/queue     Bearer <phone token>, { taps: [{ kind, tile, sub?, kasabay?, at }] }   → { done: [at] }
//                      The only thing a phone token can do: it reads nothing back.
// Watch (Bearer <watch token>):
//   GET  /tl                                        → { cats, current }
//   POST /tl/tap       { cat }                      → { current }         tap a tile: switch to it, or stop it if it's the running one
//   POST /tl/sub       { sub }                      → { current }         set the running tile's Specifically label (same label or null clears it)
//   GET  /pera                                      → { cats, accs, lastAcc }   names only, never balances
//   POST /pera/add     { amt, cat, acc, note? }          → { ok, id }
// Claude (Time Log MCP server, see mcp.js):
//   POST /mcp/claim    { code }                     → { key }             same 6-digit code as the watch
//   POST /mcp/<key>                                 MCP Streamable HTTP (connector URL)
import { firestore, verifyIdToken } from "./google.js";
import { parseCurrent, currentBody, keysFor, keyOf, midnight, nextMidnight, tap, applyTaps, subsOf, pickSub, DAY } from "./tl.js";
import { mcpClaim, mcpFetch } from "./mcp.js";

const WATCH_ROUTES = ["/tl", "/tl/tap", "/tl/sub", "/pera", "/pera/add"];
const CODE_TTL = 10 * 60000, VERSION = "watch-0.1.0";
const LIQUID = ["cash", "wallet", "savings"];
// Pera's built-in expense categories (pera/parse.js), for an account that never changed them.
export const PERA_EXP = ["Food & coffee", "Transport", "Bills & subs", "Gym & supps", "Dates", "Family", "School & license", "Shopping", "Vape", "Gifts & lent", "Fees", "Debt payments", "Other"];

const CORS = { "Access-Control-Allow-Origin": "*", "Access-Control-Allow-Methods": "GET, POST, OPTIONS", "Access-Control-Allow-Headers": "Content-Type, Authorization" };
const json = (o, status = 200) => new Response(JSON.stringify(o), { status, headers: { "Content-Type": "application/json", "Cache-Control": "no-store", ...CORS } });
const hex = buf => [...new Uint8Array(buf)].map(b => b.toString(16).padStart(2, "0")).join("");
export const sha = async s => hex(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(s)));
export const newToken = () => btoa(String.fromCharCode(...crypto.getRandomValues(new Uint8Array(32)))).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
export const newCode = () => String(crypto.getRandomValues(new Uint32Array(1))[0] % 1e6).padStart(6, "0");
const bearer = req => (req.headers.get("Authorization") || "").replace(/^Bearer\s+/i, "");
const uidOk = uid => /^[A-Za-z0-9]{10,128}$/.test(uid);

// ---------- pairing ----------
export async function pairStart(env, user, now = Date.now()) {
  await env.DB.prepare("DELETE FROM codes WHERE uid = ? OR exp < ?").bind(user.uid, now).run();
  for (let i = 0; i < 5; i++) {
    const code = newCode();
    const r = await env.DB.prepare("INSERT OR IGNORE INTO codes (code, uid, name, exp) VALUES (?, ?, ?, ?)").bind(code, user.uid, user.name || user.email || "", now + CODE_TTL).run();
    if (r.meta.changes) return { code, exp: now + CODE_TTL };
  }
  throw new Error("no free code");
}
export async function pairClaim(env, code, now = Date.now()) {
  if (!/^\d{6}$/.test(String(code || ""))) return null;
  const row = await env.DB.prepare("SELECT uid, name, exp FROM codes WHERE code = ?").bind(code).first();
  if (!row) return null;
  await env.DB.prepare("DELETE FROM codes WHERE code = ?").bind(code).run();   // one use only
  if (row.exp < now) return null;
  const token = newToken();
  await env.DB.prepare("INSERT INTO tokens (hash, uid, created, last_used) VALUES (?, ?, ?, ?)").bind(await sha(token), row.uid, now, now).run();
  return { token, name: row.name };
}
export async function watchUid(env, token, now = Date.now()) {
  if (!token || token.length < 40) return null;
  const h = await sha(token);
  const row = await env.DB.prepare("SELECT uid FROM tokens WHERE hash = ?").bind(h).first();
  if (!row) return null;
  await env.DB.prepare("UPDATE tokens SET last_used = ? WHERE hash = ?").bind(now, h).run();
  return row.uid;
}

// ---------- iPhone ----------
export async function phoneToken(env, uid, device, now = Date.now()) {
  const token = newToken();
  await env.DB.prepare("DELETE FROM phone_tokens WHERE uid = ? AND device = ?").bind(uid, device).run();
  await env.DB.prepare("INSERT INTO phone_tokens (hash, uid, device, created, last_used) VALUES (?, ?, ?, ?, ?)").bind(await sha(token), uid, device, now, now).run();
  return { token };
}
export async function phoneUid(env, token, now = Date.now()) {
  if (!token || token.length < 40) return null;
  const h = await sha(token);
  const row = await env.DB.prepare("SELECT uid FROM phone_tokens WHERE hash = ?").bind(h).first();
  if (!row) return null;
  await env.DB.prepare("UPDATE phone_tokens SET last_used = ? WHERE hash = ?").bind(now, h).run();
  return row.uid;
}

/** What this account has connected, for Pera's delete screen. */
export async function connections(env, uid) {
  const has = async table => !!(await env.DB.prepare(`SELECT uid FROM ${table} WHERE uid = ?`).bind(uid).first());
  return { watch: await has("tokens"), claude: await has("mcp_keys") };
}
/** Settings › Delete my whole account: every watch token, phone token, pairing code and Claude key of this account stops working. */
export async function forgetAccount(env, uid) {
  for (const table of ["codes", "tokens", "mcp_keys", "phone_tokens"]) await env.DB.prepare(`DELETE FROM ${table} WHERE uid = ?`).bind(uid).run();
}

// ---------- Time Log ----------
const curOut = c => c && Object.assign({ cat: c.cat, start: c.start }, c.sub ? { sub: c.sub } : {});
export async function tlGet(fs, uid) {
  const root = "users/" + uid;
  const got = await fs.getMany([root + "/state/categories", root + "/state/current"]);
  const catDoc = got[root + "/state/categories"];
  const cats = ((catDoc && catDoc.data.list) || []).filter(c => !c.hidden).map(c => ({ id: c.id, name: c.name, c: c.c, subs: subsOf(c).slice(0, 12) }));
  const cur = parseCurrent(got[root + "/state/current"] && got[root + "/state/current"].data);
  return { cats, current: curOut(cur) };
}
export const tlTap = (fs, uid, cat, now = Date.now()) => tlChange(fs, uid, now, (days, current) => tap(days, current, cat, now));
// Specifically for the running tile. Only labels that tile offers are taken.
export async function tlSub(fs, uid, sub, now = Date.now()) {
  const root = "users/" + uid;
  const catDoc = await fs.get(root + "/state/categories");
  const list = (catDoc && catDoc.data.list) || [];
  return tlChange(fs, uid, now, (days, current) => {
    if (!current) return { error: "not_running" };
    if (sub && !subsOf(list.find(c => c.id === current.cat)).includes(sub)) return { error: "sub" };
    return pickSub(days, current, sub, now);
  });
}
// Taps from the iPhone's widget and shortcuts. Every tap that comes back in `done` is dealt with (logged, or left out
// as old news), so the phone can forget it. Anything else stays on the phone and goes in when the app opens.
const TAP_MAX_AGE = 7 * DAY, ID = /^[\w-]{1,40}$/;
export function cleanTaps(list, now) {
  return (Array.isArray(list) ? list : []).slice(0, 50).filter(q => q && Number.isFinite(q.at) && q.at > now - TAP_MAX_AGE && q.at <= now + 2 * 60000
    && (q.kind === "stop" || (q.kind === "start" && ID.test(String(q.tile || "")))))
    .map(q => ({ id: q.at, at: Math.floor(Math.min(q.at, now)), kind: q.kind, tile: q.tile, sub: typeof q.sub === "string" && q.sub.length <= 40 ? q.sub : null,
      kasabay: (Array.isArray(q.kasabay) ? q.kasabay : []).filter(k => ID.test(String(k))).slice(0, 12) }));
}
export async function tlQueue(fs, uid, list, now = Date.now()) {
  const taps = cleanTaps(list, now);
  if (!taps.length) return { done: [] };
  const root = "users/" + uid;
  const got = await fs.getMany([root + "/state/categories", root + "/state/schedules"]);
  const listOf = p => { const d = got[root + p]; return d && Array.isArray(d.data.list) && d.data.list.length ? d.data.list : null; };
  const since = [];
  for (let d = midnight(Math.min(...taps.map(q => q.at))); d <= now; d = nextMidnight(d)) since.push(keyOf(d));
  await tlChange(fs, uid, now, (days, current) => applyTaps(days, current, taps, listOf("/state/categories"), listOf("/state/schedules")), since, PHONE);
  return { done: taps.map(q => q.id) };
}
const WATCH = { id: "watch", name: "Bip 6" }, PHONE = { id: "phone", name: "iPhone shortcut" };
// Read the running tile and the days it touches (plus `also`), let `fn` change them, write back. Retries on a clash.
async function tlChange(fs, uid, now, fn, also = [], from = WATCH) {
  const root = "users/" + uid;
  for (let attempt = 0; attempt < 3; attempt++) {
    const curDoc = await fs.get(root + "/state/current");
    const current = parseCurrent(curDoc && curDoc.data);
    const keys = [...new Set(keysFor(current, now).concat(also))];
    const got = await fs.getMany(keys.map(k => root + "/days/" + k));
    const days = {}, meta = {};
    keys.forEach(k => {
      const d = got[root + "/days/" + k];
      meta[k] = d ? d.updateTime : null;
      days[k] = { sessions: (d && d.data.sessions) || [], kasabay: (d && d.data.kasabay) || [] };
    });
    const res = fn(days, current);
    if (res.error) return res;
    if (res.same) return { current: curOut(res.current) };
    const writes = [];
    res.touched.forEach(k => {
      const path = root + "/days/" + k;
      writes.push({ path, data: { date: k, by: "main", sessions: days[k].sessions, kasabay: days[k].kasabay }, mask: ["date", "by", "sessions", "kasabay"], updateTime: meta[k] || undefined, mustNotExist: !meta[k] });
      writes.push({ path: path + "/history/" + from.id + "-" + now.toString(36), data: { at: now, device: from.id, deviceName: from.name, app: VERSION, sessions: days[k].sessions, kasabay: days[k].kasabay } });
    });
    writes.push({ path: root + "/state/current", data: currentBody(res.current), updateTime: curDoc ? curDoc.updateTime : undefined, mustNotExist: !curDoc });
    try {
      await fs.commit(writes);
      return { current: curOut(res.current) };
    } catch (e) {
      // Someone else changed a day or the running tile at the same time: read again and redo.
      if (e.code !== "FAILED_PRECONDITION" && e.code !== "ALREADY_EXISTS" && e.status !== 409) throw e;
    }
  }
  throw new Error("busy");
}

// ---------- Pera ----------
export async function peraGet(fs, uid) {
  const root = "users/" + uid;
  const [state, accs] = await Promise.all([fs.get(root + "/pera/state"), fs.list(root + "/pera_acc")]);
  const st = (state && state.data) || {};
  const cats = Array.isArray(st.cats) ? st.cats.filter(c => c.type === "exp" && !c.x && !c.hid).map(c => c.name) : PERA_EXP;
  const list = accs.map(a => a.data).filter(a => a && a.id && !a.hidden && a.type !== "archive")
    .sort((x, y) => (x.order ?? 99) - (y.order ?? 99) || String(x.name).localeCompare(String(y.name)))
    .map(a => ({ id: a.id, name: a.name }));
  const lastAcc = list.some(a => a.id === st.lastAcc) ? st.lastAcc : (list[0] || {}).id || null;
  return { cats, accs: list, lastAcc };
}
export async function peraAdd(fs, uid, body, now = Date.now()) {
  const amt = Math.round(Number(body.amt) * 100) / 100;
  if (!(amt > 0 && amt < 1e7)) return { error: "amount" };
  const root = "users/" + uid;
  const acc = await fs.get(root + "/pera_acc/" + String(body.acc || "").replace(/\//g, ""));
  if (!acc || acc.data.hidden) return { error: "account" };
  const cat = String(body.cat || "Other").slice(0, 60);
  const note = String(body.note || "").trim().slice(0, 200);
  const id = now.toString(36) + Math.random().toString(36).slice(2, 8);
  const writes = [{ path: root + "/pera_tx/" + id, data: { id, t: now, kind: "exp", amt, fee: 0, acc: acc.data.id, cat, note, src: "watch", c: now }, mustNotExist: true }];
  if (LIQUID.includes(acc.data.type)) writes.push({ path: root + "/pera/state", data: { lastAcc: acc.data.id }, mask: ["lastAcc"] });
  await fs.commit(writes);
  return { ok: true, id };
}

// ---------- routes ----------
export default {
  async fetch(req, env) {
    if (req.method === "OPTIONS") return new Response(null, { headers: CORS });
    const path = new URL(req.url).pathname.replace(/\/+$/, "") || "/";
    const isMcp = path.startsWith("/mcp/") && path !== "/mcp/claim";
    const body = req.method === "POST" && !isMcp ? await req.json().catch(() => ({})) : {};
    try {
      const fs = firestore(env.FIREBASE_SA);
      if (path === "/pair/start" || path === "/pair/revoke" || path === "/pair/forget" || path === "/pair/status") {
        const user = await verifyIdToken(bearer(req), fs.projectId);
        if (!user || !uidOk(user.uid)) return json({ error: "signin" }, 401);
        if (path === "/pair/start") return json(await pairStart(env, user));
        if (path === "/pair/status") return json(await connections(env, user.uid));
        if (path === "/pair/forget") { await forgetAccount(env, user.uid); return json({ ok: true }); }
        await env.DB.prepare("DELETE FROM tokens WHERE uid = ?").bind(user.uid).run();
        return json({ ok: true });
      }
      if (path === "/phone/token" || path === "/phone/revoke") {
        const user = await verifyIdToken(bearer(req), fs.projectId);
        if (!user || !uidOk(user.uid)) return json({ error: "signin" }, 401);
        if (!/^[a-z0-9]{8,40}$/.test(String(body.device || ""))) return json({ error: "device" }, 400);
        if (path === "/phone/token") return json(await phoneToken(env, user.uid, body.device));
        await env.DB.prepare("DELETE FROM phone_tokens WHERE uid = ? AND device = ?").bind(user.uid, body.device).run();
        return json({ ok: true });
      }
      if (path === "/tl/queue" && req.method === "POST") {
        const uid = await phoneUid(env, bearer(req));
        return uid ? json(await tlQueue(fs, uid, body.taps)) : json({ error: "token" }, 401);
      }
      if (path === "/pair/claim") {
        const ip = req.headers.get("CF-Connecting-IP") || "?";
        if (env.LIMIT && !(await env.LIMIT.limit({ key: ip })).success) return json({ error: "slow down" }, 429);
        const r = await pairClaim(env, String(body.code || "").trim());
        return r ? json(r) : json({ error: "code" }, 400);
      }
      if (path === "/mcp/claim") {
        const ip = req.headers.get("CF-Connecting-IP") || "?";
        if (env.LIMIT && !(await env.LIMIT.limit({ key: ip })).success) return json({ error: "slow down" }, 429);
        const r = await mcpClaim(env, String(body.code || "").trim(), sha, newToken);
        return r ? json(r) : json({ error: "code" }, 400);
      }
      if (path.startsWith("/mcp/")) return mcpFetch(req, env, fs, path.slice(5), sha);
      // Unknown paths (OAuth discovery like /.well-known/*, /register) get a plain 404, never a 401:
      // a 401 makes MCP clients think the server wants OAuth sign-in.
      if (!WATCH_ROUTES.includes(path)) return json({ error: "not found" }, 404);
      const uid = await watchUid(env, bearer(req));
      if (!uid) return json({ error: "token" }, 401);
      if (path === "/tl" && req.method === "GET") return json(await tlGet(fs, uid));
      if (path === "/tl/tap" && req.method === "POST") {
        if (!/^[\w-]{1,40}$/.test(String(body.cat || ""))) return json({ error: "cat" }, 400);
        return json(await tlTap(fs, uid, body.cat));
      }
      if (path === "/tl/sub" && req.method === "POST") {
        const sub = body.sub == null || body.sub === "" ? null : String(body.sub);
        if (sub && sub.length > 40) return json({ error: "sub" }, 400);
        const r = await tlSub(fs, uid, sub);
        return json(r, r.error ? 400 : 200);
      }
      if (path === "/pera" && req.method === "GET") return json(await peraGet(fs, uid));
      if (path === "/pera/add" && req.method === "POST") { const r = await peraAdd(fs, uid, body); return json(r, r.error ? 400 : 200); }
      return json({ error: "not found" }, 404);
    } catch (e) {
      console.error(e && e.stack || e);
      return json({ error: "server" }, 500);
    }
  },
  // Daily: drop old codes, and watch and phone tokens unused for 180 days.
  async scheduled(event, env) {
    const now = Date.now();
    await env.DB.prepare("DELETE FROM codes WHERE exp < ?").bind(now).run();
    for (const table of ["tokens", "phone_tokens"]) await env.DB.prepare(`DELETE FROM ${table} WHERE last_used < ?`).bind(now - 180 * 864e5).run();
  }
};
