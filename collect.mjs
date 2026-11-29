// Polite collector for the Sushiro HK public "sushipass" API.
//  - identifies itself honestly (named User-Agent with a URL)
//  - one storelist request per run (live waits); a slot snapshot at most once an hour,
//    requested sequentially with a pause between stores
//  - on 403/429 it stops and backs off (6h, doubling, max 48h) — it never retries around a block
// Output: data/waits/<HK date>.jsonl, data/slots/<HK date>.jsonl ({t, d:[dates], c:{storeId:[count per date]}}), stats.json (avg wait by store x weekday x hour), state.json
import fs from "node:fs";

const BASE = "https://sushipass.sushiro.com.hk/api/1.1/info";
const UA = "SandolifeSushiroCollector/1.0 (+https://sushiro.sandolife.site)";
const SLOT_EVERY_MS = 55 * 60 * 1000;
const PAUSE_MS = 400;
const LIMIT = Number(process.env.STORE_LIMIT || 0); // testing only

const now = Date.now();
const hk = new Date(now + 8 * 3600 * 1000);
const day = hk.toISOString().slice(0, 10);
const dow = hk.getUTCDay();
const hour = hk.getUTCHours();

const readJson = (p, fb) => { try { return JSON.parse(fs.readFileSync(p, "utf8")); } catch { return fb; } };
const state = readJson("state.json", { blockedUntil: 0, strikes: 0, lastSlotsAt: 0 });
const save = (p, v) => fs.writeFileSync(p, JSON.stringify(v) + "\n");
const append = (p, v) => { fs.mkdirSync(p.replace(/\/[^/]+$/, ""), { recursive: true }); fs.appendFileSync(p, JSON.stringify(v) + "\n"); };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

class Blocked extends Error {}
async function get(path) {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), 15000);
  try {
    const r = await fetch(`${BASE}/${path}`, { headers: { "User-Agent": UA, Accept: "application/json" }, signal: ctrl.signal });
    if (r.status === 403 || r.status === 429) throw new Blocked(`upstream ${r.status}`);
    if (!r.ok) throw new Error(`upstream ${r.status}`);
    return await r.json();
  } finally { clearTimeout(timer); }
}

function backoff(reason) {
  state.strikes = (state.strikes || 0) + 1;
  const hours = Math.min(6 * 2 ** (state.strikes - 1), 48);
  state.blockedUntil = now + hours * 3600 * 1000;
  state.reason = `${reason} at ${new Date(now).toISOString()}`;
  save("state.json", state);
  console.log(`blocked (${reason}); backing off ${hours}h`);
}

if (now - (state.lastWaitAt || 0) < 5 * 60 * 1000) {
  console.log("last snapshot under 5 min ago; skipping");
  process.exit(0);
}
if (now < state.blockedUntil) {
  console.log(`backing off until ${new Date(state.blockedUntil).toISOString()}; skipping`);
  process.exit(0);
}

try {
  let list = await get("storelist");
  if (LIMIT) list = list.slice(0, LIMIT);
  // OFFLINE_CLOSED = store closed; storeStatus OPEN = trading (OFFLINE_MANUAL just means online ticketing is off). `wait` is estimated minutes (0,5,10..., cap 180).
  const open = (s) => (s.storeStatus ? s.storeStatus === "OPEN" : !!s.netTicketStatus && s.netTicketStatus !== "OFFLINE_CLOSED");

  // live waits snapshot + running averages
  const w = {};
  const g = {}; // groups waiting
  const stats = readJson("stats.json", { version: 1, since: day, samples: 0, stores: {} });
  for (const s of list) {
    if (!open(s)) continue;
    w[s.id] = s.wait;
    g[s.id] = s.waitingGroup;
    const cell = `${dow}-${hour}`;
    const st = (stats.stores[s.id] = stats.stores[s.id] || {});
    const c = (st[cell] = st[cell] || [0, 0]);
    c[0] += s.wait; c[1] += 1;
  }
  stats.samples += 1;
  stats.updatedAt = new Date(now).toISOString();
  append(`data/waits/${day}.jsonl`, { t: new Date(now).toISOString(), w, g });
  save("stats.json", stats);

  // hourly slot-count snapshot (party of 2), sequential and unhurried
  if (now - (state.lastSlotsAt || 0) >= SLOT_EVERY_MS) {
    const counts = {}; // storeId -> { date: n }
    const dates = new Set();
    for (const s of list) {
      const rows = await get(`reservationtimeslots?storeid=${s.id}&numpersons=2`);
      for (const r of rows) {
        if (r.availability !== "AVAILABLE") continue;
        const d = `${r.date.slice(0, 4)}-${r.date.slice(4, 6)}-${r.date.slice(6, 8)}`;
        dates.add(d);
        (counts[s.id] = counts[s.id] || {})[d] = (counts[s.id][d] || 0) + 1;
      }
      await sleep(PAUSE_MS);
    }
    // compact: shared date list + per-store count arrays aligned to it
    const d = [...dates].sort();
    const c = {};
    for (const [id, m] of Object.entries(counts)) c[id] = d.map((x) => m[x] || 0);
    append(`data/slots/${day}.jsonl`, { t: new Date(now).toISOString(), d, c });
    state.lastSlotsAt = now;
  }
  state.lastWaitAt = now;
  state.strikes = 0; state.blockedUntil = 0; delete state.reason;
  save("state.json", state);
  console.log(`ok: ${Object.keys(w).length} open stores`);
} catch (e) {
  if (e instanceof Blocked) backoff(e.message);
  else console.log(`transient error, nothing saved: ${e.message}`);
}
