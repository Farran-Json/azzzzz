// World event ordering shared by the website (/api/world-events) and the Discord commands (/events, /buyevent, /event-orders, /event-status).
// Orders are paid from the wallet immediately and then wait for staff: nothing is deployed to the game server automatically.
import { process } from "../../cloudflare/src/lib/compat.js";
import crypto from "node:crypto";
import { update, push } from "./wallet.mjs";

const fail = (message, status = 400) => Object.assign(new Error(message), { status });
export const ukDay = () => new Intl.DateTimeFormat("en-CA", { timeZone: "Europe/London", year: "numeric", month: "2-digit", day: "2-digit" }).format(new Date());
export const defaults = {
  enabled: { loot: true, horde: true, gas: true },
  lootTiers: [
    { id: "standard", name: "Standard Supply Airdrop", description: "Food, water, basic medical supplies, clothing and everyday survival equipment.", package: "Food and drink · basic medical supplies · civilian clothing · backpacks · utility equipment · common ammunition", price: null, enabled: true },
    { id: "military", name: "Military Airdrop", description: "A stronger military package for geared survivors.", package: "Military clothing · combat helmet · plate carrier · military backpack · assault rifle package with compatible magazines and ammunition · medical supplies · grenades", price: null, enabled: true },
    { id: "elite", name: "Elite Black Market Airdrop", description: "Premium weapons, armour, explosives and medical supplies.", package: "1 M4A1 · 1 FAL/LAR · 1 VSD/SVD where supported · compatible suppressors and attachments · 4 M4, 3 FAL/LAR and 2 SVD magazines · extra ammunition · 2 plate carriers with pouches and holsters · 2 combat helmets · 2 NVG sets · 2 tactical clothing kits · high-capacity backpacks · IED, plastic explosive and remote detonator · 2 medical kits, blood bags, saline, morphine and epinephrine · 2 frag and 2 smoke grenades · rangefinder and military knife", price: 20000, enabled: true }
  ],
  horde: { prices: { "10": 20000, "20": 35000, "30": 50000, "45": 70000, "60": 90000 }, maxZombies: 200, durations: [10, 20, 30, 45, 60] },
  gas: { prices: { "10": 20000, "20": 35000, "30": 50000, "45": 70000, "60": 90000 }, durations: [10, 20, 30, 45, 60] },
  airdropDuration: 30,
  notes: "Prices must be configured by an administrator before the corresponding purchase can be made."
};
export async function getConfig(store) {
  const saved = await store.get("config", { type: "json" }) || {};
  const mergePrices = (base, custom) => Object.fromEntries(Object.entries(base).map(([k, fallback]) => {
    const value = Number(custom?.[k]); return [k, Number.isSafeInteger(value) && value >= 1 ? value : fallback];
  }));
  return {
    ...defaults, ...saved,
    enabled: { ...defaults.enabled, ...(saved.enabled || {}) },
    lootTiers: defaults.lootTiers.map(t => ({ ...t, ...(saved.lootTiers || []).find(x => x.id === t.id) })),
    horde: { ...defaults.horde, ...(saved.horde || {}), prices: mergePrices(defaults.horde.prices, saved.horde?.prices) },
    gas: { ...defaults.gas, ...(saved.gas || {}), prices: mergePrices(defaults.gas.prices, saved.gas?.prices) }
  };
}
export async function listPrefix(store, prefix) {
  const { blobs = [] } = await store.list({ prefix });
  const out = [];
  for (const item of blobs) { const v = await store.get(item.key, { type: "json" }); if (v) out.push(v); }
  return out;
}
export function priceFor(config, body) {
  if (body.type === "loot") {
    if (!config.enabled.loot) throw new Error("Loot airdrops are currently disabled.");
    const tier = config.lootTiers.find(x => x.id === body.tier && x.enabled);
    if (!tier || !Number.isSafeInteger(Number(tier.price)) || Number(tier.price) < 1) throw new Error("That airdrop tier is not available yet. Ask an admin to configure its price.");
    return { price: Number(tier.price), event: tier.name, details: { tier: tier.id, duration: config.airdropDuration || 30 } };
  }
  if (body.type === "horde") {
    const zombies = Number(body.zombies), duration = Number(body.duration), h = config.horde;
    if (!config.enabled.horde || !h.durations.includes(duration) || !Number.isInteger(zombies) || zombies < 10 || zombies > Math.min(200, h.maxZombies) || zombies % 10) throw new Error("Choose 10–200 zombies in steps of 10 and a valid duration.");
    const maxPrice = Number(h.prices?.[String(duration)]);
    if (!Number.isSafeInteger(maxPrice) || maxPrice < 1) throw new Error("That zombie horde duration has not been priced by an admin yet.");
    const price = Math.max(1, Math.ceil(maxPrice * zombies / 200));
    return { price, event: "Zombie Horde", details: { zombies, duration, maxZombiesPrice: maxPrice } };
  }
  if (body.type === "gas") {
    const duration = Number(body.duration), g = config.gas;
    const price = g.prices[String(duration)];
    if (!config.enabled.gas || !g.durations.includes(duration) || !Number.isSafeInteger(Number(price)) || Number(price) < 1) throw new Error("That gas airdrop duration is not available yet. Ask an admin to configure its price.");
    return { price: Number(price), event: "Custom Gas Airdrop", details: { duration } };
  }
  throw new Error("Unknown event type.");
}
export async function mutate(store, key, fn) {
  for (let i = 0; i < 8; i++) {
    const current = await store.getWithMetadata(key, { type: "json" });
    if (!current?.data) throw new Error("Record not found.");
    const next = fn(structuredClone(current.data));
    const result = await store.setJSON(key, next, { onlyIfMatch: current.etag });
    if (result?.modified !== false) return next;
  }
  throw new Error("This record is being changed by another request. Please retry.");
}

export const STATUSES = ["Pending", "Approved", "Queued", "Deploying", "Deployed", "Rejected", "Refunded", "Failed"];
export const describeOrder = o => {
  const d = o.details || {};
  const what = o.type === "horde" ? `${d.zombies} zombies for ${d.duration} min` : o.type === "gas" ? `gas zone for ${d.duration} min` : `${d.tier} airdrop`;
  return `**${o.event}** (${what}) — £${Number(o.price).toLocaleString("en-GB")}`;
};
// Tell staff in a Discord channel (DISCORD_EVENTS_CHANNEL_ID) so orders are never missed. Best effort.
export async function notifyStaff(content) {
  const token = (process.env.DISCORD_BOT_TOKEN || "").trim(), channel = (process.env.DISCORD_EVENTS_CHANNEL_ID || "").trim();
  if (!token || !/^\d{17,20}$/.test(channel)) return;
  await fetch(`https://discord.com/api/v10/channels/${channel}/messages`, { method: "POST", headers: { Authorization: `Bot ${token}`, "content-type": "application/json" }, body: JSON.stringify({ content, allowed_mentions: { parse: [] } }) }).catch(() => {});
}
// Buy an event with wallet money. Throws an Error (with .status) the caller can show to the player.
export async function placeOrder({ wallet, orders, configStore, discordId, body }) {
  const user = await wallet.get("u/" + discordId, { type: "json" });
  if (!user?.gts?.length) throw fail("Link an Xbox gamertag to your Discord account before ordering.");
  const gamertag = user.gts.find(g => String(g).toLowerCase() === String(body.gamertag || user.gts[0]).trim().toLowerCase());
  if (!gamertag) throw fail("Choose a gamertag already linked to your Discord account.");
  const priced = priceFor(await getConfig(configStore), body);
  const orderId = "AZ-" + crypto.randomBytes(5).toString("hex").toUpperCase(), day = ukDay();
  const order = { id: orderId, discordId, discordName: user.name || discordId, gamertag, type: body.type, event: priced.event, details: priced.details, price: priced.price, created: Date.now(), day, paymentStatus: "Paid", status: "Pending", adminNotes: "", refundIssued: false, history: [{ status: "Pending", at: Date.now(), by: "system", note: "Purchase submitted" }] };
  await orders.setJSON("o/" + orderId, order);
  try {
    await update(wallet, "u/" + discordId, u => {
      if (!u.gts?.length) throw new Error("Link an Xbox gamertag before ordering.");
      if (!u.gts?.some(g => String(g).toLowerCase() === gamertag.toLowerCase())) throw new Error("That gamertag is no longer linked to your account.");
      u.eventDailyByGamertag ||= {};
      const gt = gamertag.toLowerCase();
      u.eventDailyByGamertag[gt] ||= {};
      for (const oldDay of Object.keys(u.eventDailyByGamertag[gt])) if (oldDay < day) delete u.eventDailyByGamertag[gt][oldDay];
      const daily = u.eventDailyByGamertag[gt][day] || {};
      if (daily[body.type]) throw new Error("You have already purchased this event type today for this gamertag. You can buy one of each event category per UK day, per gamertag.");
      if ((u.balance || 0) < priced.price) throw new Error(`Not enough wallet funds. Your balance is £${Number(u.balance || 0).toLocaleString("en-GB")}.`);
      u.balance -= priced.price;
      u.eventDailyByGamertag[gt][day] ||= {}; u.eventDailyByGamertag[gt][day][body.type] = orderId;
      push(u, -priced.price, `World event ${orderId}: ${priced.event}`);
      return u;
    });
  } catch (e) { await orders.delete("o/" + orderId); throw fail(e.message); }
  await notifyStaff(`🛒 **New event order ${orderId}** from **${gamertag}** — ${describeOrder(order)}. Review: \`/event-status order:${orderId}\` or the website Admin → Events.`);
  return order;
}
// Staff changes an order's status. Rejected / Refunded / Failed automatically refunds the wallet exactly once.
export async function setOrderStatus({ wallet, orders, orderId, status, notes, by }) {
  if (!STATUSES.includes(status)) throw fail("Invalid order status.");
  let order;
  try {
    order = await mutate(orders, "o/" + orderId, o => {
      if (o.refundIssued) throw new Error("This order has already been refunded and is locked.");
      if (o.refundPending && !["Rejected", "Refunded", "Failed"].includes(status)) throw new Error("This order has a pending refund and must be reconciled first.");
      o.status = status; o.adminNotes = String(notes || o.adminNotes || "").slice(0, 1000);
      o.history ||= []; o.history.push({ status, at: Date.now(), by, note: String(notes || "").slice(0, 300) });
      if (["Rejected", "Refunded", "Failed"].includes(status)) o.refundPending = true;
      return o;
    });
  } catch (e) { throw fail(e.message, 409); }
  if (["Rejected", "Refunded", "Failed"].includes(status)) {
    try {
      await update(wallet, "u/" + order.discordId, u => {
        u.eventRefunds ||= [];
        if (!u.eventRefunds.includes(order.id)) {
          u.balance = (u.balance || 0) + order.price;
          push(u, order.price, `Refund ${order.id}: ${status}`);
          u.eventRefunds.push(order.id);
          u.eventRefunds = u.eventRefunds.slice(-500);
        }
      });
      order = await mutate(orders, "o/" + orderId, o => { o.refundIssued = true; o.refundPending = false; o.paymentStatus = "Refunded"; return o; });
    } catch (e) { throw fail(`Refund is pending and can safely be retried: ${e.message}`, 500); }
  }
  await notifyStaff(`📦 Order **${order.id}** (${order.gamertag}) is now **${status}**${notes ? ` — ${String(notes).slice(0, 200)}` : ""}.`);
  return order;
}
