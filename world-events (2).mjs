import { getStore, process } from "../../cloudflare/src/lib/compat.js";
import crypto from "node:crypto";
import { getConfig, listPrefix, placeOrder, setOrderStatus } from "../lib/world-events.mjs";

const json = (data, status = 200) => new Response(JSON.stringify(data), { status, headers: { "content-type": "application/json", "cache-control": "no-store" } });
const sign = (value, KEY) => crypto.createHmac("sha256", KEY).update(value).digest("base64url");
function sessionId(req, KEY) {
  const raw = (req.headers.get("cookie") || "").match(/(?:^|; )s=([^;]+)/)?.[1];
  if (!raw || !KEY) return null;
  const [payload, signature] = raw.split(".");
  if (!payload || !signature) return null;
  const expected = sign(payload, KEY);
  if (signature.length !== expected.length || !crypto.timingSafeEqual(Buffer.from(signature), Buffer.from(expected))) return null;
  try { const value = JSON.parse(Buffer.from(payload, "base64url")); return value.exp > Date.now() ? value.id : null; } catch { return null; }
}
export default async req => {
  const KEY = process.env.SESSION_SECRET || "";
  const ADMINS = new Set((process.env.ADMIN_IDS || "").split(",").map(x => x.trim()).filter(Boolean));
  const url = new URL(req.url), path = url.pathname, id = sessionId(req, KEY), admin = !!id && ADMINS.has(id);
  const wallet = getStore("wallet"), orders = getStore("world-event-orders"), configStore = getStore("world-event-settings");
  if (path === "/api/world-events" && req.method === "GET") {
    const config = await getConfig(configStore);
    const mine = id ? (await listPrefix(orders, "o/")).filter(x => x.discordId === id).sort((a,b) => b.created - a.created).slice(0,30) : [];
    const all = admin ? (await listPrefix(orders, "o/")).sort((a,b) => b.created - a.created).slice(0,200) : undefined;
    const user = id ? await wallet.get("u/" + id, { type: "json" }) : null;
    return json({ config, orders: mine, adminOrders: all, balance: user?.balance ?? null, gamertags: user?.gts || [], admin });
  }
  if (path === "/api/world-events/purchase" && req.method === "POST") {
    if (!id) return json({ error: "Log in with Discord before ordering an event." }, 401);
    const body = await req.json().catch(() => ({}));
    try {
      const order = await placeOrder({ wallet, orders, configStore, discordId: id, body });
      return json({ ok: true, order: { id: order.id, event: order.event, price: order.price, status: order.status }, message: "Order received. It is awaiting admin review; the event has not been deployed yet." }, 201);
    } catch (e) { return json({ error: e.message }, e.status || 400); }
  }
  if (path === "/api/admin/world-events/config" && req.method === "PUT") {
    if (!admin) return json({ error: "Admins only." }, 403);
    const body = await req.json().catch(() => ({}));
    const current = await getConfig(configStore);
    const safePrice = (value, fallback) => { if (value === "" || value === null) return fallback; const n = Number(value); return Number.isSafeInteger(n) && n >= 0 ? n : fallback; };
    const next = {
      ...current,
      enabled: { loot: body.enabled?.loot !== false, horde: body.enabled?.horde !== false, gas: body.enabled?.gas !== false },
      lootTiers: current.lootTiers.map(t => ({ ...t, enabled: body.lootTiers?.[t.id]?.enabled !== false, price: safePrice(body.lootTiers?.[t.id]?.price, t.price) })),
      horde: {
        ...current.horde,
        prices: { ...current.horde.prices, ...Object.fromEntries([10,20,30,45,60].map(n => [String(n), safePrice(body.horde?.prices?.[String(n)], current.horde.prices[String(n)])])) },
        maxZombies: Math.min(200, Math.max(10, Number.isInteger(Number(body.horde?.maxZombies)) ? Number(body.horde.maxZombies) : current.horde.maxZombies))
      },
      gas: { ...current.gas, prices: { ...current.gas.prices, ...Object.fromEntries([10,20,30,45,60].map(n => [String(n), safePrice(body.gas?.prices?.[String(n)], current.gas.prices[String(n)])])) } }
    };
    await configStore.setJSON("config", next);
    return json({ ok: true, config: next });
  }
  const orderMatch = path.match(/^\/api\/admin\/world-events\/orders\/([^/]+)$/);
  if (orderMatch && req.method === "PATCH") {
    if (!admin) return json({ error: "Admins only." }, 403);
    const orderId = decodeURIComponent(orderMatch[1]), body = await req.json().catch(() => ({}));
    try { const order = await setOrderStatus({ wallet, orders, orderId, status: body.status, notes: body.notes, by: id }); return json({ ok: true, order }); }
    catch (e) { return json({ error: e.message }, e.status || 400); }
  }
  return json({ error: "Not found." }, 404);
};
export const config = { path: ["/api/world-events", "/api/world-events/purchase", "/api/admin/world-events/config", "/api/admin/world-events/orders/*"] };
