// Cloudflare Worker handler: reads the Nitrado ADM log and returns the feed as JSON.
// Token is supplied as a Worker secret (NITRADO_TOKEN), never stored in source.
import { process } from '../../cloudflare/src/lib/compat.js';
const API = 'https://api.nitrado.net';
const api = async (p, H) => {
  const r = await fetch(API + p, { headers: H });
  if (!r.ok) throw new Error(`Nitrado ${r.status} on ${p}`);
  return r.json();
};

const PL = /Player "([^"]*)"\s*\(id=([^\s)]*)(?: pos=<([^>]*)>)?\)/;
const clean = s => (s || '').replace(/\s+/g, ' ').trim();
const pp = s => { const a = (s || '').split(',').map(Number); return a.length >= 2 && isFinite(a[0]) && isFinite(a[1]) ? [Math.round(a[0]), Math.round(a[1])] : null; };

function parse(text) {
  const online = new Map(), kills = [], hits = [], events = [];
  let inPlayerList = false;
  let snapshotSeen = false;

  for (const line of text.split(/\r?\n/)) {
    const t = (line.match(/^\s*(\d\d:\d\d:\d\d)\s*\|/) || [])[1];
    if (!t) continue;

    const body = line.slice(line.indexOf('|') + 1).trim();

    if (/^#+\s*PlayerList log:\s*\d+\s*players?\s*$/i.test(body)) {
      online.clear();
      inPlayerList = true;
      snapshotSeen = true;
      continue;
    }

    if (inPlayerList && /^#+\s*$/.test(body)) {
      inPlayerList = false;
      continue;
    }

    const p = body.match(PL);

    if (inPlayerList && p) {
      online.set(p[2], { name: p[1], since: t });
      continue;
    }

    if (/ is connected/.test(body) && p) {
      online.set(p[2], { name: p[1], since: t });
    } else if (/has been disconnected/.test(body) && p) {
      online.delete(p[2]);
    } else if (/\) killed by /.test(body)) {
      const parts = body.split(/\) killed by /);
      const v = body.match(PL), k = parts[1] && parts[1].match(PL);
      const wep = body.match(/\swith\s(.+?)(?:\s+from\s+([\d.]+)\s+meters?)?\s*$/i) || [];
      const pos = pp(v && v[3]), killerPos = pp(k && k[3]);
      kills.push({ t, pos, victimPos: pos, killerPos, victim: v ? v[1] : '?', victimId: v ? v[2] : null,
        killer: k ? k[1] : clean(parts[1]).replace(/\(.*$/, ''), killerId: k ? k[2] : null,
        weapon: wep[1] ? clean(wep[1]) : null, dist: wep[2] ? +wep[2] : null,
        pvp: !!k, cause: k ? 'player' : 'unknown' });
    } else if (/\) (died|was killed|committed suicide)/.test(body) || /\bdied\./.test(body) || /committed suicide/.test(body)) {
      if (p) {
        const pos = pp(p[3]);
        kills.push({ t, pos, victimPos: pos, killerPos: null, victim: p[1], victimId: p[2], killer: null,
          killerId: null, weapon: null, dist: null, pvp: false,
          cause: /suicide/i.test(body) ? 'suicide' : clean((body.match(/killed by ([^\n]*)/i) || [, 'died'])[1]) });
      }
    } else if (/\bhit by Player /.test(body)) {
      const v = body.match(PL), a = body.slice(body.indexOf('hit by Player')).match(PL);
      const m = body.match(/into\s+([^\s(]+)(?:\(\d+\))?\s+for\s+([\d.]+)\s+damage(?:\s+\(([^)]*)\))?(?:\s+with\s+(.+?))?(?:\s+from\s+([\d.]+)\s+meters?)?\s*$/i) || [];
      if (v && a) hits.push({ t, pos: pp(v[3]), victimPos: pp(v[3]), attackerPos: pp(a[3]),
        victim: v[1], victimId: v[2], attacker: a[1], attackerId: a[2],
        part: m[1] || null, dmg: m[2] ? +m[2] : null, ammo: m[3] || null,
        weapon: m[4] ? clean(m[4]) : null, dist: m[5] ? +m[5] : null });
    }
  }

  return { online, kills, hits, events, snapshotSeen };
}

let cache = null, cacheAt = 0;

async function build(H, serviceId) {
  if (!serviceId) {
    const gs = (await api('/services', H)).data.services.find(x => x.type === 'gameserver');
    if (!gs) throw new Error('No game server found on this token');
    serviceId = String(gs.id);
  }
  const info = (await api(`/services/${serviceId}/gameservers`, H)).data.gameserver;
  const q = info.query || {};
  const dir = (process.env.ADM_DIR || `/games/${info.username}/noftp/dayzxb/config/`).replace(/\/?$/, '/');
  const list = (await api(`/services/${serviceId}/gameservers/file_server/list?dir=${encodeURIComponent(dir)}`, H)).data.entries;
  const adms = list.filter(f => /\.ADM$/i.test(f.name)).sort((a, b) => b.modified_at - a.modified_at);
  if (!adms.length) throw new Error('No .ADM log found in ' + dir + ' (set ADM_DIR as a Cloudflare Worker secret)');
  const dl = (await api(`/services/${serviceId}/gameservers/file_server/download?file=${encodeURIComponent(adms[0].path)}`, H)).data.token;
  const r = parse(await (await fetch(dl.url, { headers: H })).text());
  // Real restart cycle, read from the server: every restart creates a new .ADM file named with its start time (UTC).
  const starts = adms.map(f => f.name.match(/(\d{4})-(\d{2})-(\d{2})_(\d{2})-(\d{2})-(\d{2})\.ADM$/i)).filter(Boolean)
    .map(m => Date.UTC(+m[1], m[2] - 1, +m[3], +m[4], +m[5], +m[6])).sort((a, b) => b - a).slice(0, 8);
  const gaps = starts.slice(0, -1).map((t, i) => t - starts[i + 1]).filter(g => g >= 72e5 && g <= 288e5).sort((a, b) => a - b);
  const restart = starts.length ? { last: starts[0], every: gaps.length ? gaps[Math.floor(gaps.length / 2)] : 108e5, known: gaps.length > 0 } : null;
  const lb = {}, profiles = {};
  const profile = name => profiles[name] || (profiles[name] = { name: clean(name), kills: 0, deaths: 0, hitsDealt: 0, hitsTaken: 0, weapons: {} });
  for (const k of r.kills) {
    if (k.pvp) {
      lb[k.killer] = (lb[k.killer] || 0) + 1;
      profile(k.killer).kills++;
      profile(k.victim).deaths++;
      if (k.weapon) profile(k.killer).weapons[clean(k.weapon)] = (profile(k.killer).weapons[clean(k.weapon)] || 0) + 1;
    } else if (k.victim) profile(k.victim).deaths++;
  }
  for (const h of r.hits) {
    if (h.attacker) profile(h.attacker).hitsDealt++;
    if (h.victim) profile(h.victim).hitsTaken++;
  }
  const playerStats = Object.values(profiles).map(p => ({ ...p, kd: p.deaths ? +(p.kills / p.deaths).toFixed(2) : p.kills, favouriteWeapon: Object.entries(p.weapons).sort((a,b) => b[1]-a[1])[0]?.[0] || null }))
    .sort((a,b) => b.kills-a.kills || b.hitsDealt-a.hitsDealt).slice(0,50);
  return { server: { name: q.server_name || 'Server', status: info.status, players: q.player_current ?? null, since: info.last_status_change ?? null, max: q.player_max ?? info.slots ?? null },
    online: [...r.online.values()], kills: r.kills.slice(-200).reverse(), hits: r.hits.slice(-300).reverse(), topKillers: Object.entries(lb).sort((a, b) => b[1] - a[1]).slice(0, 10),
    playerStats, combat: { kills: r.kills.filter(k => k.pvp).length, deaths: r.kills.length, hits: r.hits.length, trackedPlayers: playerStats.length },
    heat: { kills: r.kills.filter(k => k.pos).slice(-600).map(k => k.pos), hits: r.hits.filter(h => h.pos).slice(-600).map(h => h.pos) },
    restart, updated: new Date().toISOString(), error: null };
}

export { parse };
export default async function handler() {
  const headers = { 'Content-Type': 'application/json', 'Cache-Control': 'no-store', 'Access-Control-Allow-Origin': '*' };
  try {
    const token = process.env.NITRADO_TOKEN || '';
    if (!token) throw new Error('NITRADO_TOKEN is not configured in Cloudflare Worker secrets');
    const H = { Authorization: 'Bearer ' + token };
    if (!cache || Date.now() - cacheAt > 20000) { cache = await build(H, process.env.SERVICE_ID || ''); cacheAt = Date.now(); }
    return new Response(JSON.stringify(cache), { headers });
  } catch (e) {
    return new Response(JSON.stringify({ server: null, online: [], kills: [], hits: [], events: [], topKillers: [], updated: null, error: e.message }), { headers });
  }
}
