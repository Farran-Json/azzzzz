import { process } from "../../cloudflare/src/lib/compat.js";
const api = async (p, H) => { const r = await fetch("https://api.nitrado.net" + p, { headers: H }); if (!r.ok) throw new Error(`Nitrado ${r.status}`); return r.json() };
const headers = () => ({ Authorization: "Bearer " + (process.env.NITRADO_TOKEN || "") });
async function serviceId(H) {
  const sid = process.env.SERVICE_ID || String((await api("/services", H)).data.services.find(x => x.type === "gameserver")?.id || "");
  if (!sid) throw new Error("No game server found");
  return sid;
}
// The three one-minute jobs all read the same log, so share one download for a few seconds.
let admCache = null;
export const clearAdmCache = () => { admCache = null; };
export function getAdm() {
  const k = (process.env.NITRADO_TOKEN || "") + "|" + (process.env.SERVICE_ID || "");
  if (admCache && admCache.k === k && Date.now() - admCache.at < 15000) return admCache.p;
  const p = readAdm();
  admCache = { k, at: Date.now(), p }; p.catch(() => { if (admCache?.p === p) admCache = null; });
  return p;
}
async function readAdm() {
  const H = headers(), sid = await serviceId(H);
  const info = (await api(`/services/${sid}/gameservers`, H)).data.gameserver;
  const dir = (process.env.ADM_DIR || `/games/${info.username}/noftp/dayzxb/config/`).replace(/\/?$/, "/");
  const list = (await api(`/services/${sid}/gameservers/file_server/list?dir=${encodeURIComponent(dir)}`, H)).data.entries;
  const adm = list.filter(f => /\.ADM$/i.test(f.name)).sort((a, b) => b.modified_at - a.modified_at)[0];
  if (!adm) throw new Error("No .ADM log found");
  const dl = (await api(`/services/${sid}/gameservers/file_server/download?file=${encodeURIComponent(adm.path)}`, H)).data.token;
  const recent = list.filter(f => /\.ADM$/i.test(f.name)).sort((a, b) => b.modified_at - a.modified_at).slice(0, 8).map(f => ({ name: f.name, created: f.created_at ? new Date(f.created_at * 1000).toISOString() : null, modified: f.modified_at ? new Date(f.modified_at * 1000).toISOString() : null }));
  return { name: adm.name, recent, text: await (await fetch(dl.url, { headers: H })).text() };
}

// ---- Server control. Only these settings can ever be changed from the website (all live in Nitrado's "config" group, i.e. serverDZ.cfg).
// A change is read back from Nitrado to prove it stuck. Most need a server restart to take effect.
export const CONTROLS = [
  { key: "disableBaseDamage", label: "Base damage off", help: "Fences and watchtowers cannot be damaged or destroyed.", group: "Damage", on: "1", restart: true },
  { key: "disableContainerDamage", label: "Container damage off", help: "Tents, barrels and similar storage cannot be damaged.", group: "Damage", on: "1", restart: true },
  { key: "adminLogBuildActions", label: "Log build actions", help: "Writes built / dismantled / destroyed to the admin log. Needed for the Builds page.", group: "Logging", on: "1", restart: true },
  { key: "adminLogPlacement", label: "Log placements", help: "Writes tents, traps and fireplaces being placed to the admin log.", group: "Logging", on: "1", restart: true },
  { key: "adminLogPlayerList", label: "Log player list (every 5 min)", help: "Needed for base pings and the heatmap.", group: "Logging", on: "1", restart: true }
];
const truthy = v => ["1", "true", "yes"].includes(String(v).toLowerCase());
export async function getServerInfo() {
  const H = headers(), sid = await serviceId(H), g = (await api(`/services/${sid}/gameservers`, H)).data.gameserver || {};
  const cfg = g.settings?.config || {};
  return {
    status: g.status || "unknown", name: g.query?.server_name || cfg.hostname || "", players: g.query?.player_current ?? null, slots: g.slots ?? g.query?.player_max ?? null,
    controls: CONTROLS.map(c => ({ ...c, value: cfg[c.key] === undefined ? null : truthy(cfg[c.key]) }))
  };
}
export async function setServerControl(key, enabled) {
  const def = CONTROLS.find(c => c.key === key); if (!def) throw new Error("That setting cannot be changed from here.");
  const H = headers(), sid = await serviceId(H), value = enabled ? "1" : "0";
  const res = await fetch(`https://api.nitrado.net/services/${sid}/gameservers/settings`, { method: "POST", headers: { ...H, "content-type": "application/x-www-form-urlencoded" }, body: new URLSearchParams({ category: "config", key, value }) });
  if (!res.ok) throw new Error(`Nitrado refused the change (${res.status}).`);
  const now = (await getServerInfo()).controls.find(c => c.key === key);
  if (now?.value !== !!enabled) throw new Error("Nitrado accepted the request but the setting did not change. Check it in the Nitrado dashboard.");
  return now;
}
export async function restartServer(message) {
  const H = headers(), sid = await serviceId(H);
  const res = await fetch(`https://api.nitrado.net/services/${sid}/gameservers/restart`, { method: "POST", headers: { ...H, "content-type": "application/x-www-form-urlencoded" }, body: new URLSearchParams({ message: String(message || "Server restarting").slice(0, 100), restart_message: String(message || "Server restarting").slice(0, 100) }) });
  if (!res.ok) throw new Error(`Nitrado refused the restart (${res.status}).`);
}
