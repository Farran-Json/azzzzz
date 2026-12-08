// Keeps a private history of base-building / placement actions from the admin log (admin website page + optional staff Discord channel).
import { getStore, process } from "../../cloudflare/src/lib/compat.js";
import { getAdm } from "../lib/nitrado.mjs";
import { parseBuilds } from "../lib/builds.mjs";
const KEEP = 1500, MAX_POSTS = 8;
export default async () => {
  if (!process.env.NITRADO_TOKEN) return;
  const store = getStore("build-events"), prior = await store.get("log", { type: "json" }) || { events: [], seen: [], seeded: false };
  const adm = await getAdm(), found = parseBuilds(adm.text, adm.name), seen = new Set(prior.seen);
  const fresh = found.filter(e => !seen.has(e.id)), now = Date.now();
  const events = [...prior.events, ...fresh.map(e => ({ ...e, at: now, file: adm.name }))].slice(-KEEP);
  const next = { events, seen: [...new Set([...prior.seen, ...found.map(e => e.id)])].slice(-KEEP * 2), seeded: true, lastScan: now, lastFile: adm.name };
  const token = (process.env.DISCORD_BOT_TOKEN || "").trim(), channel = (process.env.DISCORD_BUILDS_CHANNEL_ID || "").trim();
  if (prior.seeded && fresh.length && token && /^\d{17,20}$/.test(channel)) {   // never flood the channel with old history on the first run
    const lines = fresh.slice(0, MAX_POSTS).map(e => `\`${e.time}\` **${e.player}** ${e.action} **${e.item}**${e.tool ? ` with ${e.tool}` : ""} · X ${Math.round(e.x)}, Z ${Math.round(e.z)}`);
    const r = await fetch(`https://discord.com/api/v10/channels/${channel}/messages`, { method: "POST", headers: { Authorization: `Bot ${token}`, "content-type": "application/json" }, body: JSON.stringify({ embeds: [{ title: `🏗️ Build activity (${fresh.length})`, description: lines.join("\n") + (fresh.length > MAX_POSTS ? `\n…and ${fresh.length - MAX_POSTS} more` : ""), color: 0xff8b3d }], allowed_mentions: { parse: [] } }) }).catch(() => null);
    if (r && !r.ok) next.lastDiscordError = r.status;
  }
  await store.setJSON("log", next);
};
export const config = { schedule: "* * * * *" };
