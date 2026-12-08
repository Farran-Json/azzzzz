// Bounty management shared by the website admin API and the Discord slash commands.
// Reward payouts go through the existing wallet (adjust) and are guarded against double payment.
import crypto from "node:crypto";
import { adjust, money } from "./wallet.mjs";
export const MAX_REWARD = 10_000_000;
const err = (m, code = 400) => Object.assign(new Error(m), { code });

export async function log(bs, actor, action, target, detail) {
  try { await bs.setJSON(`log/${new Date().toISOString()}-${crypto.randomBytes(2).toString("hex")}`, { t: Date.now(), actor, action, target, detail: detail || null }) }
  catch (e) { console.error("BOUNTY LOG FAILED", action, target, e.message) }
}
export function clean(b, { partial = false } = {}) {
  const out = {};
  if (!partial || b.target !== undefined) { const t = String(b.target || "").trim().replace(/\s+/g, " "); if (!/^[A-Za-z0-9 #_.-]{1,20}$/.test(t)) throw err("Enter a valid Xbox gamertag (letters, numbers and spaces, up to 20 characters)."); out.target = t }
  if (!partial || b.reward !== undefined) { const r = Number(b.reward); if (!Number.isInteger(r) || r < 1 || r > MAX_REWARD) throw err(`Reward must be a whole number from 1 to ${MAX_REWARD.toLocaleString("en-GB")}.`); out.reward = r }
  if (!partial || b.reason !== undefined) { const s = String(b.reason || "").trim().slice(0, 300); if (s.length < 3) throw err("Add a reason or description (at least 3 characters)."); out.reason = s }
  if (b.expiresAt !== undefined) {
    if (b.expiresAt === null || b.expiresAt === "") out.expiresAt = null;
    else { const e = Number(b.expiresAt); if (!Number.isFinite(e) || e <= Date.now()) throw err("The expiry must be a date in the future."); if (e > Date.now() + 366 * 864e5) throw err("The expiry can be at most one year away."); out.expiresAt = Math.trunc(e) }
  }
  return out;
}
// Etag-checked read-modify-write (same pattern as the wallet) so two admins can't overwrite each other.
export async function updateB(bs, key, fn) {
  for (let i = 0; i < 6; i++) {
    const r = await bs.getWithMetadata(key, { type: "json" });
    if (!r || !r.data) throw err("Not found", 404);
    const out = fn(r.data);
    const w = await bs.setJSON(key, r.data, { onlyIfMatch: r.etag });
    if (w && w.modified === false) continue;
    return out ?? r.data;
  }
  throw err("Busy, please try again", 503);
}
export async function createBounty(bs, actor, input) {
  const v = clean(input), id = crypto.randomBytes(3).toString("hex").toUpperCase();
  const item = { id, target: v.target, reward: v.reward, reason: v.reason, expiresAt: v.expiresAt ?? null, created: Date.now(), createdBy: actor, status: "active" };
  await bs.setJSON("b/" + id, item); await log(bs, actor, "bounty.create", id, { target: item.target, reward: item.reward, expiresAt: item.expiresAt });
  return item;
}
export async function editBounty(bs, actor, id, input) {
  const v = clean(input, { partial: true });
  const b = await updateB(bs, "b/" + id, x => { if (x.status !== "active") throw err(`Only active bounties can be edited (this one is ${x.status}).`); Object.assign(x, v, { updated: Date.now(), updatedBy: actor }) });
  await log(bs, actor, "bounty.edit", id, v); return b;
}
export async function cancelBounty(bs, actor, id, why) {
  const b = await updateB(bs, "b/" + id, x => { if (x.status !== "active") throw err(`Only active bounties can be cancelled (this one is ${x.status}).`); x.status = "cancelled"; x.closedAt = Date.now(); x.closedBy = actor });
  await log(bs, actor, "bounty.cancel", id, { why: why || null }); return b;
}
export async function removeBounty(bs, actor, id) {
  const b = await bs.get("b/" + id, { type: "json" }); if (!b) throw err("Bounty not found", 404);
  if (b.status === "claimed") throw err("Claimed bounties are kept as a payout record and cannot be removed.");
  if (b.status === "active") throw err("Cancel an active bounty before removing it.");
  await bs.delete("b/" + id); await log(bs, actor, "bounty.remove", id, { target: b.target, status: b.status }); return b;
}
// Lazily marks overdue active bounties as expired (called whenever bounties are read or claimed).
export async function expireDue(bs, items) {
  const now = Date.now();
  for (const b of items) if (b.status === "active" && b.expiresAt && b.expiresAt <= now) {
    try { await updateB(bs, "b/" + b.id, x => { if (x.status === "active" && x.expiresAt && x.expiresAt <= Date.now()) { x.status = "expired"; x.closedAt = x.expiresAt } }); b.status = "expired"; b.closedAt = b.expiresAt } catch {}
  }
  return items;
}
export async function reviewClaim(bs, ws, actor, claimId, decision) {
  const claim = await bs.get("c/" + claimId, { type: "json" });
  if (!claim || claim.status !== "pending") throw err("Pending claim not found.", 404);
  if (decision === "reject") {
    await updateB(bs, "c/" + claimId, c => { if (c.status !== "pending") throw err("Claim already reviewed."); c.status = "rejected"; c.reviewedBy = actor; c.reviewedAt = Date.now() });
    await log(bs, actor, "claim.reject", claimId, { bounty: claim.bountyId }); return { decision, claim: { ...claim, status: "rejected" } };
  }
  if (decision !== "approve") throw err("Decision must be approve or reject.");
  const b = await bs.get("b/" + claim.bountyId, { type: "json" });
  if (!b) throw err("The bounty for this claim no longer exists.", 404);
  const lateOk = b.status === "expired" && b.expiresAt && claim.created <= b.expiresAt; // submitted before it expired
  if (b.status !== "active" && !lateOk) throw err(`This bounty is ${b.status}, so it cannot be paid out.`);
  // Duplicate-payment guard: create-if-absent marker, one per claim, held until the payout is recorded.
  const lk = await bs.setJSON("payout/" + claimId, { state: "paying", t: Date.now(), by: actor, amount: b.reward, to: claim.discordId }, { onlyIfNew: true });
  if (lk && lk.modified === false) throw err("This claim has already been paid (or is being paid).", 409);
  try { await adjust(ws, claim.discordId, b.reward, `Bounty reward: ${b.target} (${b.id})`) }
  catch (e) { await bs.delete("payout/" + claimId).catch(() => {}); throw err("Payout failed, nothing was credited: " + e.message, 502) }
  const paidAt = Date.now();
  await bs.setJSON("payout/" + claimId, { state: "paid", t: paidAt, by: actor, amount: b.reward, to: claim.discordId, gamertag: claim.gamertag, bountyId: b.id, target: b.target });
  await updateB(bs, "c/" + claimId, c => { c.status = "approved"; c.reviewedBy = actor; c.reviewedAt = paidAt; c.paid = b.reward });
  await updateB(bs, "b/" + b.id, x => { x.status = "claimed"; x.claimedBy = claim.gamertag; x.claimId = claimId; x.closedAt = paidAt; x.paid = b.reward; x.paidAt = paidAt });
  await log(bs, actor, "claim.approve", claimId, { bounty: b.id, amount: b.reward, to: claim.discordId });
  return { decision, amount: b.reward, bounty: b, claim: { ...claim, status: "approved" }, money: money(b.reward) };
}
