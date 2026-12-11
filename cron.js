// Per-server telemetry job: killfeed, hitfeed, live online list and base intrusion pings.
// Runs every minute from the Worker scheduled() handler and is bounded per tick.
import { decryptSecret } from './crypto.js';
import { fetchAdm } from './nitrado.js';
import { sendEmbed, editEmbed } from './discord.js';
import { parse, latestPlayerSnapshot, safe, key, killId, hitId } from './telemetry.js';
import { resolveFeedSettings } from './feed-settings.js';

const MAX_LINES = 10, KEEP_KILLS = 1500, KEEP_HITS = 2500, BACKOFF_MS = 5 * 60e3, STALE_LOG_MS = 12 * 60e3;
const scrub = (msg, token) => String(msg || 'error').split(token || '\0').join('***').slice(0, 300);

export async function runTenantJobs(env, { now = Date.now() } = {}) {
  const db = env.db || env.DB;
  if (!db || !env.DISCORD_BOT_TOKEN || !env.CREDENTIAL_KEY) return { skipped: true };
  const limit = Math.max(1, Math.min(Number(env.MAX_SERVERS_PER_TICK) || 4, 25));
  const { results } = await db.prepare(
    `SELECT s.id, s.organisation_id, s.platform, s.provider_service_id, s.adm_dir, s.display_name, o.display_name AS org_name,
            c.encrypted_secret, COALESCE(b.brand_name, o.display_name) AS brand, COALESCE(b.accent_colour, '#e34242') AS accent
       FROM managed_servers s
       JOIN organisations o ON o.id = s.organisation_id AND o.status = 'active'
       JOIN server_credentials c ON c.server_id = s.id
       LEFT JOIN organisation_branding b ON b.organisation_id = s.organisation_id
      WHERE s.status IN ('connected','error') AND (s.status = 'connected' OR s.last_run < ?)
      ORDER BY s.last_run ASC LIMIT ?`).bind(now - BACKOFF_MS, limit).all();
  const out = [];
  for (const row of results || []) out.push(await runServer(env, db, row, now));
  return { ran: out.length, results: out };
}

async function runServer(env, db, row, now) {
  let token = '';
  try {
    token = await decryptSecret(env.CREDENTIAL_KEY, row.encrypted_secret, row.id);
    const adm = await fetchAdm({ token, serviceId: row.provider_service_id, admDir: row.adm_dir, platform: row.platform });
    const prior = JSON.parse((await db.prepare('SELECT state_json FROM tenant_server_state WHERE server_id = ?').bind(row.id).first())?.state_json || '{}');
    const routes = Object.fromEntries(((await db.prepare('SELECT feature, channel_id FROM discord_channel_routes WHERE organisation_id = ? AND enabled = 1').bind(row.organisation_id).all()).results || []).map(r => [r.feature, r.channel_id]));
    const bases = (await db.prepare('SELECT * FROM tenant_bases WHERE server_id = ? AND enabled = 1').bind(row.id).all()).results || [];
    const settings = resolveFeedSettings((await db.prepare('SELECT feature, mode, interval_minutes FROM feed_settings WHERE organisation_id = ?').bind(row.organisation_id).all()).results);
    const state = await processFeeds(env, { row, adm, prior, routes, bases, now, settings });
    await db.batch([
      db.prepare(`INSERT INTO tenant_server_state (server_id, organisation_id, state_json) VALUES (?, ?, ?)
                  ON CONFLICT(server_id) DO UPDATE SET state_json = excluded.state_json, updated_at = unixepoch()`).bind(row.id, row.organisation_id, JSON.stringify(state)),
      db.prepare(`UPDATE managed_servers SET status = 'connected', last_run = ?, last_error = NULL, updated_at = unixepoch() WHERE id = ?`).bind(now, row.id)
    ]);
    return { server: row.id, ok: true };
  } catch (error) {
    const message = scrub(error.message, token);
    await db.prepare(`UPDATE managed_servers SET status = 'error', last_run = ?, last_error = ?, updated_at = unixepoch() WHERE id = ?`).bind(now, message, row.id).run();
    return { server: row.id, ok: false, error: message };
  }
}

const embed = (row, title, description) => ({ title, description: description.slice(0, 3900), color: parseInt(String(row.accent).replace('#', ''), 16) || 0xe34242, footer: { text: `${row.brand} • DayZ` }, timestamp: new Date().toISOString() });

export async function processFeeds(env, { row, adm, prior, routes, bases, now, settings = resolveFeedSettings([]) }) {
  const parsed = parse(adm.text || ''), snapshot = latestPlayerSnapshot(adm.text, adm.name);
  const seeded = !!prior.seeded, errors = {};
  const seenKills = new Set(prior.kills || []), seenHits = new Set(prior.hits || []);
  const kills = parsed.kills.slice(-200), hits = parsed.hits.slice(-300);
  const online = [...parsed.online.values()].map(p => safe(p.name));
  const state = { ...prior, seeded: true, kills: [...seenKills], hits: [...seenHits], routeErrors: errors, lastFlush: { ...(prior.lastFlush || {}) } };

  const report = async (feature, title, lines, extra, ids, seen, maxLines = MAX_LINES) => {
    const channel = routes[feature];
    if (!channel || !lines.length) return true;
    const body = lines.slice(0, maxLines).join('\n') + (lines.length > maxLines ? `\n…and ${lines.length - maxLines} more` : '') + (extra || '');
    const res = await sendEmbed(env, channel, embed(row, title, body));
    if (res.ok) ids.forEach(id => seen.add(id)); else errors[feature] = { status: res.status, at: now };
    return res.ok;
  };
  // First run only records what is already in the log, so a new tenant does not get a flood of old events.
  const newKills = kills.filter(k => k.pvp && !seenKills.has(killId(k))), newHits = hits.filter(h => !seenHits.has(hitId(h)));
  const coords = p => Array.isArray(p) && p.length >= 2 ? `X ${Math.round(p[0])}, Z ${Math.round(p[1])}` : null;
  const killLine = k => `☠️ **${safe(k.killer || 'Unknown cause')}** killed **${safe(k.victim)}**${k.weapon ? ` with **${safe(k.weapon)}**` : ''}${k.dist != null ? ` • ${k.dist}m` : ''}${coords(k.pos) ? ` • ${coords(k.pos)}` : ''}`;
  const hitLine = h => `🎯 **${safe(h.attacker)}** hit **${safe(h.victim)}**${h.part ? ` • ${safe(h.part)}` : ''}${h.dmg != null ? ` • ${h.dmg} damage` : ''}${h.weapon ? ` • ${safe(h.weapon)}` : ''}${h.ammo ? ` • ${safe(h.ammo)}` : ''}${h.dist != null ? ` • ${h.dist}m` : ''}${coords(h.pos) ? ` • ${coords(h.pos)}` : ''}`;
  const topOf = (list, who) => { const c = {}; for (const e of list) c[safe(who(e))] = (c[safe(who(e))] || 0) + 1; return Object.entries(c).sort((a, b) => b[1] - a[1])[0]; };
  // Grouped mode holds events back (they stay "unseen") and posts one summary per interval.
  // lastFlush only moves forward when the summary is delivered (or the window passed with nothing to say), so Discord failures retry.
  const grouped = async (feature, label, icon, list, lineOf, who, ids, seen) => {
    const every = settings[feature].intervalMinutes * 60e3;
    if (state.lastFlush[feature] == null) state.lastFlush[feature] = now;
    if (now - state.lastFlush[feature] < every) return;
    const top = list.length > 1 ? topOf(list, who) : null;
    const extra = top ? `\n\n**Most active:** ${top[0]} (${top[1]})` : '';
    const ok = await report(feature, `${icon} ${label} — last ${settings[feature].intervalMinutes} min (${list.length})`, list.map(lineOf), extra, ids, seen, 25);
    if (ok) state.lastFlush[feature] = now;
  };
  if (seeded) {
    if (settings.killfeed.mode === 'grouped') await grouped('killfeed', 'Killfeed', '☠️', newKills, killLine, k => k.killer, newKills.map(killId), seenKills);
    else await report('killfeed', '☠️ Killfeed', newKills.map(killLine), '', newKills.map(killId), seenKills);
    if (settings.hitfeed.mode === 'grouped') await grouped('hitfeed', 'Hitfeed', '🎯', newHits, hitLine, h => h.attacker, newHits.map(hitId), seenHits);
    else await report('hitfeed', '🎯 Hitfeed', newHits.map(hitLine), '', newHits.map(hitId), seenHits);
  }
  if (!routes.killfeed) kills.forEach(k => seenKills.add(killId(k)));
  if (!routes.hitfeed) hits.forEach(h => seenHits.add(hitId(h)));
  if (!seeded) { kills.forEach(k => seenKills.add(killId(k))); hits.forEach(h => seenHits.add(hitId(h))); state.lastFlush.killfeed = state.lastFlush.hitfeed = now; }
  state.kills = [...seenKills].slice(-KEEP_KILLS); state.hits = [...seenHits].slice(-KEEP_HITS);

  // Online list: one live message, edited in place only when the list changes.
  if (routes.online) {
    const names = [...online].sort((a, b) => a.localeCompare(b));
    const max = adm.max != null ? `/${adm.max}` : '';
    const text = names.length ? names.slice(0, 80).map(n => `🟢 ${n}`).join('\n') + (names.length > 80 ? `\n…and ${names.length - 80} more` : '') : '_Nobody is online right now._';
    const sig = `${routes.online}|${names.join(',')}|${max}`;
    const msg = prior.onlineMsg;
    const due = !msg || now - (msg.at || 0) >= settings.online.intervalMinutes * 60e3;
    if ((!msg || msg.channelId !== routes.online || msg.sig !== sig) && due) {
      const body = embed(row, `🟢 Players online (${names.length}${max})`, text);
      let res = msg && msg.channelId === routes.online ? await editEmbed(env, msg.channelId, msg.messageId, body) : null;
      if (!res || res.status === 404) res = await sendEmbed(env, routes.online, body);
      if (res.ok) state.onlineMsg = { channelId: routes.online, messageId: res.data?.id || msg?.messageId, sig, at: now }; else errors.online = { status: res.status, at: now };
    }
  } else delete state.onlineMsg;

  // Base intrusion pings: only evaluated when a new PlayerList snapshot has arrived.
  const fresh = !adm.modified || now - adm.modified < STALE_LOG_MS;
  state.baseStatus = !snapshot ? 'No complete PlayerList snapshot yet. Enable "Log Playerlist" on Nitrado and restart.' : !fresh ? 'The newest ADM log has not updated recently.' : null;
  if (snapshot && fresh && prior.lastSnapshot !== snapshot.id) {
    const inside = { ...(prior.inside || {}) }, history = [...(prior.history || [])];
    for (const base of bases) {
      const owners = new Set(JSON.parse(base.owners_json || '[]').map(key)), channel = base.channel_id || routes.base_alerts, was = inside[base.id] || {}, nowIn = {};
      for (const p of snapshot.players) {
        const k = key(p.name), dist = Math.hypot(p.x - base.x, p.z - base.z);
        if (!k || owners.has(k) || dist > base.radius) continue;
        let alerted = !!was[k]?.alerted;
        if (!alerted && channel && seeded) {
          const res = await sendEmbed(env, channel, embed(row, '🚨 Base intrusion detected', `**Base:** ${safe(base.name)}\n**Intruder:** ${safe(p.name)}\n**Distance:** ${Math.round(dist)}m (radius ${Math.round(base.radius)}m)\n**Position:** X ${Math.round(p.x)}, Z ${Math.round(p.z)}`));
          alerted = res.ok;
          history.push({ base: safe(base.name), player: safe(p.name), distance: Math.round(dist), at: now, status: res.ok ? 'sent' : `failed (${res.status})` });
          if (!res.ok) errors.base_alerts = { status: res.status, at: now };
        } else if (!seeded) alerted = true; // do not alert for players already inside on the very first run
        nowIn[k] = { alerted };
      }
      inside[base.id] = nowIn;
    }
    Object.assign(state, { lastSnapshot: snapshot.id, snapshotTime: snapshot.time, inside, history: history.slice(-50) });
  }
  // Public/dashboard view: written here so page views never call Nitrado.
  const tops = {}, profiles = {};
  const profile = name => profiles[name] || (profiles[name] = { name: safe(name), kills: 0, deaths: 0, hitsDealt: 0, hitsTaken: 0, weapons: {} });
  for (const k of parsed.kills) {
    if (k.pvp) {
      tops[k.killer] = (tops[k.killer] || 0) + 1;
      profile(k.killer).kills++;
      profile(k.victim).deaths++;
      if (k.weapon) profile(k.killer).weapons[safe(k.weapon)] = (profile(k.killer).weapons[safe(k.weapon)] || 0) + 1;
    } else if (k.victim) profile(k.victim).deaths++;
  }
  for (const h of parsed.hits) {
    if (h.attacker) profile(h.attacker).hitsDealt++;
    if (h.victim) profile(h.victim).hitsTaken++;
  }
  const playerStats = Object.values(profiles).map(p => ({ ...p, kd: p.deaths ? +(p.kills / p.deaths).toFixed(2) : p.kills, favouriteWeapon: Object.entries(p.weapons).sort((a,b) => b[1]-a[1])[0]?.[0] || null }))
    .sort((a,b) => b.kills-a.kills || b.hitsDealt-a.hitsDealt).slice(0,50);
  state.public = {
    server: { name: adm.serverName || row.display_name, status: adm.status, players: adm.players, max: adm.max },
    online: online.sort(),
    kills: kills.slice(-30).reverse().map(k => ({ t:k.t, killer:safe(k.killer), victim:safe(k.victim), weapon:k.weapon?safe(k.weapon):null, dist:k.dist, pvp:k.pvp, cause:k.cause||null, pos:k.pos||null, killerPos:k.killerPos||null })),
    hits: hits.slice(-40).reverse().map(h => ({ t:h.t, attacker:safe(h.attacker), victim:safe(h.victim), part:h.part, dmg:h.dmg, ammo:h.ammo?safe(h.ammo):null, weapon:h.weapon?safe(h.weapon):null, dist:h.dist, pos:h.pos||null, attackerPos:h.attackerPos||null })),
    top: Object.entries(tops).sort((a, b) => b[1] - a[1]).slice(0, 10).map(([name, count]) => [safe(name), count]),
    playerStats,
    combat: { kills: parsed.kills.filter(k=>k.pvp).length, deaths: parsed.kills.length, hits: parsed.hits.length, trackedPlayers: playerStats.length },
    updated: now
  };
  return state;
}
