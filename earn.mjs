// Runs every 10 minutes: pays linked players for playtime and PvP kills.
import { getStore, process } from "../../cloudflare/src/lib/compat.js";
import { getAdm } from "../lib/nitrado.mjs";
import { RATES, credit, update, gtKey } from "../lib/wallet.mjs";
const PL = /Player "([^"]*)"\s*\(id=([^\s)]*)/;
export default async () => {
  const st = getStore("wallet"), s = (await st.get("state", { type: "json" })) || {}, now = Date.now();
  const { name, text } = await getAdm();
  const online = new Map(), kills = [];
  for (const line of text.split(/\r?\n/)) {
    const i = line.indexOf("|"); if (i < 0) continue;
    const b = line.slice(i + 1), p = b.match(PL);
    if (/ is connected/.test(b) && p) online.set(p[2], p[1]);
    else if (/has been disconnected/.test(b) && p) online.delete(p[2]);
    else if (/\) killed by Player/.test(b) && p) { const k = b.split(/\) killed by /)[1].match(PL); if (k) kills.push([k[1], p[1]]) }
  }
  // first ever run: don't pay for old kills; new log file after a restart: count from the top
  const from = s.file == null ? kills.length : s.file === name ? (s.kills || 0) : 0;
  const mins = Math.min(15, s.last ? (now - s.last) / 60000 : 10), cool = s.cool || {}, ids = new Map(), plan = new Map(), paid = new Set();
  for (const k in cool) if (now - cool[k] > 36e5) delete cool[k];
  const find = async g => { const k = g.toLowerCase(); if (!ids.has(k)) ids.set(k, (await st.get(gtKey(g), { type: "json" })) || null); return ids.get(k) };
  const add = (id, amt, note) => { if (!plan.has(id)) plan.set(id, []); plan.get(id).push([amt, note]) };
  // one playtime payment per person per run, even if several of their accounts are online
  for (const g of online.values()) { const id = await find(g); if (id && !paid.has(id)) { paid.add(id); add(id, mins * RATES.play / 60, "Playtime") } }
  for (const [k, v] of kills.slice(from)) {
    if (k === v) continue;
    const kid = await find(k); if (!kid || kid === await find(v)) continue; // killing your own other account pays nothing
    const ck = kid + "|" + v.toLowerCase(); if (cool[ck] && now - cool[ck] < RATES.killCooldownMin * 6e4) continue;
    cool[ck] = now; add(kid, RATES.kill, "PvP kill: " + v);
  }
  for (const [id, list] of plan) { try { await update(st, "u/" + id, u => { for (const [a, n] of list) credit(u, a, n) }) } catch {} }
  await st.setJSON("state", { file: name, kills: kills.length, last: now, cool });
};
export const config = { schedule: "*/10 * * * *" };
