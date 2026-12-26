// Time Log rules for the watch, ported from time-log/index.html (switchTo, stopNow, closeCurrent, addSession, addKas, carve).
// Pure functions: the Worker reads the day docs, these change them, the Worker writes them back.
// Days are keyed by the Philippine date (UTC+8, no daylight saving), same as the phone and web app.

export const MIN = 60000, DAY = 864e5;
const TZ = 8 * 3600000;
const pad = n => String(n).padStart(2, "0");
export const keyOf = t => { const d = new Date(t + TZ); return d.getUTCFullYear() + "-" + pad(d.getUTCMonth() + 1) + "-" + pad(d.getUTCDate()); };
export const midnight = t => Math.floor((t + TZ) / DAY) * DAY - TZ;
export const nextMidnight = t => midnight(t) + DAY;
export const uid = () => Date.now().toString(36) + Math.random().toString(36).slice(2, 7);
const createdOf = s => s.c || (s.id && s.id.length > 5 ? parseInt(s.id.slice(0, -5), 36) : 0) || 0;
// An auto Kasabay (work standby) stops at 6 PM of the day it started, Philippine time.
const kasEnd = (k, t) => { const stop = !k.auto ? null : k.stop || midnight(k.start) + 18 * 3600000; return stop ? Math.min(t, stop) : t; };

export function parseCurrent(b) {
  if (!b || b.active === false || !b.cat) return null;
  return { cat: b.cat, start: b.start, kas: Array.isArray(b.kas) ? b.kas : [], sub: b.sub || undefined };
}
export const currentBody = c => c ? { active: true, cat: c.cat, start: c.start, kas: c.kas || [], sub: c.sub || null } : { active: false };

// Day keys a close at `now` may touch.
export function keysFor(current, now) {
  if (!current) return [];
  const from = Math.min(current.start, ...(current.kas || []).map(k => k.start));
  const keys = [];
  for (let d = midnight(from); d < now; d = nextMidnight(d)) keys.push(keyOf(d));
  return keys;
}

// days: { key: { sessions: [], kasabay: [] } } (mutated). Returns the set of changed keys.
function carve(days, start, end, touched) {
  for (let d = midnight(start); d < end; d = nextMidnight(d)) {
    const key = keyOf(d), day = days[key];
    if (!day || !day.sessions.length) continue;
    const out = []; let changed = false;
    day.sessions.forEach(s => {
      if (s.end <= start || s.start >= end) { out.push(s); return; }
      changed = true;
      let keptFirst = false;
      if (s.start < start && start - s.start >= MIN) { out.push(Object.assign({}, s, { end: start, c: createdOf(s) })); keptFirst = true; }
      if (s.end > end && s.end - end >= MIN) out.push(Object.assign({}, s, { id: keptFirst ? uid() : s.id, c: createdOf(s), start: end }));
    });
    if (changed) { day.sessions = out; touched.add(key); }
  }
}
const dayOf = (days, key) => (days[key] = days[key] || { sessions: [], kasabay: [] });

export function addSession(days, cat, start, end, sub, touched) {
  carve(days, start, end, touched);
  const created = Date.now();
  for (let s = start; s < end;) {
    const e = Math.min(end, nextMidnight(s));
    if (e - s >= MIN) {
      const key = keyOf(s), rec = { id: uid(), c: created, cat, start: s, end: e };
      if (sub) rec.sub = sub;
      dayOf(days, key).sessions.push(rec); touched.add(key);
    }
    s = e;
  }
}
function addKas(days, cat, start, end, touched) {
  for (let s = start; s < end;) {
    const e = Math.min(end, nextMidnight(s));
    if (e - s >= MIN) {
      const key = keyOf(s);
      dayOf(days, key).kasabay.push({ id: uid(), c: Date.now(), cat, start: s, end: e });
      touched.add(key);
    }
    s = e;
  }
}

// Tap on a tile: the running one stops, any other switches to it. Returns { current, touched }.
export function tap(days, current, cat, now) {
  const touched = new Set();
  if (current) {
    addSession(days, current.cat, current.start, now, current.sub, touched);
    (current.kas || []).forEach(k => addKas(days, k.cat, k.start, kasEnd(k, now), touched));
    if (current.cat === cat) return { current: null, touched };
  }
  return { current: { cat, start: now, kas: [] }, touched };
}

// Schedules that auto-start a Kasabay, same as time-log/index.html (schedSpan, autoKas), in Philippine time.
const hmMs = hm => { const [h, m] = String(hm).split(":").map(Number); return h * 3600000 + m * MIN; };
export function autoKas(schedules, cat, t, ok) {
  const span = s => {
    const len = hmMs(s.end) - hmMs(s.start) + (hmMs(s.end) <= hmMs(s.start) ? DAY : 0);   // an overnight shift ends the next day
    const win = d => {
      if (!s.days.includes(new Date(d + TZ).getUTCDay()) || (s.until && keyOf(d) > s.until)) return null;
      return [d + hmMs(s.start), d + hmMs(s.start) + len];
    };
    return [win(midnight(t) - DAY), win(midnight(t))].find(w => w && t >= w[0] && t < w[1]);
  };
  const out = [];
  (schedules || []).forEach(s => {
    if (!s || s.cat === cat || !Array.isArray(s.days) || !ok(s.cat) || out.some(k => k.cat === s.cat)) return;
    const w = span(s);
    if (w) out.push({ cat: s.cat, start: t, auto: true, stop: w[1] });
  });
  return out;
}

// Taps made on the iPhone's widget or a shortcut, oldest first, each with the time it was tapped.
//   q: { kind: "start" | "stop", tile, sub?, kasabay?: [tile], at }
// A tap from before the last log started is old news and is left out. That also makes it safe to send a tap twice.
// `tiles` is the account's tile list (null if it never changed them, so any tile is taken).
export function applyTaps(days, current, taps, tiles, schedules) {
  const touched = new Set(), was = current;
  const tile = id => tiles ? tiles.find(c => c.id === id && !c.hidden) : { id };
  const startedSince = at => Object.values(days).some(d => d.sessions.some(s => s.start >= at));
  taps.slice().sort((a, b) => a.at - b.at).forEach(q => {
    if (current ? current.start >= q.at : startedSince(q.at)) return;
    if (q.kind === "stop") {
      if (!current) return;
      const r = tap(days, current, current.cat, q.at);
      current = r.current; r.touched.forEach(k => touched.add(k));
      return;
    }
    const c = tile(q.tile);
    if (!c) return;
    if (!current || current.cat !== q.tile) {
      const r = tap(days, current, q.tile, q.at);
      r.touched.forEach(k => touched.add(k));
      current = Object.assign(r.current, { kas: autoKas(schedules, q.tile, q.at, id => !!tile(id)) });
    } else current = Object.assign({}, current, { kas: (current.kas || []).slice() });
    if (q.sub && !current.sub && (!tiles || subsOf(c).includes(q.sub))) current.sub = q.sub;
    (q.kasabay || []).forEach(k => {
      if (tile(k) && k !== current.cat && !current.kas.some(x => x.cat === k)) current.kas.push({ cat: k, start: q.at });
    });
  });
  return { current, touched, same: !touched.size && JSON.stringify(currentBody(current)) === JSON.stringify(currentBody(was)) };
}

// Specifically labels, same as time-log/index.html (SUB_SUGGEST, subsOf, pickSub).
const SUB_SUGGEST = {
  "biyahe": ["Car", "Jeep", "Motor", "LRT", "MRT", "Tric", "Bus"],
  "morning routine": ["Prep food", "Ligo", "Coffee"],
  "kain": ["Breakfast", "Lunch", "Dinner", "Snack"],
  "tulog/pahinga": ["Tulog", "Nap", "Pahinga"],
  "gym": ["Push", "Pull", "Legs", "Cardio"],
  "school": ["Class", "Assignment", "Thesis", "Exam"],
  "review": ["Reading", "Practice test", "Notes"],
  "internship": ["Tickets", "Meeting", "Deep work"],
  "work": ["Tickets", "Meeting", "Deep work"],
  "coaching": ["Check-ins", "Programming", "Calls"],
  "content": ["Script", "Shoot", "Edit", "Post"],
  "side projects": ["Coding", "Planning"],
  "org": ["Meeting", "Event"],
  "scroll": ["TikTok", "IG", "FB", "YouTube"],
  "clients": ["Calls", "Project work", "Invoices"],
  "negosyo": ["Orders", "Inventory", "Accounting"],
  "family": ["Kids", "Bonding", "Errands"],
  "chores": ["Linis", "Laba", "Luto"],
  "hobby": ["Games", "Music", "Reading"],
  "friends": ["Hangout", "Call"],
  "faith": ["Church", "Prayer", "Bible study"]
};
export const subsOf = c => !c ? [] : Array.isArray(c.subs) ? c.subs : (SUB_SUGGEST[String(c.name || "").toLowerCase()] || []);
// Labeling an unlabeled log covers the whole log. Changing to another label saves the old stretch and
// starts a new one from now. The same label again (or null) clears it. Kasabay keep running through it.
export function pickSub(days, current, sub, now) {
  const touched = new Set(), c = Object.assign({}, current, { kas: current.kas || [] });
  if (!sub || c.sub === sub) delete c.sub;
  else if (c.sub && now - c.start >= MIN) {
    addSession(days, c.cat, c.start, now, c.sub, touched);
    c.start = now; c.sub = sub;
  } else c.sub = sub;
  return { current: c, touched };
}
