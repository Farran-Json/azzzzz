// Reads Nitrado DayZ ADM PlayerList snapshots and alerts the owning faction's Discord channel.
// PlayerList logging is a 5-minute snapshot, so alerts are near-live, not instant.
import { getStore, process } from "../../cloudflare/src/lib/compat.js";
import { getAdm } from "../lib/nitrado.mjs";
import { addSnapshot } from "../lib/heatmap.mjs";

const clean = value => String(value || "").replace(/\s+/g, " ").trim();
const playerLine = line => {
  const match = line.match(/Player\s+"([^"]*)"\s*\(id=([^\s)]*)(?:\s+pos=<([^>]*)>)?\)/i);
  if (!match || !match[3]) return null;
  const coords = match[3].split(",").map(Number);
  if (coords.length < 3 || !coords.every(Number.isFinite)) return null;
  return { name: clean(match[1]), playerId: match[2], x: coords[0], z: coords[1] };
};
function latestPlayerSnapshot(text, fileName) {
  const lines = String(text || "").split(/\r?\n/);
  let start = -1, expected = 0, markerTime = "";
  for (let i = lines.length - 1; i >= 0; i--) {
    const marker = lines[i].match(/^\s*(\d\d:\d\d:\d\d)\s*\|\s*PlayerList log:\s*(\d+)\s+players?/i);
    if (marker) { start = i; expected = Number(marker[2]); markerTime = marker[1]; break; }
  }
  if (start < 0) return null;
  const players = [];
  for (let i = start + 1; i < lines.length && players.length < expected; i++) {
    const p = playerLine(lines[i]);
    if (p) players.push(p);
    else if (/\|\s*PlayerList log:/i.test(lines[i])) break;
  }
  if (players.length < expected) return null;
  return { id: `${fileName || "ADM"}:${markerTime}:${expected}`, markerTime, players };
}
const memberKey = value => clean(value).toLocaleLowerCase("en-GB");
async function postAlert(token, channelId, base, player, distance, roleId) {
  const body = {
    content: `${roleId ? `<@&${roleId}> ` : ""}🚨 **BASE INTRUSION DETECTED**\n**Base:** ${base.name}\n**Intruder:** ${player.name}\n**Distance from base:** ${Math.round(distance)}m\n**Owning faction:** ${base.factionName}\n**Detection radius:** ${base.radius}m\n**Position:** X ${Math.round(player.x)}, Z ${Math.round(player.z)}`,
    allowed_mentions: roleId ? { parse: [], roles: [roleId] } : { parse: [] }
  };
  const response = await fetch(`https://discord.com/api/v10/channels/${channelId}/messages`, {
    method: "POST", headers: { Authorization: `Bot ${token}`, "content-type": "application/json" }, body: JSON.stringify(body)
  });
  if (!response.ok) throw new Error(`Discord send failed (${response.status})`);
}
export default async () => {
  const token = (process.env.DISCORD_BOT_TOKEN || "").trim();
  const guildId = (process.env.DISCORD_GUILD_ID || "").trim();
  if (!token || !guildId || !process.env.NITRADO_TOKEN) return;
  const stateStore = getStore("base-ping-state"), configStore = getStore("base-ping-config"), factionStore = getStore("factions");
  const prior = await stateStore.get("state", { type: "json" }) || { inside: {}, history: [] };
  try {
    const adm = await getAdm();
    const latestFile = (adm.recent || []).find(x => x.name === adm.name) || (adm.recent || [])[0];
    const modified = latestFile?.modified ? new Date(latestFile.modified).getTime() : 0;
    if (modified && Date.now() - modified > 12 * 60 * 1000) {
      await stateStore.setJSON("state", { ...prior, lastScan: Date.now(), lastError: "The newest ADM log has not updated recently. Waiting for the next PlayerList snapshot." });
      return;
    }
    const snapshot = latestPlayerSnapshot(adm.text, adm.name);
    if (!snapshot) {
      await stateStore.setJSON("state", { ...prior, lastScan: Date.now(), lastError: "No complete PlayerList snapshot found. Enable Log Playerlist on Nitrado and restart the server." });
      return;
    }
    if (prior.lastSnapshot === snapshot.id) {
      await stateStore.setJSON("state", { ...prior, lastScan: Date.now(), lastError: null });
      return;
    }
    try { await addSnapshot(getStore("heatmap"), snapshot.players); } catch (e) { console.error("heatmap update failed", e.message); }
    const bases = (await configStore.list({ prefix: "b/" })).blobs;
    const factions = (await factionStore.list({ prefix: "f/" })).blobs;
    const factionById = new Map();
    for (const item of factions) { const f = await factionStore.get(item.key, { type: "json" }); if (f) factionById.set(f.id, f); }
    const nextInside = { ...(prior.inside || {}) }, history = [...(prior.history || [])];
    for (const item of bases) {
      const base = await configStore.get(item.key, { type: "json" });
      if (!base || base.enabled === false) continue;
      const faction = factionById.get(base.factionId);
      // Bases with no channel of their own alert the faction's private channel (and ping the faction role).
      const useFaction = base.useFactionChannel === true && !!faction?.discord?.channelId;
      const alertChannel = useFaction ? faction.discord.channelId : base.channelId, alertRole = useFaction ? faction.discord.roleId : null;
      const owners = new Set([...(faction?.members || []), faction?.leader || ""].map(memberKey).filter(Boolean));
      const oldInside = nextInside[base.id] || {}, nowInside = {};
      for (const player of snapshot.players) {
        if (!player.name || owners.has(memberKey(player.name))) continue;
        const distance = Math.hypot(player.x - Number(base.x), player.z - Number(base.z));
        if (distance > Number(base.radius)) continue;
        const key = memberKey(player.name), previous = oldInside[key];
        let alerted = !!previous?.alerted;
        if (!alerted) {
          try {
            await postAlert(token, alertChannel, base, player, distance, alertRole);
            alerted = true;
            history.push({ id: `${base.id}:${snapshot.id}:${key}`, baseName: base.name, factionName: base.factionName, player: player.name, distance: Math.round(distance), at: Date.now(), channelName: base.channelName, status: "sent" });
          } catch (error) {
            history.push({ id: `${base.id}:${snapshot.id}:${key}:failed`, baseName: base.name, player: player.name, at: Date.now(), status: "failed", error: error.message });
          }
        }
        nowInside[key] = { name: player.name, alerted, distance: Math.round(distance), lastSeen: Date.now() };
      }
      nextInside[base.id] = nowInside;
    }
    await stateStore.setJSON("state", { lastScan: Date.now(), lastSnapshot: snapshot.id, snapshotTime: snapshot.markerTime, playerCount: snapshot.players.length, inside: nextInside, history: history.slice(-100), lastError: null });
  } catch (error) {
    await stateStore.setJSON("state", { ...prior, lastScan: Date.now(), lastError: error.message });
    throw error;
  }
};
export const config = { schedule: "* * * * *" };
