// Time Log MCP server (remote, Streamable HTTP, stateless) so Claude can read logs and add new ones.
//   POST /mcp/claim  { code }   → { key }    trades a 6-digit code from Time Log Settings (Connect watch) for a Claude key
//   POST /mcp/<key>  JSON-RPC   → MCP        the connector URL; only the SHA-256 of the key is kept (table mcp_keys)
// Same Firestore data and rules as the watch: newest log wins, days split at Philippine midnight.
import { parseCurrent, currentBody, keysFor, keyOf, midnight, nextMidnight, addSession, tap, MIN, DAY } from "./tl.js";

const VERSION = "mcp-0.1.0", TZ = 8 * 3600000, MAX_DAYS = 31;
const PROTOCOLS = ["2025-11-25", "2025-06-18", "2025-03-26", "2024-11-05"];
const pad = n => String(n).padStart(2, "0");
const hm = t => { const d = new Date(t + TZ); return pad(d.getUTCHours()) + ":" + pad(d.getUTCMinutes()); };
const isDate = s => /^\d{4}-\d{2}-\d{2}$/.test(s) && keyOf(Date.parse(s + "T12:00:00+08:00")) === s;
const atPH = (date, time) => Date.parse(date + "T" + time + ":00+08:00");
const dur = m => (m >= 60 ? Math.floor(m / 60) + "h " : "") + (m % 60) + "m";

// ---------- keys ----------
export async function mcpClaim(env, code, sha, newToken, now = Date.now()) {
  if (!/^\d{6}$/.test(String(code || ""))) return null;
  const row = await env.DB.prepare("SELECT uid, name, exp FROM codes WHERE code = ?").bind(code).first();
  if (!row) return null;
  await env.DB.prepare("DELETE FROM codes WHERE code = ?").bind(code).run();   // one use only
  if (row.exp < now) return null;
  const key = newToken();
  await env.DB.prepare("INSERT INTO mcp_keys (hash, uid, created, last_used) VALUES (?, ?, ?, ?)").bind(await sha(key), row.uid, now, now).run();
  return { key, name: row.name };
}
export async function mcpUid(env, key, sha, now = Date.now()) {
  if (!key || key.length < 40) return null;
  const h = await sha(key);
  const row = await env.DB.prepare("SELECT uid FROM mcp_keys WHERE hash = ?").bind(h).first();
  if (!row) return null;
  await env.DB.prepare("UPDATE mcp_keys SET last_used = ? WHERE hash = ?").bind(now, h).run();
  return row.uid;
}

// ---------- Time Log reads ----------
async function tiles(fs, root) {
  const doc = await fs.get(root + "/state/categories");
  return ((doc && doc.data.list) || []).map(c => ({ id: c.id, name: c.name, hidden: !!c.hidden, subs: Array.isArray(c.subs) ? c.subs : [] }));
}
const nameOf = (list, id) => (list.find(c => c.id === id) || { name: id }).name;
function findTile(list, q) {
  const s = String(q || "").trim().toLowerCase();
  return list.find(c => !c.hidden && (c.id.toLowerCase() === s || String(c.name).toLowerCase() === s))
    || list.find(c => c.id.toLowerCase() === s || String(c.name).toLowerCase() === s) || null;
}

export async function getLogs(fs, uid, from, to, now = Date.now()) {
  const root = "users/" + uid;
  const keys = [];
  for (let d = Date.parse(from + "T12:00:00+08:00"); keyOf(d) <= to; d += DAY) keys.push(keyOf(d));
  const [list, got, curDoc] = await Promise.all([tiles(fs, root), fs.getMany(keys.map(k => root + "/days/" + k)), fs.get(root + "/state/current")]);
  const cur = parseCurrent(curDoc && curDoc.data);
  const days = keys.map(k => {
    const d = got[root + "/days/" + k], data = (d && d.data) || {};
    const totals = {};
    const logs = (data.sessions || []).slice().sort((a, b) => a.start - b.start).map(s => {
      const name = nameOf(list, s.cat), min = Math.round((s.end - s.start) / MIN);
      totals[name] = (totals[name] || 0) + min;
      return Object.assign({ tile: name, start: hm(s.start), end: hm(s.end), minutes: min }, s.sub ? { specifically: s.sub } : {});
    });
    const kasabay = (data.kasabay || []).slice().sort((a, b) => a.start - b.start)
      .map(s => ({ tile: nameOf(list, s.cat), start: hm(s.start), end: hm(s.end), minutes: Math.round((s.end - s.start) / MIN) }));
    const out = { date: k, logs, totals: Object.fromEntries(Object.entries(totals).sort((a, b) => b[1] - a[1]).map(([n, m]) => [n, dur(m)])) };
    if (kasabay.length) out.kasabay = kasabay;
    return out;
  });
  const running = cur && Object.assign({ tile: nameOf(list, cur.cat), since: keyOf(cur.start) + " " + hm(cur.start), minutes_so_far: Math.round((now - cur.start) / MIN) }, cur.sub ? { specifically: cur.sub } : {});
  return { timezone: "Asia/Manila", running: running || null, days };
}

// ---------- Time Log writes ----------
// Reads the running tile and the days `change` needs, lets it edit them, writes back with the same
// update-time checks as the phone (retry if another device saved in between), and keeps a history copy.
async function change(fs, uid, extraKeys, fn, now = Date.now()) {
  const root = "users/" + uid;
  for (let attempt = 0; attempt < 3; attempt++) {
    const curDoc = await fs.get(root + "/state/current");
    const current = parseCurrent(curDoc && curDoc.data);
    const keys = [...new Set(keysFor(current, now).concat(extraKeys))];
    const got = await fs.getMany(keys.map(k => root + "/days/" + k));
    const days = {}, meta = {};
    keys.forEach(k => {
      const d = got[root + "/days/" + k];
      meta[k] = d ? d.updateTime : null;
      days[k] = { sessions: (d && d.data.sessions) || [], kasabay: (d && d.data.kasabay) || [] };
    });
    const res = fn(days, current);
    if (res.error) return res;
    const writes = [];
    res.touched.forEach(k => {
      const path = root + "/days/" + k;
      writes.push({ path, data: { date: k, by: "main", sessions: days[k].sessions, kasabay: days[k].kasabay }, mask: ["date", "by", "sessions", "kasabay"], updateTime: meta[k] || undefined, mustNotExist: !meta[k] });
      writes.push({ path: path + "/history/claude-" + now.toString(36), data: { at: now, device: "claude", deviceName: "Claude", app: VERSION, sessions: days[k].sessions, kasabay: days[k].kasabay } });
    });
    if ("current" in res) writes.push({ path: root + "/state/current", data: currentBody(res.current), updateTime: curDoc ? curDoc.updateTime : undefined, mustNotExist: !curDoc });
    if (!writes.length) return res;
    try { await fs.commit(writes); return res; }
    catch (e) { if (e.code !== "FAILED_PRECONDITION" && e.code !== "ALREADY_EXISTS" && e.status !== 409) throw e; }
  }
  throw new Error("busy");
}

export async function addLog(fs, uid, a, now = Date.now()) {
  const root = "users/" + uid, list = await tiles(fs, root);
  const tile = findTile(list, a.tile);
  if (!tile) return { error: "Unknown tile \"" + a.tile + "\". Tiles: " + list.filter(c => !c.hidden).map(c => c.name).join(", ") };
  const date = a.date || keyOf(now);
  if (!isDate(date)) return { error: "date must be YYYY-MM-DD" };
  if (!/^\d{2}:\d{2}$/.test(a.start || "") || !/^\d{2}:\d{2}$/.test(a.end || "")) return { error: "start and end must be HH:MM (24-hour, Philippine time)" };
  const start = atPH(date, a.start);
  let end = atPH(date, a.end);
  if (isNaN(start) || isNaN(end)) return { error: "bad time" };
  if (end === start) return { error: "start and end are the same" };
  if (end < start) end += DAY;   // 5 PM – 1 AM ends the next day, like the app
  if (end - start < MIN) return { error: "shorter than a minute" };
  if (end > now + MIN) return { error: "end is in the future; use start_tile for something happening now" };
  const sub = a.specifically ? String(a.specifically).slice(0, 60) : undefined;
  const keys = [];
  for (let d = midnight(start); d < end; d = nextMidnight(d)) keys.push(keyOf(d));
  const res = await change(fs, uid, keys, (days, current) => {
    if (current && end > current.start) return { error: nameOf(list, current.cat) + " has been running since " + hm(current.start) + "; the log must end by then (or stop it first)." };
    const touched = new Set();
    addSession(days, tile.id, start, Math.min(end, now), sub, touched);
    return { touched };
  }, now);
  if (res.error) return res;
  return { ok: true, added: Object.assign({ tile: tile.name, date, start: hm(start), end: hm(end) }, sub ? { specifically: sub } : {}), note: "Overlapping logs were trimmed (newest log wins)." };
}

export async function startTile(fs, uid, a, now = Date.now()) {
  const root = "users/" + uid, list = await tiles(fs, root);
  const tile = findTile(list, a.tile);
  if (!tile) return { error: "Unknown tile \"" + a.tile + "\". Tiles: " + list.filter(c => !c.hidden).map(c => c.name).join(", ") };
  const sub = a.specifically ? String(a.specifically).slice(0, 60) : undefined;
  let closed = null;
  const res = await change(fs, uid, [], (days, current) => {
    if (current && current.cat === tile.id && (current.sub || undefined) === sub) return { error: tile.name + " is already running since " + hm(current.start) + "." };
    if (current) closed = nameOf(list, current.cat);
    const r = current && current.cat === tile.id ? tap(days, current, "__none__", now) : tap(days, current, tile.id, now);
    r.current = { cat: tile.id, start: now, kas: [], sub };
    return r;
  }, now);
  if (res.error) return res;
  return { ok: true, running: tile.name + (sub ? " (" + sub + ")" : "") + " since " + hm(now), stopped: closed };
}

export async function stopRunning(fs, uid, now = Date.now()) {
  const root = "users/" + uid, list = await tiles(fs, root);
  let was = null;
  const res = await change(fs, uid, [], (days, current) => {
    if (!current) return { error: "Nothing is running." };
    was = nameOf(list, current.cat) + " (" + hm(current.start) + "–" + hm(now) + ")";
    return tap(days, current, current.cat, now);
  }, now);
  return res.error ? res : { ok: true, stopped: was };
}

// ---------- MCP ----------
const TOOLS = [
  { name: "list_tiles", title: "List Time Log tiles", description: "List Narz's Time Log tiles (activity categories) and their 'specifically' sub-labels.", inputSchema: { type: "object", properties: {} }, annotations: { readOnlyHint: true } },
  { name: "get_logs", title: "Get time logs", description: "Read Time Log entries for a date range (Philippine time, Asia/Manila). Returns each day's logs (tile, start, end, minutes, specifically), Kasabay (things done alongside, which add no time), per-tile totals, and what is running now. Max " + MAX_DAYS + " days per call.", inputSchema: { type: "object", properties: { from: { type: "string", description: "First date, YYYY-MM-DD. Default: today." }, to: { type: "string", description: "Last date, YYYY-MM-DD. Default: same as from." } } }, annotations: { readOnlyHint: true } },
  { name: "add_log", title: "Add a past log", description: "Add a finished log. Times are 24-hour HH:MM in Philippine time; an end at or before the start means the next day. Newest log wins: overlapping older logs are trimmed. Can't overlap the tile that's running now.", inputSchema: { type: "object", required: ["tile", "start", "end"], properties: { tile: { type: "string", description: "Tile name or id, e.g. Gym, Content, Biyahe." }, date: { type: "string", description: "Start date YYYY-MM-DD. Default: today." }, start: { type: "string", description: "HH:MM" }, end: { type: "string", description: "HH:MM" }, specifically: { type: "string", description: "Optional sub-label, e.g. Jeep, Legs." } } }, annotations: { readOnlyHint: false, destructiveHint: false } },
  { name: "start_tile", title: "Start a tile now", description: "Start logging a tile now. The tile that was running is stopped and saved, same as tapping a tile in the app.", inputSchema: { type: "object", required: ["tile"], properties: { tile: { type: "string" }, specifically: { type: "string" } } }, annotations: { readOnlyHint: false, destructiveHint: false } },
  { name: "stop_running", title: "Stop the running tile", description: "Stop the tile that's running now and save it as a log.", inputSchema: { type: "object", properties: {} }, annotations: { readOnlyHint: false, destructiveHint: false } }
];

async function callTool(fs, uid, name, a = {}) {
  const now = Date.now();
  if (name === "list_tiles") {
    const list = await tiles(fs, "users/" + uid);
    return { tiles: list.filter(c => !c.hidden).map(c => ({ name: c.name, id: c.id, specifically: c.subs })) };
  }
  if (name === "get_logs") {
    const from = a.from || keyOf(now), to = a.to || from;
    if (!isDate(from) || !isDate(to)) return { error: "from and to must be YYYY-MM-DD" };
    if (to < from) return { error: "to is before from" };
    if ((Date.parse(to) - Date.parse(from)) / DAY >= MAX_DAYS) return { error: "at most " + MAX_DAYS + " days per call" };
    return getLogs(fs, uid, from, to, now);
  }
  if (name === "add_log") return addLog(fs, uid, a, now);
  if (name === "start_tile") return startTile(fs, uid, a, now);
  if (name === "stop_running") return stopRunning(fs, uid, now);
  return { error: "unknown tool " + name };
}

// One JSON-RPC message in, one out (null for notifications).
export async function handleRpc(fs, uid, msg) {
  const ok = result => ({ jsonrpc: "2.0", id: msg.id, result });
  const err = (code, message) => ({ jsonrpc: "2.0", id: msg.id ?? null, error: { code, message } });
  if (!msg || msg.jsonrpc !== "2.0" || typeof msg.method !== "string") return err(-32600, "Invalid Request");
  if (msg.id === undefined) return null;   // notifications (initialized, cancelled)
  const p = msg.params || {};
  switch (msg.method) {
    case "initialize":
      return ok({
        protocolVersion: PROTOCOLS.includes(p.protocolVersion) ? p.protocolVersion : PROTOCOLS[0],
        capabilities: { tools: { listChanged: false } },
        serverInfo: { name: "time-log", title: "Time Log", version: VERSION },
        instructions: "Narz's Time Log (where his hours go). All times are Philippine time (UTC+8). Kasabay entries run alongside a log and add no time. Ask before adding or changing logs unless he already told you what to log."
      });
    case "ping": return ok({});
    case "tools/list": return ok({ tools: TOOLS });
    case "tools/call": {
      if (!TOOLS.some(t => t.name === p.name)) return err(-32602, "Unknown tool: " + p.name);
      try {
        const r = await callTool(fs, uid, p.name, p.arguments || {});
        return ok({ content: [{ type: "text", text: r.error || JSON.stringify(r, null, 1) }], isError: !!r.error });
      } catch (e) {
        console.error(e && e.stack || e);
        return ok({ content: [{ type: "text", text: e.message === "busy" ? "Another device was saving at the same time; try again." : "Server error reading Time Log." }], isError: true });
      }
    }
    case "resources/list": return ok({ resources: [] });
    case "prompts/list": return ok({ prompts: [] });
    default: return err(-32601, "Method not found: " + msg.method);
  }
}

export async function mcpFetch(req, env, fs, key, sha) {
  const cors = { "Access-Control-Allow-Origin": "*", "Access-Control-Allow-Methods": "GET, POST, OPTIONS", "Access-Control-Allow-Headers": "Content-Type, Accept, Mcp-Session-Id, Mcp-Protocol-Version" };
  const h = { "Content-Type": "application/json", "Cache-Control": "no-store", ...cors };
  // No auth here: the key in the URL is the auth, so never 401 / WWW-Authenticate.
  if (req.method !== "POST") return new Response(null, { status: 405, headers: { Allow: "POST", ...cors } });   // no SSE stream
  const uid = await mcpUid(env, key, sha);
  if (!uid) return new Response(JSON.stringify({ error: "unknown key" }), { status: 404, headers: h });
  let body;
  try { body = await req.json(); } catch (e) { return new Response(JSON.stringify({ jsonrpc: "2.0", id: null, error: { code: -32700, message: "Parse error" } }), { status: 400, headers: h }); }
  if (Array.isArray(body)) {
    const out = (await Promise.all(body.map(m => handleRpc(fs, uid, m)))).filter(Boolean);
    return out.length ? new Response(JSON.stringify(out), { headers: h }) : new Response(null, { status: 202, headers: cors });
  }
  const out = await handleRpc(fs, uid, body);
  return out ? new Response(JSON.stringify(out), { headers: h }) : new Response(null, { status: 202, headers: cors });
}
