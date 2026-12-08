// Money settings. Change these numbers to tune the economy. play = £ per hour online.
export const RATES = { play: 500, kill: 1000, dailyCap: 5000, killCooldownMin: 60, maxAccounts: 3 };
export const money = n => "£" + Number(n || 0).toLocaleString("en-GB");
export const gtKey = g => "gt/" + encodeURIComponent(g.toLowerCase());
export const label = u => (u.gts && u.gts[0]) || u.name;
const ukDay = t => new Date(t).toLocaleDateString("en-CA", { timeZone: "Europe/London" });
export const push = (u, a, n) => { u.ledger = [{ t: Date.now(), a, n }, ...(u.ledger || [])].slice(0, 30) };

export function credit(u, amt, note) {
  const d = ukDay(Date.now());
  if (!u.day || u.day.d !== d) u.day = { d, amt: 0 };
  const a = Math.min(Math.floor(amt), RATES.dailyCap - u.day.amt);
  if (a <= 0) return 0;
  u.day.amt += a; u.balance = (u.balance || 0) + a;
  const m = note === "Playtime" && (u.ledger || []).find(e => e.n === note && ukDay(e.t) === d);
  if (m) { m.a += a; m.t = Date.now() } else push(u, a, note);
  return a;
}
// Read-modify-write with an etag check so two requests can't overwrite each other (stops double-spending).
export async function update(st, key, fn) {
  for (let i = 0; i < 6; i++) {
    const r = await st.getWithMetadata(key, { type: "json" });
    if (!r || !r.data) throw new Error("No linked player found");
    const out = fn(r.data);
    const w = await st.setJSON(key, r.data, { onlyIfMatch: r.etag });
    if (w && w.modified === false) continue;
    return out;
  }
  throw new Error("Busy, please try again");
}
export async function everyone(st) { const { blobs } = await st.list({ prefix: "u/" }); return (await Promise.all(blobs.map(b => st.get(b.key, { type: "json" })))).filter(Boolean) }
export async function resolve(st, w) {
  w = String(w || "").trim(); if (!w) return null;
  const id = /^\d{15,}$/.test(w) ? w : await st.get(gtKey(w), { type: "json" });
  return id && (await st.get("u/" + id, { type: "json" })) ? id : null;
}
export async function adjust(st, id, amt, note) {
  if (!amt) { const u = await st.get("u/" + id, { type: "json" }); if (!u) throw new Error("No linked player found"); return u }
  return update(st, "u/" + id, u => {
    if ((u.balance || 0) + amt < 0) throw new Error(`Not enough money (they have ${money(u.balance)})`);
    u.balance = (u.balance || 0) + amt; push(u, amt, note || (amt > 0 ? "Admin credit" : "Purchase")); return u;
  });
}
export async function transfer(st, from, to, amt) {
  if (from === to) throw new Error("You can't pay yourself");
  const sender = await update(st, "u/" + from, u => {
    if ((u.balance || 0) < amt) throw new Error(`Not enough money (you have ${money(u.balance)})`);
    u.balance -= amt; push(u, -amt, "Sent money"); return u;
  });
  try {
    const r = await update(st, "u/" + to, u => { u.balance = (u.balance || 0) + amt; push(u, amt, "Received from " + label(sender)); return u });
    await update(st, "u/" + from, u => { const e = u.ledger.find(x => x.n === "Sent money"); if (e) e.n = "Sent to " + label(r) });
    return { to: label(r), balance: sender.balance };
  } catch (e) {
    await update(st, "u/" + from, u => { u.balance += amt; push(u, amt, "Refund (transfer failed)") });
    throw new Error("Transfer failed, you were refunded");
  }
}
