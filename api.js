// /api/platform/* (signed-in dashboard API) and /api/public/:slug (public server page).
// Tenant scope always comes from a membership row for the signed-in Discord user, never from the request body.
import { handleAuth, readSession } from './auth.js';
import { encryptSecret, KEY_VERSION } from './crypto.js';
import { botInviteUrl, isSnowflake, listTextChannels, sendEmbed, userManagesGuild, verifyChannel } from './discord.js';
import { fetchAdm } from './nitrado.js';
import { validateFeedSetting, resolveFeedSettings } from './feed-settings.js';

const FEATURES = ['online', 'killfeed', 'hitfeed', 'base_alerts'];
const RANK = { viewer: 1, moderator: 2, admin: 3, owner: 4 };
const json = (body, status = 200) => Response.json(body, { status, headers: { 'cache-control': 'no-store', 'x-content-type-options': 'nosniff' } });
const fail = (status, error) => json({ error }, status);
const dbOf = env => env.db || env.DB;
const uid = () => crypto.randomUUID();
const bad = (condition, message) => { if (condition) { const e = new Error(message); e.status = 400; throw e; } };
const slugify = n => n.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 30) || 'server';

async function audit(db, orgId, actor, action, resource, resourceId, meta) {
  await db.prepare('INSERT INTO platform_audit_log (organisation_id, actor_user_id, action, resource_type, resource_id, metadata_json) VALUES (?, ?, ?, ?, ?, ?)')
    .bind(orgId, actor, action, resource || null, resourceId || null, JSON.stringify(meta || {})).run();
}
const publicServer = s => ({ id: s.id, name: s.display_name, platform: s.platform, status: s.status, lastRun: s.last_run || null, lastError: s.last_error, publicPage: !!s.public_page, serviceId: s.provider_service_id, admDir: s.adm_dir || '' });

export async function handlePlatform(request, env) {
  const url = new URL(request.url), path = url.pathname, method = request.method;
  const auth = await handleAuth(request, env, path);
  if (auth) return auth;
  const db = dbOf(env);
  if (!db) return fail(503, 'D1 binding `db` is missing.');

  // Public, read-only server page data. Served from the cron snapshot, so page views never touch Nitrado.
  const pub = path.match(/^\/api\/public\/([a-z0-9-]{1,40})$/);
  if (pub && method === 'GET') {
    const row = await db.prepare(`SELECT o.display_name, COALESCE(b.brand_name, o.display_name) AS brand, COALESCE(b.accent_colour, '#e34242') AS accent, t.state_json
        FROM organisations o JOIN managed_servers s ON s.organisation_id = o.id AND s.public_page = 1
        LEFT JOIN organisation_branding b ON b.organisation_id = o.id LEFT JOIN tenant_server_state t ON t.server_id = s.id
       WHERE o.slug = ? AND o.status = 'active' ORDER BY s.created_at LIMIT 1`).bind(pub[1]).first();
    if (!row) return fail(404, 'No public server page here.');
    const p = JSON.parse(row.state_json || '{}').public;
    return json({ brand: row.brand, accent: row.accent, server: p?.server || { name: row.brand }, online: p?.online || [], kills: p?.kills || [], top: p?.top || [], updated: p?.updated || null });
  }
  if (!path.startsWith('/api/platform/')) return null;

  const session = await readSession(request, env.SESSION_SECRET);
  if (!session) return fail(401, 'Sign in with Discord to manage your server.');
  if (!['GET', 'HEAD'].includes(method) && request.headers.get('origin') !== url.origin) return fail(403, 'Cross-site requests are not allowed.');

  try {
    if (path === '/api/platform/me' && method === 'GET') {
      const orgs = (await db.prepare(`SELECT o.id, o.slug, o.display_name AS name, m.role FROM organisation_members m JOIN organisations o ON o.id = m.organisation_id
        WHERE m.user_id = ? AND o.status = 'active' ORDER BY o.created_at`).bind(session.id).all()).results || [];
      return json({ user: session, orgs, ready: { login: !!env.DISCORD_CLIENT_ID, bot: !!env.DISCORD_BOT_TOKEN, encryption: String(env.CREDENTIAL_KEY || '').length >= 32 }, botInviteUrl: botInviteUrl(env) });
    }
    if (path === '/api/platform/orgs' && method === 'POST') {
      const body = await readBody(request), name = String(body.name || '').trim();
      bad(name.length < 3 || name.length > 40, 'Give your server a name between 3 and 40 characters.');
      const platform = ['xbox', 'playstation', 'pc'].includes(body.platform) ? body.platform : 'xbox';
      const owned = await db.prepare(`SELECT COUNT(*) AS n FROM organisation_members WHERE user_id = ? AND role = 'owner'`).bind(session.id).first();
      bad((owned?.n || 0) >= 3, 'You can own up to 3 workspaces.');
      const orgId = uid(), serverId = uid(), slug = `${slugify(name)}-${uid().slice(0, 4)}`;
      await db.batch([
        db.prepare('INSERT INTO organisations (id, slug, display_name) VALUES (?, ?, ?)').bind(orgId, slug, name),
        db.prepare(`INSERT INTO organisation_members (organisation_id, user_id, role) VALUES (?, ?, 'owner')`).bind(orgId, session.id),
        db.prepare('INSERT INTO managed_servers (id, organisation_id, display_name, platform) VALUES (?, ?, ?, ?)').bind(serverId, orgId, name, platform),
        db.prepare(`INSERT INTO organisation_branding (organisation_id, brand_name, accent_colour) VALUES (?, ?, '#e34242')`).bind(orgId, name)
      ]);
      await audit(db, orgId, session.id, 'org.create', 'organisation', orgId, { platform });
      return json({ id: orgId, slug }, 201);
    }
    const m = path.match(/^\/api\/platform\/orgs\/([0-9a-f-]{36})(?:\/([a-z-]+))?(?:\/([0-9a-f-]{36}|[a-z0-9_]+))?$/);
    if (!m) return fail(404, 'Not found.');
    const [, orgId, section = '', sub = ''] = m;
    // Membership is looked up for the signed-in user. A non-member gets the same 404 as a missing workspace.
    const member = await db.prepare(`SELECT m.role, o.slug, o.display_name FROM organisation_members m JOIN organisations o ON o.id = m.organisation_id
      WHERE m.organisation_id = ? AND m.user_id = ? AND o.status = 'active'`).bind(orgId, session.id).first();
    if (!member) return fail(404, 'Workspace not found.');
    const need = role => { if (RANK[member.role] < RANK[role]) { const e = new Error('Your role does not allow that.'); e.status = 403; throw e; } };
    const server = await db.prepare('SELECT * FROM managed_servers WHERE organisation_id = ? ORDER BY created_at LIMIT 1').bind(orgId).first();
    const write = !['GET', 'HEAD'].includes(method);
    if (write && section !== 'test') need(section === 'bases' ? 'moderator' : 'admin');

    if (!section && method === 'GET') return json(await overview(db, orgId, member, server));
    if (!section && method === 'DELETE') {
      need('owner'); bad((await readBody(request)).confirm !== member.slug, 'Type the workspace slug to confirm deletion.');
      await audit(db, orgId, session.id, 'org.delete', 'organisation', orgId);
      await db.prepare('DELETE FROM organisations WHERE id = ?').bind(orgId).run();
      return json({ ok: true });
    }
    if (section === 'settings' && method === 'PUT') {
      const b = await readBody(request), brand = String(b.brandName ?? member.display_name).trim();
      bad(brand.length < 2 || brand.length > 40, 'Brand name must be 2–40 characters.');
      bad(b.accent && !/^#[0-9a-fA-F]{6}$/.test(b.accent), 'Accent colour must look like #e34242.');
      const platform = ['xbox', 'playstation', 'pc'].includes(b.platform) ? b.platform : server.platform;
      const admDir = b.admDir == null ? server.adm_dir : String(b.admDir).trim().slice(0, 200) || null;
      bad(admDir && !/^\/[\w\-./]+$/.test(admDir), 'ADM folder must be an absolute path such as /games/ni123/noftp/dayzxb/config/.');
      await db.batch([
        db.prepare(`UPDATE organisation_branding SET brand_name = ?, accent_colour = ?, updated_at = unixepoch() WHERE organisation_id = ?`).bind(brand, b.accent || '#e34242', orgId),
        db.prepare(`UPDATE managed_servers SET public_page = ?, platform = ?, adm_dir = ?, display_name = ?, updated_at = unixepoch() WHERE id = ?`).bind(b.publicPage === false ? 0 : 1, platform, admDir, brand, server.id)
      ]);
      await audit(db, orgId, session.id, 'settings.update', 'server', server.id);
      return json({ ok: true });
    }
    if (section === 'nitrado' && method === 'PUT') {
      const b = await readBody(request), token = String(b.token || '').trim();
      bad(token.length < 20 || token.length > 400, 'Paste your Nitrado API token (Nitrado → Account → Developer / API tokens).');
      bad(b.serviceId && !/^\d{3,12}$/.test(String(b.serviceId)), 'Service ID should be digits only.');
      bad(String(env.CREDENTIAL_KEY || '').length < 32, 'This platform is missing its encryption key, so credentials cannot be stored yet.');
      let adm;
      try { adm = await fetchAdm({ token, serviceId: b.serviceId || server.provider_service_id, admDir: server.adm_dir, platform: server.platform }); }
      catch (e) { return fail(400, `Nitrado check failed: ${String(e.message).split(token).join('***')}`); }
      const secret = await encryptSecret(env.CREDENTIAL_KEY, token, server.id);
      await db.batch([
        db.prepare(`INSERT INTO server_credentials (server_id, organisation_id, provider, encrypted_secret, key_version) VALUES (?, ?, 'nitrado', ?, ?)
                    ON CONFLICT(server_id) DO UPDATE SET encrypted_secret = excluded.encrypted_secret, key_version = excluded.key_version, rotated_at = unixepoch()`).bind(server.id, orgId, secret, KEY_VERSION),
        db.prepare(`UPDATE managed_servers SET provider_service_id = ?, status = 'connected', last_error = NULL, last_run = 0, updated_at = unixepoch() WHERE id = ?`).bind(adm.serviceId, server.id)
      ]);
      await audit(db, orgId, session.id, 'nitrado.connect', 'server', server.id, { serviceId: adm.serviceId });
      return json({ ok: true, serviceId: adm.serviceId, serverName: adm.serverName, admFiles: adm.admFiles, warning: adm.admFiles ? null : 'Connected, but no .ADM log exists yet. Start the server once, then enable "Log Playerlist" if you want base pings.' });
    }
    if (section === 'nitrado' && method === 'DELETE') {
      await db.batch([db.prepare('DELETE FROM server_credentials WHERE server_id = ?').bind(server.id), db.prepare(`UPDATE managed_servers SET status = 'pending', updated_at = unixepoch() WHERE id = ?`).bind(server.id)]);
      await audit(db, orgId, session.id, 'nitrado.disconnect', 'server', server.id);
      return json({ ok: true });
    }
    if (section === 'discord' && method === 'PUT') {
      const guildId = String((await readBody(request)).guildId || '').trim();
      bad(!isSnowflake(guildId), 'Enter your Discord server id (Discord → Settings → Advanced → Developer Mode, then right-click your server → Copy Server ID).');
      bad(!env.DISCORD_BOT_TOKEN, 'The platform bot is not configured.');
      const taken = await db.prepare('SELECT organisation_id FROM discord_guild_connections WHERE guild_id = ?').bind(guildId).first();
      if (taken && taken.organisation_id !== orgId) return fail(409, 'That Discord server is already linked to another workspace.');
      const check = await userManagesGuild(env, guildId, session.id);
      if (!check.ok) return fail(400, { 'bot-not-in-guild': 'The bot is not in that Discord server yet. Invite it first, then try again.', 'not-a-member': 'You are not a member of that Discord server.', 'no-permission': 'You need Manage Server or Administrator in that Discord server.' }[check.reason]);
      await db.batch([
        db.prepare('DELETE FROM discord_channel_routes WHERE organisation_id = ? AND guild_id != ?').bind(orgId, guildId),
        db.prepare('DELETE FROM discord_guild_connections WHERE organisation_id = ? AND guild_id != ?').bind(orgId, guildId),
        db.prepare(`INSERT OR IGNORE INTO discord_guild_connections (organisation_id, guild_id, connected_by_user_id) VALUES (?, ?, ?)`).bind(orgId, guildId, session.id)
      ]);
      await audit(db, orgId, session.id, 'discord.connect', 'guild', guildId);
      return json({ ok: true, guildName: check.guild.name });
    }
    const guild = await db.prepare('SELECT guild_id FROM discord_guild_connections WHERE organisation_id = ?').bind(orgId).first();
    if (section === 'channels' && method === 'GET') {
      if (!guild) return json({ channels: [] });
      return json({ channels: await listTextChannels(env, guild.guild_id) });
    }
    if (section === 'routes' && method === 'PUT') {
      const b = await readBody(request);
      bad(!FEATURES.includes(b.feature), 'Unknown feed.');
      bad(!guild, 'Connect your Discord server first.');
      if (!b.channelId) { await db.prepare('DELETE FROM discord_channel_routes WHERE organisation_id = ? AND feature = ?').bind(orgId, b.feature).run(); }
      else {
        const v = await verifyChannel(env, String(b.channelId), guild.guild_id); bad(!v.ok, v.error);
        await db.prepare(`INSERT INTO discord_channel_routes (id, organisation_id, guild_id, feature, channel_id, enabled) VALUES (?, ?, ?, ?, ?, ?)
          ON CONFLICT(organisation_id, guild_id, feature) DO UPDATE SET channel_id = excluded.channel_id, enabled = excluded.enabled, updated_at = unixepoch()`)
          .bind(uid(), orgId, guild.guild_id, b.feature, String(b.channelId), b.enabled === false ? 0 : 1).run();
      }
      await audit(db, orgId, session.id, 'route.update', 'route', b.feature, { channelId: b.channelId || null });
      return json({ ok: true });
    }
    if (section === 'feeds' && method === 'PUT') {
      const b = await readBody(request), v = validateFeedSetting(String(b.feature), b);
      bad(v.error, v.error);
      await db.prepare(`INSERT INTO feed_settings (organisation_id, feature, mode, interval_minutes) VALUES (?, ?, ?, ?)
        ON CONFLICT(organisation_id, feature) DO UPDATE SET mode = excluded.mode, interval_minutes = excluded.interval_minutes, updated_at = unixepoch()`)
        .bind(orgId, b.feature, v.value.mode, v.value.intervalMinutes).run();
      await audit(db, orgId, session.id, 'feed.settings', 'feed', b.feature, v.value);
      return json({ ok: true, settings: v.value });
    }
    if (section === 'test' && method === 'POST') {
      need('admin');
      const b = await readBody(request), r = await db.prepare('SELECT channel_id FROM discord_channel_routes WHERE organisation_id = ? AND feature = ?').bind(orgId, String(b.feature)).first();
      bad(!r, 'Choose a channel for that feed first.');
      const res = await sendEmbed(env, r.channel_id, { title: '📡 Connection test', description: `${member.display_name} is connected. This channel will receive **${b.feature}** updates.`, color: 0xe34242 });
      return res.ok ? json({ ok: true }) : fail(400, `Discord refused the test message (${res.status}). Check the bot can view and post in that channel.`);
    }
    if (section === 'bases') {
      if (method === 'GET') return json({ bases: await listBases(db, orgId) });
      if (method === 'DELETE') { bad(!sub, 'Missing base id.'); await db.prepare('DELETE FROM tenant_bases WHERE id = ? AND organisation_id = ?').bind(sub, orgId).run(); return json({ ok: true }); }
      if (method === 'POST' || method === 'PUT') {
        const b = await readBody(request), x = Number(b.x), z = Number(b.z), radius = Number(b.radius), name = String(b.name || '').trim();
        bad(name.length < 1 || name.length > 40, 'Give the base a name (up to 40 characters).');
        bad(![x, z, radius].every(Number.isFinite) || Math.abs(x) > 40000 || Math.abs(z) > 40000, 'X and Z must be map coordinates.');
        bad(radius < 10 || radius > 2000, 'Radius must be between 10 and 2000 metres.');
        const owners = [...new Set((Array.isArray(b.owners) ? b.owners : String(b.owners || '').split(/[\n,]/)).map(s => String(s).trim().slice(0, 40)).filter(Boolean))].slice(0, 60);
        let channelId = null;
        if (b.channelId) { bad(!guild, 'Connect your Discord server first.'); const v = await verifyChannel(env, String(b.channelId), guild.guild_id); bad(!v.ok, v.error); channelId = String(b.channelId); }
        if (method === 'POST') {
          bad(((await db.prepare('SELECT COUNT(*) AS n FROM tenant_bases WHERE organisation_id = ?').bind(orgId).first())?.n || 0) >= 25, 'You can track up to 25 bases.');
          await db.prepare('INSERT INTO tenant_bases (id, organisation_id, server_id, name, x, z, radius, channel_id, owners_json, enabled) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)')
            .bind(uid(), orgId, server.id, name, x, z, radius, channelId, JSON.stringify(owners), b.enabled === false ? 0 : 1).run();
        } else {
          bad(!sub, 'Missing base id.');
          await db.prepare('UPDATE tenant_bases SET name = ?, x = ?, z = ?, radius = ?, channel_id = ?, owners_json = ?, enabled = ? WHERE id = ? AND organisation_id = ?')
            .bind(name, x, z, radius, channelId, JSON.stringify(owners), b.enabled === false ? 0 : 1, sub, orgId).run();
        }
        return json({ ok: true });
      }
    }
    if (section === 'members') {
      if (method === 'GET') return json({ members: (await db.prepare('SELECT user_id AS userId, role FROM organisation_members WHERE organisation_id = ? ORDER BY created_at').bind(orgId).all()).results });
      if (method === 'POST') {
        const b = await readBody(request);
        bad(!isSnowflake(b.userId), 'Enter the person’s Discord user id (Developer Mode → right-click their name → Copy User ID).');
        bad(!['admin', 'moderator', 'viewer'].includes(b.role), 'Role must be admin, moderator or viewer.');
        await db.prepare(`INSERT INTO organisation_members (organisation_id, user_id, role) VALUES (?, ?, ?) ON CONFLICT(organisation_id, user_id) DO UPDATE SET role = excluded.role WHERE role != 'owner'`).bind(orgId, String(b.userId), b.role).run();
        await audit(db, orgId, session.id, 'member.set', 'user', b.userId, { role: b.role });
        return json({ ok: true });
      }
      if (method === 'DELETE') {
        bad(!isSnowflake(sub), 'Missing user id.');
        await db.prepare(`DELETE FROM organisation_members WHERE organisation_id = ? AND user_id = ? AND role != 'owner'`).bind(orgId, sub).run();
        await audit(db, orgId, session.id, 'member.remove', 'user', sub);
        return json({ ok: true });
      }
    }
    return fail(404, 'Not found.');
  } catch (e) {
    if (e.status) return fail(e.status, e.message);
    console.error('platform api error', path, e);
    return fail(500, 'The request could not be completed.');
  }
}

async function readBody(request) { try { return (await request.json()) || {}; } catch { const e = new Error('Send a JSON body.'); e.status = 400; throw e; } }
async function listBases(db, orgId) {
  return ((await db.prepare('SELECT id, name, x, z, radius, channel_id, owners_json, enabled FROM tenant_bases WHERE organisation_id = ? ORDER BY created_at').bind(orgId).all()).results || [])
    .map(b => ({ id: b.id, name: b.name, x: b.x, z: b.z, radius: b.radius, channelId: b.channel_id, owners: JSON.parse(b.owners_json || '[]'), enabled: !!b.enabled }));
}
async function overview(db, orgId, member, server) {
  const [cred, guild, routes, st, bases, fs] = await Promise.all([
    db.prepare('SELECT 1 AS ok FROM server_credentials WHERE server_id = ?').bind(server.id).first(),
    db.prepare('SELECT guild_id FROM discord_guild_connections WHERE organisation_id = ?').bind(orgId).first(),
    db.prepare('SELECT feature, channel_id, enabled FROM discord_channel_routes WHERE organisation_id = ?').bind(orgId).all(),
    db.prepare('SELECT state_json FROM tenant_server_state WHERE server_id = ?').bind(server.id).first(),
    listBases(db, orgId),
    db.prepare('SELECT feature, mode, interval_minutes FROM feed_settings WHERE organisation_id = ?').bind(orgId).all()
  ]);
  const state = JSON.parse(st?.state_json || '{}');
  const brand = await db.prepare('SELECT brand_name, accent_colour FROM organisation_branding WHERE organisation_id = ?').bind(orgId).first();
  return { id: orgId, slug: member.slug, name: member.display_name, role: member.role, brand: { name: brand?.brand_name, accent: brand?.accent_colour },
    server: publicServer(server), nitradoConnected: !!cred, guildId: guild?.guild_id || null,
    routes: Object.fromEntries((routes.results || []).map(r => [r.feature, { channelId: r.channel_id, enabled: !!r.enabled }])), bases, feedSettings: resolveFeedSettings(fs.results),
    live: { public: state.public || null, routeErrors: state.routeErrors || {}, baseStatus: state.baseStatus || null, history: (state.history || []).slice(-20).reverse(), hits: state.public?.hits || [] } };
}
