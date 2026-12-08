// Discord side of factions: one role + one private channel per faction, membership driven by linked gamertags.
// Needs DISCORD_BOT_TOKEN, DISCORD_GUILD_ID and DISCORD_CLIENT_ID. The bot needs Manage Roles + Manage Channels
// (or Administrator) and its own role must sit ABOVE the faction roles (new roles are created below it, so this is automatic).
// Optional: DISCORD_FACTION_CATEGORY_ID puts every faction channel under one category.
import { getStore, process } from "../../cloudflare/src/lib/compat.js";
import { gtKey } from "./wallet.mjs";

const API = "https://discord.com/api/v10";
const VIEW = 1024n, SEND = 2048n, EMBED = 16384n, HISTORY = 65536n;
const lower = s => String(s || "").trim().toLowerCase();
export const slugify = n => lower(n).replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 40) || "faction";
const cfg = () => ({ token: (process.env.DISCORD_BOT_TOKEN || "").trim(), guild: (process.env.DISCORD_GUILD_ID || "").trim(), app: (process.env.DISCORD_CLIENT_ID || "").trim(), category: (process.env.DISCORD_FACTION_CATEGORY_ID || "").trim() });
export const discordConfigured = () => { const c = cfg(); return !!(c.token && c.guild && c.app); };

async function call(method, path, body, reason) {
  const { token } = cfg();
  const res = await fetch(API + path, { method, headers: { Authorization: `Bot ${token}`, "content-type": "application/json", ...(reason ? { "x-audit-log-reason": encodeURIComponent(reason) } : {}) }, body: body ? JSON.stringify(body) : undefined });
  let data = null; try { data = await res.json(); } catch { /* empty body */ }
  return { ok: res.ok, status: res.status, data };
}
const explain = r => r.status === 403 ? "Discord refused: the bot needs Manage Roles and Manage Channels (or Administrator) in your Discord server." : `Discord error ${r.status}.`;
export const everyoneOf = f => [f.leader, ...(f.members || [])].filter(Boolean).filter((g, i, a) => a.findIndex(x => lower(x) === lower(g)) === i);

// Creates the role and the private channel. Returns the object to store as faction.discord. Throws a readable Error on failure (and rolls back the role).
export async function createFactionAccess(name) {
  const { guild, app, category } = cfg();
  const role = await call("POST", `/guilds/${guild}/roles`, { name: name.slice(0, 100), permissions: "0", mentionable: true, hoist: false }, "AuthenticZ faction created");
  if (!role.ok) throw new Error(explain(role));
  const allow = String(VIEW | SEND | EMBED | HISTORY);
  const channel = await call("POST", `/guilds/${guild}/channels`, {
    name: `faction-${slugify(name)}`, type: 0, topic: `Private channel for ${name}. Base intrusion alerts are posted here.`, ...(category ? { parent_id: category } : {}),
    permission_overwrites: [{ id: guild, type: 0, deny: String(VIEW) }, { id: role.data.id, type: 0, allow }, { id: app, type: 1, allow }]
  }, "AuthenticZ faction channel");
  if (!channel.ok) { await call("DELETE", `/guilds/${guild}/roles/${role.data.id}`); throw new Error(explain(channel)); }
  await call("POST", `/channels/${channel.data.id}/messages`, { content: `🛡️ Welcome to **${name}**. Only members of this faction can see this channel. Base intrusion alerts will appear here.`, allowed_mentions: { parse: [] } });
  return { roleId: role.data.id, channelId: channel.data.id, channelName: channel.data.name, memberIds: [], unlinked: [], notInServer: [] };
}

// Brings the Discord role in line with the faction's member list. Only gamertags that are linked to a Discord account can be given the role.
export async function syncFaction(f) {
  const d = f.discord; if (!d?.roleId || !discordConfigured()) return null;
  const { guild } = cfg(), st = getStore("wallet"), want = new Map(), unlinked = [], notInServer = [], added = [], removed = [];
  for (const g of everyoneOf(f)) { const id = await st.get(gtKey(g), { type: "json" }); if (id) want.set(id, g); else unlinked.push(g); }
  const have = new Set(d.memberIds || []);
  for (const [id, g] of want) if (!have.has(id)) {
    const r = await call("PUT", `/guilds/${guild}/members/${id}/roles/${d.roleId}`);
    if (r.ok) { have.add(id); added.push(g); } else if (r.status === 404) notInServer.push(g); else throw new Error(explain(r));
  }
  for (const id of [...have]) if (!want.has(id)) {
    const r = await call("DELETE", `/guilds/${guild}/members/${id}/roles/${d.roleId}`);
    if (r.ok || r.status === 404) { have.delete(id); removed.push(id); } else throw new Error(explain(r));
  }
  Object.assign(d, { memberIds: [...have], unlinked, notInServer });
  return { added, removed, unlinked, notInServer };
}
export async function renameFactionAccess(f) {
  const d = f.discord; if (!d?.roleId || !discordConfigured()) return;
  await call("PATCH", `/guilds/${cfg().guild}/roles/${d.roleId}`, { name: f.name.slice(0, 100) });
  const c = await call("PATCH", `/channels/${d.channelId}`, { name: `faction-${slugify(f.name)}` });
  if (c.ok) d.channelName = c.data.name;
}
export async function deleteFactionAccess(f) {
  const d = f.discord; if (!d || !discordConfigured()) return;
  if (d.channelId) await call("DELETE", `/channels/${d.channelId}`);
  if (d.roleId) await call("DELETE", `/guilds/${cfg().guild}/roles/${d.roleId}`);
}
export const summary = r => !r ? "" : [
  r.added.length ? `${r.added.length} member${r.added.length === 1 ? "" : "s"} given access` : "",
  r.removed.length ? `${r.removed.length} removed` : "",
  r.unlinked.length ? `not linked yet (they get access automatically after /usernamelink): ${r.unlinked.join(", ")}` : "",
  r.notInServer.length ? `not in the Discord server yet: ${r.notInServer.join(", ")}` : ""
].filter(Boolean).join("; ");

// A player just linked/unlinked a gamertag (or logged in): give or take away roles for factions they belong to.
export async function syncUserFactions(discordId) {
  if (!discordConfigured()) return;
  const st = getStore("wallet"), fs = getStore("factions"), { guild } = cfg();
  const u = await st.get("u/" + discordId, { type: "json" }), gts = new Set((u?.gts || []).map(lower));
  for (const item of (await fs.list({ prefix: "f/" })).blobs) {
    const f = await fs.get(item.key, { type: "json" }); if (!f?.discord?.roleId) continue;
    const member = everyoneOf(f).some(g => gts.has(lower(g))), has = (f.discord.memberIds || []).includes(discordId);
    if (member === has) continue;
    const r = await call(member ? "PUT" : "DELETE", `/guilds/${guild}/members/${discordId}/roles/${f.discord.roleId}`);
    if (!r.ok && r.status !== 404) continue;
    if (member && r.status === 404) continue;
    f.discord.memberIds = member ? [...f.discord.memberIds, discordId] : f.discord.memberIds.filter(x => x !== discordId);
    f.discord.unlinked = (f.discord.unlinked || []).filter(g => !gts.has(lower(g)));
    await fs.setJSON(item.key, f);
  }
}
// Best-effort: rewrite the faction's announcement embed (flag stays, because attachments are not touched).
export async function refreshFactionPost(f) {
  const hook = (process.env.DISCORD_WEBHOOK_FACTIONS || "").trim(); if (!hook || !f.discordMessageId) return;
  const mime = String(f.flagData || "").slice(5, String(f.flagData || "").indexOf(";")), ext = mime === "image/jpeg" ? "jpg" : (mime.split("/")[1] || "png");
  const embed = { title: `🛡️ ${f.name}`, description: [f.description, `**Leader:** ${f.leader}`, `**Members (${f.members.length}):**\n${f.members.map(x => `• ${x}`).join("\n")}`].filter(Boolean).join("\n\n"), color: 0xb35cff, image: { url: `attachment://flag.${ext}` }, footer: { text: "AuthenticZ Factions" } };
  await fetch(`${hook.replace(/\/$/, "")}/messages/${f.discordMessageId}`, { method: "PATCH", headers: { "content-type": "application/json" }, body: JSON.stringify({ embeds: [embed], allowed_mentions: { parse: [] } }) }).catch(() => {});
}
