// ADM parsing helpers shared by the per-server cron job and the dashboard.
import { parse } from '../../../netlify/functions/feed.js';
export { parse };
const clean = v => String(v || 'Unknown').replace(/[\\*_`~|>@]/g, '').replace(/\s+/g, ' ').trim().slice(0, 64) || 'Unknown';
export const safe = clean;
export const key = v => String(v || '').replace(/\s+/g, ' ').trim().toLocaleLowerCase('en-GB');
export function hash(v) { let h = 2166136261; for (const c of String(v)) { h ^= c.charCodeAt(0); h = Math.imul(h, 16777619); } return (h >>> 0).toString(36); }
export const killId = k => hash(JSON.stringify([k.t, k.killerId || k.killer, k.victimId || k.victim, k.weapon, k.dist, k.pos, k.cause]));
export const hitId = h => hash(JSON.stringify([h.t, h.attackerId || h.attacker, h.victimId || h.victim, h.part, h.dmg, h.ammo, h.weapon, h.dist, h.pos]));

// Latest complete PlayerList snapshot (needs "Log Playerlist" enabled on the server).
export function latestPlayerSnapshot(text, fileName) {
  const lines = String(text || '').split(/\r?\n/);
  let start = -1, expected = 0, time = '';
  for (let i = lines.length - 1; i >= 0; i--) {
    const m = lines[i].match(/^\s*(\d\d:\d\d:\d\d)\s*\|\s*PlayerList log:\s*(\d+)\s+players?/i);
    if (m) { start = i; expected = Number(m[2]); time = m[1]; break; }
  }
  if (start < 0) return null;
  const players = [];
  for (let i = start + 1; i < lines.length && players.length < expected; i++) {
    const m = lines[i].match(/Player\s+"([^"]*)"\s*\(id=([^\s)]*)(?:\s+pos=<([^>]*)>)?\)/i);
    const c = m?.[3]?.split(',').map(Number);
    if (c && c.length >= 3 && c.every(Number.isFinite)) players.push({ name: m[1].trim(), id: m[2], x: c[0], z: c[1] });
    else if (/\|\s*PlayerList log:/i.test(lines[i])) break;
  }
  return players.length < expected ? null : { id: `${fileName || 'ADM'}:${time}:${expected}`, time, players };
}
