// node test.mjs — no network, no Cloudflare: D1 and Firestore are faked in memory.
import assert from "node:assert/strict";
import { keyOf, midnight, tap, keysFor, autoKas, MIN } from "./tl.js";
import { toFields, fromFields, verifyIdToken } from "./google.js";
import { mcpClaim, mcpFetch, addLog, getLogs } from "./mcp.js";
import { pairStart, forgetAccount, connections, pairClaim, watchUid, sha, newToken, tlTap, tlGet, tlSub, tlQueue, phoneToken, phoneUid, peraGet, peraAdd, PERA_EXP } from "./worker.js";

let pass = 0;
const t = async (name, fn) => { try { await fn(); pass++; } catch (e) { console.error("FAIL " + name + "\n", e); process.exitCode = 1; } };
const H = 3600000;
const hhmm = t => new Date(t + 8 * H).toISOString().slice(11, 16);
const at = (date, hm) => Date.parse(date + "T" + hm + ":00+08:00");   // Philippine time

// ---------- fakes ----------
function fakeD1() {
  const codes = new Map(), tokens = new Map();
  const run = (sql, a) => {
    if (sql === "DELETE FROM codes WHERE uid = ?") { for (const [k, v] of codes) if (v.uid === a[0]) codes.delete(k); return 0; }
    if (sql.startsWith("DELETE FROM codes WHERE uid")) { for (const [k, v] of codes) if (v.uid === a[0] || v.exp < a[1]) codes.delete(k); return 0; }
    if (sql.startsWith("DELETE FROM codes WHERE code")) return codes.delete(a[0]) ? 1 : 0;
    if (sql.startsWith("DELETE FROM codes WHERE exp")) { for (const [k, v] of codes) if (v.exp < a[0]) codes.delete(k); return 0; }
    if (sql.startsWith("INSERT OR IGNORE INTO codes")) { if (codes.has(a[0])) return 0; codes.set(a[0], { uid: a[1], name: a[2], exp: a[3] }); return 1; }
    if (sql.startsWith("INSERT INTO tokens")) { tokens.set(a[0], { uid: a[1], created: a[2], last_used: a[3] }); return 1; }
    if (sql.startsWith("UPDATE tokens")) { tokens.get(a[1]).last_used = a[0]; return 1; }
    if (sql.startsWith("DELETE FROM tokens WHERE uid")) { for (const [k, v] of tokens) if (v.uid === a[0]) tokens.delete(k); return 0; }
    throw new Error("sql? " + sql);
  };
  const first = (sql, a) => {
    if (sql.startsWith("SELECT uid, name, exp FROM codes")) return codes.get(a[0]) || null;
    if (sql.startsWith("SELECT uid FROM tokens")) return tokens.get(a[0]) || null;
    throw new Error("sql? " + sql);
  };
  return { codes, tokens, prepare: sql => (sql = sql.replace(/mcp_keys|phone_tokens/, "tokens"), { bind: (...a) => ({ run: async () => ({ meta: { changes: run(sql, a) } }), first: async () => first(sql, a) }) }) };
}
function fakeFs(docs = {}) {
  let n = 0;
  const store = new Map(Object.entries(docs).map(([p, d]) => [p, { data: d, updateTime: "t" + n++ }]));
  return {
    store, projectId: "time-log-110526",
    async getMany(paths) { return Object.fromEntries(paths.map(p => [p, store.has(p) ? structuredClone(store.get(p)) : null])); },
    async get(p) { return (await this.getMany([p]))[p]; },
    async list(path) { return [...store].filter(([p]) => p.startsWith(path + "/") && !p.slice(path.length + 1).includes("/")).map(([p, d]) => ({ id: p.split("/").pop(), data: d.data })); },
    async commit(writes) {
      for (const w of writes) {
        const cur = store.get(w.path);
        if (w.mustNotExist && cur) { const e = new Error("exists"); e.code = "ALREADY_EXISTS"; throw e; }
        if (w.updateTime && (!cur || cur.updateTime !== w.updateTime)) { const e = new Error("stale"); e.code = "FAILED_PRECONDITION"; throw e; }
      }
      // Round-trip through Firestore's value format, like the real thing.
      writes.forEach(w => {
        const data = fromFields(toFields(w.data));
        const prev = store.get(w.path);
        store.set(w.path, { data: w.mask && prev ? Object.assign({}, prev.data, data) : data, updateTime: "t" + n++ });
      });
    }
  };
}

// ---------- Time Log rules ----------
await t("keys and midnight are Philippine time", () => {
  assert.equal(keyOf(at("2026-12-13", "23:30")), "2026-12-13");
  assert.equal(keyOf(at("2026-12-14", "00:10")), "2026-12-14");
  assert.equal(midnight(at("2026-12-13", "15:00")), at("2026-12-13", "00:00"));
});
await t("start, switch, stop", () => {
  const days = {};
  let r = tap(days, null, "gym", at("2026-12-13", "08:00"));
  assert.deepEqual(r.current, { cat: "gym", start: at("2026-12-13", "08:00"), kas: [] });
  assert.equal(r.touched.size, 0);
  r = tap(days, r.current, "kain", at("2026-12-13", "09:30"));
  assert.equal(r.current.cat, "kain");
  assert.equal(days["2026-12-13"].sessions.length, 1);
  assert.equal(days["2026-12-13"].sessions[0].end - days["2026-12-13"].sessions[0].start, 1.5 * H);
  r = tap(days, r.current, "kain", at("2026-12-13", "10:00"));
  assert.equal(r.current, null);
  assert.deepEqual(days["2026-12-13"].sessions.map(s => s.cat), ["gym", "kain"]);
});
await t("splits at midnight", () => {
  const days = {}, cur = { cat: "tulog", start: at("2026-12-13", "23:00"), kas: [] };
  assert.deepEqual(keysFor(cur, at("2026-12-14", "07:00")), ["2026-12-13", "2026-12-14"]);
  tap(days, cur, "tulog", at("2026-12-14", "07:00"));
  assert.equal(days["2026-12-13"].sessions[0].end, at("2026-12-14", "00:00"));
  assert.equal(days["2026-12-14"].sessions[0].start, at("2026-12-14", "00:00"));
});
await t("newest log wins over overlapping logs", () => {
  const days = { "2026-12-13": { sessions: [
    { id: "a", c: 1, cat: "school", start: at("2026-12-13", "09:00"), end: at("2026-12-13", "11:00") },
    { id: "b", c: 1, cat: "org", start: at("2026-12-13", "09:30"), end: at("2026-12-13", "09:45") }
  ], kasabay: [] } };
  tap(days, { cat: "content", start: at("2026-12-13", "09:20"), kas: [] }, "content", at("2026-12-13", "10:00"));
  const s = days["2026-12-13"].sessions.sort((x, y) => x.start - y.start).map(x => [x.cat, x.start, x.end]);
  assert.deepEqual(s, [
    ["school", at("2026-12-13", "09:00"), at("2026-12-13", "09:20")],
    ["content", at("2026-12-13", "09:20"), at("2026-12-13", "10:00")],
    ["school", at("2026-12-13", "10:00"), at("2026-12-13", "11:00")]
  ]);
});
await t("closes Kasabay; auto one ends at 6 PM", () => {
  const days = {}, cur = { cat: "content", start: at("2026-12-13", "17:00"), kas: [{ cat: "scroll", start: at("2026-12-13", "17:10") }, { cat: "intern", start: at("2026-12-13", "17:00"), auto: true }] };
  tap(days, cur, "content", at("2026-12-13", "19:00"));
  const k = days["2026-12-13"].kasabay;
  assert.equal(k.find(x => x.cat === "scroll").end, at("2026-12-13", "19:00"));
  assert.equal(k.find(x => x.cat === "intern").end, at("2026-12-13", "18:00"));
});
await t("under a minute is not saved", () => {
  const days = {};
  const r = tap(days, { cat: "gym", start: 1000, kas: [] }, "kain", 1000 + 30000);
  assert.equal(r.touched.size, 0);
});

await t("schedules start a Kasabay, overnight ones too", () => {
  const ok = () => true, day = { cat: "intern", days: [1, 2, 3, 4, 5], start: "09:00", end: "18:00", until: "2026-12-18" }, night = { cat: "work", days: [5], start: "17:00", end: "01:00" };
  assert.deepEqual(autoKas([day], "kain", at("2026-12-14", "10:00"), ok), [{ cat: "intern", start: at("2026-12-14", "10:00"), auto: true, stop: at("2026-12-14", "18:00") }]);
  assert.deepEqual(autoKas([day], "intern", at("2026-12-14", "10:00"), ok), [], "not alongside itself");
  assert.deepEqual(autoKas([day], "kain", at("2026-12-14", "18:00"), ok), []);
  assert.deepEqual(autoKas([day], "kain", at("2026-12-21", "10:00"), ok), [], "after its last day");
  assert.equal(autoKas([night], "kain", at("2026-12-19", "00:30"), ok)[0].stop, at("2026-12-19", "01:00"));
  assert.deepEqual(autoKas([night], "kain", at("2026-12-18", "00:30"), ok), []);
});

// ---------- Firestore values ----------
await t("Firestore value round trip", () => {
  const o = { a: 1, b: 1.5, c: "x", d: null, e: [1, { f: true }], g: { h: [] } };
  assert.deepEqual(fromFields(toFields(o)), o);
});

// ---------- pairing ----------
await t("code pairs once, expires, token stored hashed", async () => {
  const env = { DB: fakeD1() }, now = 1e12;
  const { code, exp } = await pairStart(env, { uid: "u1abcdefghij", name: "Narz" }, now);
  assert.match(code, /^\d{6}$/); assert.equal(exp, now + 600000);
  const r = await pairClaim(env, code, now + 1000);
  assert.ok(r.token.length >= 40); assert.equal(r.name, "Narz");
  assert.equal(await pairClaim(env, code, now + 2000), null, "second use");
  assert.ok(!env.DB.tokens.has(r.token) && env.DB.tokens.has(await sha(r.token)));
  assert.equal(await watchUid(env, r.token), "u1abcdefghij");
  assert.equal(await watchUid(env, r.token + "x"), null);
  const c2 = (await pairStart(env, { uid: "u1abcdefghij" }, now)).code;
  assert.equal(await pairClaim(env, c2, now + 11 * 60000), null, "expired");
  assert.equal(await pairClaim(env, "12ab56", now), null, "bad format");
});
await t("forgetAccount drops that account's tokens, codes and Claude keys only", async () => {
  const env = { DB: fakeD1() }, me = { uid: "u1abcdefghij" }, you = { uid: "u2abcdefghij" };
  const mine = await pairClaim(env, (await pairStart(env, me)).code), yours = await pairClaim(env, (await pairStart(env, you)).code); await pairStart(env, me);
  const ran = []; const prep = env.DB.prepare; env.DB.prepare = sql => (ran.push(sql), prep(sql));
  await forgetAccount(env, me.uid); env.DB.prepare = prep;
  assert.ok(ran.some(q => q.includes("mcp_keys"))); assert.equal(env.DB.codes.size, 0);
  assert.equal(await watchUid(env, mine.token), null); assert.equal(await watchUid(env, yours.token), you.uid);
});
await t("connections: watch and Claude are told apart, per account", async () => {
  const { DatabaseSync } = await import("node:sqlite"), sql = new DatabaseSync(":memory:"); sql.exec((await import("node:fs")).readFileSync(new URL("./schema.sql", import.meta.url), "utf8"));
  const env = { DB: { prepare: q => ({ bind: (...a) => ({ first: async () => sql.prepare(q).get(...a) || null, run: async () => sql.prepare(q).run(...a) }) }) } };
  sql.exec("INSERT INTO tokens VALUES ('a','w',1,1),('b','both',1,1); INSERT INTO mcp_keys VALUES ('c','c',1,1),('d','both',1,1)");
  const of = u => connections(env, u);
  assert.deepEqual([await of("w"), await of("c"), await of("both"), await of("none")], [{ watch: true, claude: false }, { watch: false, claude: true }, { watch: true, claude: true }, { watch: false, claude: false }]);
  await forgetAccount(env, "both"); assert.deepEqual([await of("both"), await of("w")], [{ watch: false, claude: false }, { watch: true, claude: false }]);
});
await t("new code replaces the old one", async () => {
  const env = { DB: fakeD1() };
  const a = (await pairStart(env, { uid: "u1abcdefghij" }, 1e12)).code;
  await pairStart(env, { uid: "u1abcdefghij" }, 1e12);
  assert.equal(env.DB.codes.size, 1); assert.ok(!env.DB.codes.has(a) || env.DB.codes.size === 1);
});

// ---------- endpoints against fake Firestore ----------
const U = "users/u1abcdefghij";
await t("GET /tl hides removed tiles", async () => {
  const fs = fakeFs({ [U + "/state/categories"]: { list: [{ id: "gym", name: "Gym", c: "#C9A227" }, { id: "intern", name: "Internship", c: "#2F6FBF", hidden: true }] }, [U + "/state/current"]: { active: true, cat: "gym", start: 5, kas: [] } });
  assert.deepEqual(await tlGet(fs, "u1abcdefghij"), { cats: [{ id: "gym", name: "Gym", c: "#C9A227", subs: ["Push", "Pull", "Legs", "Cardio"] }], current: { cat: "gym", start: 5 } });
});
await t("POST /tl/tap writes the day, history and running tile", async () => {
  const now = at("2026-12-13", "10:00");
  const fs = fakeFs({ [U + "/state/current"]: { active: true, cat: "gym", start: now - H, kas: [] }, [U + "/days/2026-12-13"]: { date: "2026-12-13", by: "main", sessions: [], kasabay: [] } });
  const r = await tlTap(fs, "u1abcdefghij", "kain", now);
  assert.deepEqual(r.current, { cat: "kain", start: now });
  const day = fs.store.get(U + "/days/2026-12-13").data;
  assert.equal(day.sessions.length, 1); assert.equal(day.sessions[0].cat, "gym");
  assert.equal(fs.store.get(U + "/state/current").data.cat, "kain");
  assert.ok([...fs.store.keys()].some(p => p.startsWith(U + "/days/2026-12-13/history/watch-")));
  await tlTap(fs, "u1abcdefghij", "kain", now + 20 * MIN);
  assert.equal(fs.store.get(U + "/state/current").data.active, false);
});
await t("POST /tl/sub labels, relabels and clears the running tile", async () => {
  const now = at("2026-12-13", "10:00");
  const fs = fakeFs({ [U + "/state/categories"]: { list: [{ id: "tl", name: "Time Log", c: "#000", subs: ["Ligo", "Toothbrush"] }, { id: "gym", name: "Gym", c: "#C9A227" }] }, [U + "/state/current"]: { active: true, cat: "tl", start: now - H, kas: [] } });
  let r = await tlSub(fs, "u1abcdefghij", "Ligo", now);
  assert.deepEqual(r.current, { cat: "tl", start: now - H, sub: "Ligo" });
  assert.equal(fs.store.has(U + "/days/2026-12-13"), false);
  r = await tlSub(fs, "u1abcdefghij", "Toothbrush", now + 10 * MIN);
  assert.deepEqual(r.current, { cat: "tl", start: now + 10 * MIN, sub: "Toothbrush" });
  const day = fs.store.get(U + "/days/2026-12-13").data;
  assert.equal(day.sessions.length, 1); assert.equal(day.sessions[0].sub, "Ligo"); assert.equal(day.sessions[0].end, now + 10 * MIN);
  r = await tlSub(fs, "u1abcdefghij", "Toothbrush", now + 11 * MIN);
  assert.deepEqual(r.current, { cat: "tl", start: now + 10 * MIN });
  assert.equal(fs.store.get(U + "/state/current").data.sub, null);
  assert.deepEqual(await tlSub(fs, "u1abcdefghij", "Nope", now + 12 * MIN), { error: "sub" });
  await tlTap(fs, "u1abcdefghij", "gym", now + 13 * MIN);
  assert.deepEqual((await tlSub(fs, "u1abcdefghij", "Legs", now + 14 * MIN)).current.sub, "Legs");
  await tlTap(fs, "u1abcdefghij", "gym", now + 15 * MIN);
  assert.deepEqual(await tlSub(fs, "u1abcdefghij", "Legs", now + 16 * MIN), { error: "not_running" });
});
await t("tap retries when the phone changed it at the same time", async () => {
  const now = at("2026-12-13", "10:00");
  const fs = fakeFs({ [U + "/state/current"]: { active: true, cat: "gym", start: now - H, kas: [] } });
  const commit = fs.commit.bind(fs); let first = true;
  fs.commit = async w => { if (first) { first = false; fs.store.set(U + "/state/current", { data: { active: true, cat: "school", start: now - 30 * MIN, kas: [] }, updateTime: "phone" }); } return commit(w); };
  await tlTap(fs, "u1abcdefghij", "kain", now);
  const day = fs.store.get(U + "/days/2026-12-13").data;
  assert.deepEqual(day.sessions.map(s => s.cat), ["school"], "used the phone's newer running tile");
});
// ---------- iPhone shortcut and widget taps ----------
const V = "u1abcdefghij", D = "2026-12-14";
const start = (tile, hm, more) => ({ kind: "start", tile, kasabay: [], at: at(D, hm), ...more });
const TILES = { [U + "/state/categories"]: { list: [{ id: "gym", name: "Gym" }, { id: "kain", name: "Kain" }, { id: "scroll", name: "Scroll" }, { id: "old", name: "Old", hidden: true }] } };
const running = (cat, hm) => ({ [U + "/state/current"]: { active: true, cat, start: at(D, hm), kas: [] } });
const cur = fs => fs.store.get(U + "/state/current").data;
const logs = fs => (fs.store.get(U + "/days/" + D)?.data.sessions || []).slice().sort((a, b) => a.start - b.start).map(s => [s.cat, hhmm(s.start), hhmm(s.end)].concat(s.sub || []));
await t("queue: a tap switches the tile at the time it was tapped", async () => {
  const fs = fakeFs({ ...TILES, ...running("kain", "09:00") });
  const q = start("gym", "10:00", { sub: "Push", kasabay: ["scroll", "old", "gym"], at: at(D, "10:00") + 0.4 });
  assert.deepEqual(await tlQueue(fs, V, [q], at(D, "10:07")), { done: [q.at] }, "the same number comes back");
  assert.deepEqual(cur(fs), { active: true, cat: "gym", start: at(D, "10:00"), kas: [{ cat: "scroll", start: at(D, "10:00") }], sub: "Push" });
  assert.deepEqual(logs(fs), [["kain", "09:00", "10:00"]]);
  assert.equal([...fs.store.keys()].filter(p => p.includes("/history/phone-")).length, 1);
});
await t("queue: sending it twice changes nothing, even after a stop somewhere else", async () => {
  const fs = fakeFs({ ...TILES, ...running("kain", "09:00") }), q = start("gym", "10:00", { sub: "Push" });
  await tlQueue(fs, V, [q], at(D, "10:00"));
  const before = JSON.stringify([...fs.store]);
  assert.deepEqual(await tlQueue(fs, V, [q], at(D, "10:01")), { done: [q.at] });
  assert.equal(JSON.stringify([...fs.store]), before);
  await tlTap(fs, V, "gym", at(D, "10:30"));   // stopped on the watch
  await tlQueue(fs, V, [q], at(D, "10:40"));
  assert.equal(cur(fs).active, false); assert.deepEqual(logs(fs), [["kain", "09:00", "10:00"], ["gym", "10:00", "10:30", "Push"]]);
});
await t("queue: an old tap never replaces what was started after it", async () => {
  const fs = fakeFs({ ...TILES, ...running("kain", "10:30") }), q = start("gym", "10:00");
  assert.deepEqual(await tlQueue(fs, V, [q], at(D, "11:00")), { done: [q.at] });
  assert.equal(cur(fs).cat, "kain"); assert.deepEqual(logs(fs), []);
});
await t("queue: several taps, any order, start and stop, across midnight", async () => {
  const fs = fakeFs({ ...TILES }), next = "2026-12-15";
  const stop = { kind: "stop", kasabay: [], at: at(next, "00:20") };
  await tlQueue(fs, V, [stop, start("kain", "23:30"), start("gym", "22:00")], at(next, "06:00"));
  assert.equal(cur(fs).active, false);
  assert.deepEqual(logs(fs), [["gym", "22:00", "23:30"], ["kain", "23:30", "00:00"]]);
  assert.deepEqual(fs.store.get(U + "/days/" + next).data.sessions.map(s => [s.cat, hhmm(s.start), hhmm(s.end)]), [["kain", "00:00", "00:20"]]);
});
await t("queue: removed tile and unknown label are left out; the schedule's Kasabay starts", async () => {
  const fs = fakeFs({ ...TILES, ...running("kain", "09:00"), [U + "/state/schedules"]: { list: [{ id: "s", cat: "scroll", days: [1], start: "09:00", end: "18:00" }] } });
  await tlQueue(fs, V, [start("old", "09:30")], at(D, "09:30"));
  assert.equal(cur(fs).cat, "kain");
  await tlQueue(fs, V, [start("gym", "10:00", { sub: "Nope" })], at(D, "10:00"));
  assert.equal(cur(fs).sub, null); assert.deepEqual(cur(fs).kas, [{ cat: "scroll", start: at(D, "10:00"), auto: true, stop: at(D, "18:00") }]);
});
await t("queue: bad and too old taps stay on the phone", async () => {
  const fs = fakeFs({ ...TILES }), now = at(D, "10:00");
  const bad = [null, 5, { kind: "start", tile: "a/b", at: now }, { kind: "x", at: now }, { kind: "start", tile: "gym", at: "now" }, { kind: "start", tile: "gym", at: now - 8 * 24 * H }, { kind: "start", tile: "gym", at: now + H }];
  assert.deepEqual(await tlQueue(fs, V, bad, now), { done: [] }); assert.deepEqual(await tlQueue(fs, V, "x", now), { done: [] });
  assert.equal(fs.store.size, 1);
});
await t("queue: retries when another device saved at the same time", async () => {
  const fs = fakeFs({ ...TILES, ...running("kain", "09:00") }), commit = fs.commit.bind(fs); let first = true;
  fs.commit = async w => { if (first) { first = false; fs.store.set(U + "/state/current", { data: { active: true, cat: "scroll", start: at(D, "09:50"), kas: [] }, updateTime: "mac" }); } return commit(w); };
  await tlQueue(fs, V, [start("gym", "10:00")], at(D, "10:00"));
  assert.deepEqual(logs(fs), [["scroll", "09:50", "10:00"]]); assert.equal(cur(fs).cat, "gym");
});
await t("phone token: one per phone, and it opens only the queue", async () => {
  const { DatabaseSync } = await import("node:sqlite"), sql = new DatabaseSync(":memory:"); sql.exec((await import("node:fs")).readFileSync(new URL("./schema.sql", import.meta.url), "utf8"));
  const DB = { prepare: q => ({ bind: (...a) => ({ first: async () => sql.prepare(q).get(...a) || null, run: async () => sql.prepare(q).run(...a) }) }) };
  const env = { DB, FIREBASE_SA: JSON.stringify({ project_id: "p", client_email: "x", private_key: "" }) };
  const a = (await phoneToken(env, V, "phoneaaaa")).token, b = (await phoneToken(env, V, "phonebbbb")).token, a2 = (await phoneToken(env, V, "phoneaaaa")).token;
  assert.deepEqual([await phoneUid(env, a), await phoneUid(env, b), await phoneUid(env, a2)], [null, V, V]);
  assert.equal(sql.prepare("SELECT count(*) n FROM phone_tokens WHERE hash = ?").get(a2).n, 0, "only the hash is kept");
  assert.deepEqual(await connections(env, V), { watch: false, claude: false }, "a phone is not a watch");
  const worker = (await import("./worker.js")).default;
  const hit = async (path, token, method = "POST") => (await worker.fetch(new Request("https://w" + path, { method, headers: { Authorization: "Bearer " + token }, body: method === "POST" ? '{"taps":[]}' : undefined }), env)).status;
  assert.equal(await hit("/tl/queue", a2), 200); assert.equal(await hit("/tl/queue", a), 401);
  assert.deepEqual([await hit("/tl", a2, "GET"), await hit("/tl/tap", a2), await hit("/pera", a2, "GET"), await hit("/pera/add", a2), await hit("/phone/token", a2)], [401, 401, 401, 401, 401]);
  sql.exec(`INSERT INTO tokens VALUES ('${await sha("w".repeat(43))}', '${V}', 1, 1)`);
  assert.equal(await hit("/tl/queue", "w".repeat(43)), 401, "a watch token doesn't open the queue");
  await forgetAccount(env, V); assert.equal(await phoneUid(env, b), null);
});
await t("Pera: names only, defaults, add expense", async () => {
  const fs = fakeFs({
    [U + "/pera_acc/a1"]: { id: "a1", name: "GCash", type: "wallet", order: 1, bal: 999 },
    [U + "/pera_acc/a2"]: { id: "a2", name: "Old", type: "archive" },
    [U + "/pera_acc/a3"]: { id: "a3", name: "Cash", type: "cash", order: 0 }
  });
  const g = await peraGet(fs, "u1abcdefghij");
  assert.deepEqual(g, { cats: PERA_EXP, accs: [{ id: "a3", name: "Cash" }, { id: "a1", name: "GCash" }], lastAcc: "a3" });
  assert.deepEqual(await peraAdd(fs, "u1abcdefghij", { amt: -5, acc: "a1" }), { error: "amount" });
  assert.deepEqual(await peraAdd(fs, "u1abcdefghij", { amt: 5, acc: "nope" }), { error: "account" });
  const r = await peraAdd(fs, "u1abcdefghij", { amt: "85.5", acc: "a1", cat: "Food & coffee" }, 1e12);
  const tx = fs.store.get(U + "/pera_tx/" + r.id).data;
  assert.deepEqual({ ...tx, id: 0 }, { id: 0, t: 1e12, kind: "exp", amt: 85.5, fee: 0, acc: "a1", cat: "Food & coffee", note: "", src: "watch", c: 1e12 });
  assert.equal(fs.store.get(U + "/pera/state").data.lastAcc, "a1");
  const r2 = await peraAdd(fs, "u1abcdefghij", { amt: 20, acc: "a1", cat: "Food", note: "  kape sa 7-11 " }, 2e12);
  assert.equal(fs.store.get(U + "/pera_tx/" + r2.id).data.note, "kape sa 7-11");
});

// ---------- ID token ----------
await t("Firebase ID token check", async () => {
  const kp = await crypto.subtle.generateKey({ name: "RSASSA-PKCS1-v1_5", modulusLength: 2048, publicExponent: new Uint8Array([1, 0, 1]), hash: "SHA-256" }, true, ["sign", "verify"]);
  const jwk = { ...(await crypto.subtle.exportKey("jwk", kp.publicKey)), kid: "k1" };
  globalThis.fetch = async () => ({ json: async () => ({ keys: [jwk] }) });
  const b = o => Buffer.from(JSON.stringify(o)).toString("base64url");
  const sign = async body => { const h = b({ alg: "RS256", kid: "k1" }), p = b(body); return h + "." + p + "." + Buffer.from(await crypto.subtle.sign("RSASSA-PKCS1-v1_5", kp.privateKey, new TextEncoder().encode(h + "." + p))).toString("base64url"); };
  const now = Math.floor(Date.now() / 1000), P = "time-log-110526";
  const good = { aud: P, iss: "https://securetoken.google.com/" + P, sub: "u1abcdefghij", iat: now, exp: now + 3600, name: "Narz" };
  assert.deepEqual(await verifyIdToken(await sign(good), P), { uid: "u1abcdefghij", email: "", name: "Narz" });
  assert.equal(await verifyIdToken(await sign({ ...good, aud: "other" }), P), null);
  assert.equal(await verifyIdToken(await sign({ ...good, exp: now - 1 }), P), null);
  const tok = await sign(good); assert.equal(await verifyIdToken(tok.slice(0, -4) + "AAAA", P), null);
});

// ---------- Claude MCP ----------
await t("MCP: claim key, initialize, list, add, read, start, stop", async () => {
  const U = "users/u1abcdefghij", env = { DB: fakeD1() };
  const fs = fakeFs({ [U + "/state/categories"]: { list: [{ id: "gym", name: "Gym", c: "#f00", subs: ["Legs"] }, { id: "content", name: "Content", c: "#0f0" }, { id: "old", name: "Old", hidden: true }] } });
  const { code } = await pairStart(env, { uid: "u1abcdefghij", name: "Narz" });
  const { key } = await mcpClaim(env, code, sha, newToken);
  assert.equal(await mcpClaim(env, code, sha, newToken), null, "code is one use");
  let id = 0;
  const rpc = async (method, params) => {
    const r = await mcpFetch(new Request("https://x/mcp/" + key, { method: "POST", body: JSON.stringify({ jsonrpc: "2.0", id: ++id, method, params }) }), env, fs, key, sha);
    return (await r.json()).result;
  };
  const call = async (name, args) => { const r = await rpc("tools/call", { name, arguments: args }); return { err: r.isError, text: r.content[0].text, json: r.isError ? null : JSON.parse(r.content[0].text) }; };
  assert.equal((await rpc("initialize", { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "c", version: "1" } })).protocolVersion, "2025-06-18");
  const note = await mcpFetch(new Request("https://x/mcp/" + key, { method: "POST", body: JSON.stringify({ jsonrpc: "2.0", method: "notifications/initialized" }) }), env, fs, key, sha);
  assert.equal(note.status, 202);
  assert.equal((await mcpFetch(new Request("https://x/mcp/bad" + key, { method: "POST", body: "{}" }), env, fs, "bad" + key, sha)).status, 404);
  assert.deepEqual((await rpc("tools/list")).tools.map(x => x.name), ["list_tiles", "get_logs", "add_log", "start_tile", "stop_running"]);
  assert.deepEqual((await call("list_tiles")).json.tiles.map(x => x.name), ["Gym", "Content"]);
  const y = keyOf(Date.now() - 864e5);
  const a = await call("add_log", { tile: "gym", date: y, start: "17:00", end: "18:30", specifically: "Legs" });
  assert.ok(!a.err, a.text);
  assert.ok((await call("add_log", { tile: "Content", date: y, start: "18:00", end: "19:00" })).json.ok);
  const g = (await call("get_logs", { from: y })).json;
  assert.deepEqual(g.days[0].logs.map(l => [l.tile, l.start, l.end, l.specifically]), [["Gym", "17:00", "18:00", "Legs"], ["Content", "18:00", "19:00", undefined]], "newest log wins");
  assert.deepEqual(g.days[0].totals, { "Content": "1h 0m", "Gym": "1h 0m" });
  assert.ok(fs.store.has(U + "/days/" + y) && [...fs.store.keys()].some(k => k.includes("/history/claude-")));
  assert.match((await call("add_log", { tile: "Nope", start: "01:00", end: "02:00" })).text, /Unknown tile.*Gym, Content/);
  assert.ok((await call("add_log", { tile: "gym", date: keyOf(Date.now() + 2 * 864e5), start: "01:00", end: "02:00" })).err, "future");
  assert.ok((await call("start_tile", { tile: "Content" })).json.ok);
  assert.equal((await call("get_logs", {})).json.running.tile, "Content");
  assert.ok((await call("start_tile", { tile: "Content" })).err, "already running");
  assert.match((await call("add_log", { tile: "gym", start: hhmm(Date.now() - 5 * 60000), end: hhmm(Date.now() + 60000) })).text, /running since|future/);
  assert.ok((await call("stop_running")).json.ok);
  assert.equal(fs.store.get(U + "/state/current").data.active, false);
  assert.ok((await call("stop_running")).err);
  assert.ok((await call("get_logs", { from: "2026-01-01", to: "2026-03-01" })).err, "31-day cap");
});

await t("OAuth discovery paths are plain 404, not 401", async () => {
  const worker = (await import("./worker.js")).default;
  const env = { DB: fakeD1(), FIREBASE_SA: JSON.stringify({ project_id: "p", client_email: "x", private_key: "" }) };
  for (const p of ["/.well-known/oauth-protected-resource", "/.well-known/oauth-protected-resource/mcp/abc", "/.well-known/oauth-authorization-server", "/.well-known/openid-configuration", "/register"]) {
    for (const method of ["GET", "POST"]) {
      const r = await worker.fetch(new Request("https://w" + p, { method }), env);
      assert.equal(r.status, 404, method + " " + p); assert.equal(r.headers.get("WWW-Authenticate"), null);
    }
  }
  assert.equal((await worker.fetch(new Request("https://w/tl"), env)).status, 401, "watch routes still need a token");
});
console.log(pass + " passed" + (process.exitCode ? ", some FAILED" : ""));
