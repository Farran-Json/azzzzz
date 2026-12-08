// Near-live Discord alerts for player joins, kills and hits. Runs once per minute.
import { getStore, process } from "../../cloudflare/src/lib/compat.js";
import feedHandler from "./feed.js";

const fingerprint = x => JSON.stringify([x.t,x.killer,x.victim,x.weapon,x.dist,x.pos,x.attacker,x.part,x.dmg]);
const clean = x => String(x || "Unknown").replace(/[\\*_`~|>]/g, "").slice(0,100);
export default async () => {
  const WEBHOOKS = { online: process.env.DISCORD_WEBHOOK_ONLINE, kills: process.env.DISCORD_WEBHOOK_KILLFEED, hits: process.env.DISCORD_WEBHOOK_HITFEED };
  const base = (process.env.SITE_URL || process.env.URL || process.env.DEPLOY_PRIME_URL || "").replace(/\/$/, "");
  const post = async (url, title, description, base, color=0x8b5cf6) => {
    if (!url || !description) return;
    const response = await fetch(url, { method:"POST", headers:{"content-type":"application/json"}, body:JSON.stringify({ username:title, avatar_url:`${base}/logo.png`, embeds:[{ title, url:base, description, color, thumbnail:{url:`${base}/logo.png`}, footer:{text:"AuthenticZ • Xbox DayZ Server"}, timestamp:new Date().toISOString() }], allowed_mentions:{parse:[]} }) });
    if (!response.ok) throw new Error(`${title} webhook returned ${response.status}`);
  };
  if (!base) return;
  // In-process call: /api/feed is session-gated on the Worker, so a self-fetch would always 401.
  const response = await feedHandler();
  if (!response.ok) throw new Error(`Feed request failed ${response.status}`);
  const feed = await response.json();
  if (feed.error) throw new Error(feed.error);

  const store = getStore("discord-live-reports");
  const saved = await store.get("state", {type:"json"});
  const players = (feed.online || []).map(p => clean(p.name)).filter(n => n && n !== "Unknown");
  const playerKeys = players.map(n => n.toLowerCase());
  const previousPlayers = new Set(saved?.players || []);
  const joined = saved ? players.filter((n,i) => !previousPlayers.has(playerKeys[i])) : [];

  const knownKills = new Set(saved?.kills || []);
  const knownHits = new Set(saved?.hits || []);
  const newKills = saved ? (feed.kills || []).filter(k => k.pvp && !knownKills.has(fingerprint(k))) : [];
  const newHits = saved ? (feed.hits || []).filter(h => !knownHits.has(fingerprint(h))) : [];

  if (joined.length) {
    const lines = joined.slice(0,20).map(n => `🟢 **${n}** has joined the server.`).join("\n");
    await post(WEBHOOKS.online, "🟢 AuthenticZ Online List", `${lines}${joined.length>20?`\n…and ${joined.length-20} more players` : ""}\n\n**Players online:** ${players.length}${feed.server?.max?` / ${feed.server.max}`:""}`, base);
  }
  if (newKills.length) {
    const lines = newKills.slice(0,10).map(k => `☠️ **${clean(k.killer)}** killed **${clean(k.victim)}**${k.weapon?` with **${clean(k.weapon)}**`:""}${k.dist!=null?` • ${k.dist}m`:""}`).join("\n");
    await post(WEBHOOKS.kills, "☠️ AuthenticZ Killfeed", `${lines}${newKills.length>10?`\n…and ${newKills.length-10} more kills`:""}`, base);
  }
  if (newHits.length) {
    const lines = newHits.slice(0,10).map(h => `🎯 **${clean(h.attacker)}** hit **${clean(h.victim)}**${h.part?` • ${clean(h.part)}`:""}${h.dmg!=null?` • ${h.dmg} damage`:""}${h.weapon?` • ${clean(h.weapon)}`:""}`).join("\n");
    await post(WEBHOOKS.hits, "🎯 AuthenticZ Hitfeed", `${lines}${newHits.length>10?`\n…and ${newHits.length-10} more hits`:""}`, base);
  }

  const allKills = [...knownKills, ...(feed.kills||[]).map(fingerprint)].slice(-2000);
  const allHits = [...knownHits, ...(feed.hits||[]).map(fingerprint)].slice(-3000);
  await store.setJSON("state", {players:playerKeys, kills:allKills, hits:allHits, checkedAt:Date.now()});
};

export const config = { schedule: "* * * * *" };
