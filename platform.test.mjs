// Runs the platform API and cron job against real SQLite (the actual D1 migrations) with Discord/Nitrado mocked.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { webcrypto } from 'node:crypto';
globalThis.crypto ||= webcrypto;
const { default: worker } = await import('../src/index.js');
const { signSession } = await import('../src/platform/auth.js');
const { runTenantJobs } = await import('../src/platform/cron.js');
const { decryptSecret } = await import('../src/platform/crypto.js');

function makeDb() {
  const sqlite = new DatabaseSync(':memory:');
  sqlite.exec('PRAGMA foreign_keys = ON');
  for (const f of readdirSync(new URL('../migrations/', import.meta.url)).sort()) sqlite.exec(readFileSync(new URL('../migrations/' + f, import.meta.url), 'utf8'));
  const stmt = sql => { let args = []; return { bind(...a) { args = a; return this; }, async first() { return sqlite.prepare(sql).get(...args) ?? null; },
    async all() { return { results: sqlite.prepare(sql).all(...args) }; }, async run() { const r = sqlite.prepare(sql).run(...args); return { meta: { changes: r.changes } }; }, _run() { return sqlite.prepare(sql).run(...args); } }; };
  return { sqlite, prepare: stmt, async batch(list) { sqlite.exec('BEGIN'); try { list.forEach(s => s._run()); sqlite.exec('COMMIT'); } catch (e) { sqlite.exec('ROLLBACK'); throw e; } return []; } };
}

const SECRET = 'test-session-secret', KEY = 'k'.repeat(40), ORIGIN = 'https://stage.example';
const env = db => ({ db, SESSION_SECRET: SECRET, CREDENTIAL_KEY: KEY, DISCORD_BOT_TOKEN: 'bot-token', DISCORD_CLIENT_ID: '111111111111111111', DISCORD_CLIENT_SECRET: 'x' });
const A = '100000000000000001', B = '200000000000000002', MOD = '300000000000000003';
const GUILD_A = '900000000000000001', GUILD_B = '900000000000000002', CH_A = '800000000000000001', CH_A2 = '800000000000000002', CH_B = '800000000000000011', CH_OTHER = '800000000000000099';
const cookie = async id => `p=${await signSession(SECRET, { id, name: 'u' + id.slice(-1), exp: Date.now() + 60000 })}`;
async function api(e, who, method, path, body) {
  const headers = { cookie: await cookie(who), origin: ORIGIN, 'content-type': 'application/json' };
  const res = await worker.fetch(new Request(ORIGIN + path, { method, headers, body: body ? JSON.stringify(body) : undefined }), e);
  return { status: res.status, body: await res.json().catch(() => null) };
}

// ---- mocked outside world -------------------------------------------------
let posts, edits, adm, nitradoDown;
const roles = { [GUILD_A]: { owner: 'x', members: { [A]: ['R1'], [MOD]: [] } }, [GUILD_B]: { owner: B, members: { [B]: [], [MOD]: [] } } };
globalThis.fetch = async (input, init = {}) => {
  const url = String(input), method = init.method || 'GET', json = (d, s = 200) => new Response(JSON.stringify(d), { status: s });
  let m;
  if (url.startsWith('https://dl.test/')) return new Response(adm[url.split('/').pop()] || '');
  if ((m = url.match(/nitrado\.net\/services\/(\d+)\/gameservers\/file_server\/list/))) return nitradoDown ? json({}, 500) : json({ data: { entries: [{ name: 'a.ADM', path: '/c/a.ADM', modified_at: Math.floor(Date.now() / 1000) }] } });
  if ((m = url.match(/nitrado\.net\/services\/(\d+)\/gameservers\/file_server\/download/))) return json({ data: { token: { url: 'https://dl.test/' + m[1] } } });
  if ((m = url.match(/nitrado\.net\/services\/(\d+)\/gameservers$/))) return nitradoDown ? json({}, 401) : json({ data: { gameserver: { username: 'ni1', status: 'started', query: { server_name: 'Srv ' + m[1], player_current: 2, player_max: 20 } } } });
  if ((m = url.match(/discord\.com\/api\/v10\/guilds\/(\d+)\/members\/(\d+)$/))) { const g = roles[m[1]]; return g?.members[m[2]] ? json({ roles: g.members[m[2]] }) : json({}, 404); }
  if ((m = url.match(/discord\.com\/api\/v10\/guilds\/(\d+)$/))) { const g = roles[m[1]]; return g ? json({ name: 'Guild ' + m[1], owner_id: g.owner, roles: [{ id: m[1], permissions: '0' }, { id: 'R1', permissions: '32' }] }) : json({}, 404); }
  if ((m = url.match(/discord\.com\/api\/v10\/channels\/(\d+)$/))) {
    const map = { [CH_A]: GUILD_A, [CH_A2]: GUILD_A, [CH_B]: GUILD_B, [CH_OTHER]: '999' };
    return map[m[1]] ? json({ id: m[1], guild_id: map[m[1]], type: 0 }) : json({}, 404);
  }
  if ((m = url.match(/discord\.com\/api\/v10\/channels\/(\d+)\/messages\/(\w+)$/)) && method === 'PATCH') { edits.push({ channel: m[1], id: m[2], body: JSON.parse(init.body) }); return json({ id: m[2] }); }
  if ((m = url.match(/discord\.com\/api\/v10\/channels\/(\d+)\/messages$/)) && method === 'POST') { posts.push({ channel: m[1], body: JSON.parse(init.body) }); return json({ id: 'msg' + posts.length }); }
  throw new Error('unmocked fetch ' + method + ' ' + url);
};
const reset = () => { posts = []; edits = []; adm = {}; nitradoDown = false; };
const TOKEN_A = 'NITRADO-TOKEN-AAAAAAAAAAAAAAAA', TOKEN_B = 'NITRADO-TOKEN-BBBBBBBBBBBBBBBB';

async function setupTenant(e, who, name, service, token, guild, channels) {
  const org = (await api(e, who, 'POST', '/api/platform/orgs', { name })).body.id, base = `/api/platform/orgs/${org}`;
  assert.equal((await api(e, who, 'PUT', base + '/nitrado', { token, serviceId: service })).status, 200);
  assert.equal((await api(e, who, 'PUT', base + '/discord', { guildId: guild })).status, 200);
  for (const [feature, ch] of Object.entries(channels)) assert.equal((await api(e, who, 'PUT', base + '/routes', { feature, channelId: ch })).status, 200);
  return { org, base };
}

test('workspaces are isolated: non-members cannot read or change another tenant', async () => {
  reset(); const e = env(makeDb());
  const a = (await api(e, A, 'POST', '/api/platform/orgs', { name: 'Alpha Server' })).body;
  assert.equal((await api(e, A, 'GET', '/api/platform/me')).body.orgs.length, 1);
  assert.equal((await api(e, B, 'GET', '/api/platform/me')).body.orgs.length, 0);
  for (const [m, p, b] of [['GET', ''], ['GET', '/bases'], ['PUT', '/settings', { brandName: 'Hacked' }], ['POST', '/bases', { name: 'x', x: 1, z: 1, radius: 50 }], ['PUT', '/nitrado', { token: TOKEN_B }], ['DELETE', '', { confirm: a.slug }]])
    assert.equal((await api(e, B, m, `/api/platform/orgs/${a.id}${p}`, b)).status, 404, `${m} ${p}`);
  assert.equal((await api(e, A, 'GET', `/api/platform/orgs/${a.id}`)).status, 200);
});

test('requests need a platform session and a same-origin Origin header; platform cookie does not open legacy APIs', async () => {
  reset(); const e = env(makeDb());
  assert.equal((await worker.fetch(new Request(ORIGIN + '/api/platform/me'), e)).status, 401);
  const evil = await worker.fetch(new Request(ORIGIN + '/api/platform/orgs', { method: 'POST', headers: { cookie: await cookie(A), origin: 'https://evil.example' }, body: '{"name":"Nope Nope"}' }), e);
  assert.equal(evil.status, 403);
  const legacy = await worker.fetch(new Request(ORIGIN + '/api/feed', { headers: { cookie: await cookie(A) } }), e);
  assert.equal(legacy.status, 401);
});

test('Nitrado token is encrypted at rest, bound to its server, and never returned', async () => {
  reset(); const db = makeDb(), e = env(db);
  const { org, base } = await setupTenant(e, A, 'Alpha Server', '4001', TOKEN_A, GUILD_A, {});
  const row = db.sqlite.prepare('SELECT * FROM server_credentials').get();
  assert.ok(!row.encrypted_secret.includes(TOKEN_A));
  const server = db.sqlite.prepare('SELECT id FROM managed_servers').get();
  assert.equal(await decryptSecret(KEY, row.encrypted_secret, server.id), TOKEN_A);
  await assert.rejects(decryptSecret(KEY, row.encrypted_secret, 'another-server-id'));
  const all = JSON.stringify([(await api(e, A, 'GET', base)).body, (await api(e, A, 'GET', '/api/platform/me')).body]);
  assert.ok(!all.includes(TOKEN_A) && !all.includes(row.encrypted_secret));
  assert.equal((await api(e, A, 'GET', base)).body.nitradoConnected, true);
  assert.ok(db.sqlite.prepare('SELECT metadata_json FROM platform_audit_log').all().every(r => !r.metadata_json.includes(TOKEN_A)));
});

test('a bad Nitrado token is rejected without being stored', async () => {
  reset(); const db = makeDb(), e = env(db); nitradoDown = true;
  const org = (await api(e, A, 'POST', '/api/platform/orgs', { name: 'Alpha Server' })).body.id;
  const r = await api(e, A, 'PUT', `/api/platform/orgs/${org}/nitrado`, { token: TOKEN_A, serviceId: '4001' });
  assert.equal(r.status, 400); assert.ok(!JSON.stringify(r.body).includes(TOKEN_A));
  assert.equal(db.sqlite.prepare('SELECT COUNT(*) n FROM server_credentials').get().n, 0);
});

test('Discord linking needs Manage Server, one workspace per guild, and channels must belong to the guild', async () => {
  reset(); const e = env(makeDb());
  const a = (await api(e, A, 'POST', '/api/platform/orgs', { name: 'Alpha Server' })).body.id;
  assert.equal((await api(e, A, 'PUT', `/api/platform/orgs/${a}/discord`, { guildId: '900000000000000555' })).status, 400); // bot not in guild
  assert.equal((await api(e, A, 'PUT', `/api/platform/orgs/${a}/discord`, { guildId: GUILD_B })).status, 400);                // A is not a member of B's guild
  assert.equal((await api(e, A, 'PUT', `/api/platform/orgs/${a}/discord`, { guildId: GUILD_A })).status, 200);               // role R1 has Manage Server
  const b = (await api(e, B, 'POST', '/api/platform/orgs', { name: 'Bravo Server' })).body.id;
  assert.equal((await api(e, B, 'PUT', `/api/platform/orgs/${b}/discord`, { guildId: GUILD_A })).status, 409);               // guild A is already linked to another workspace
  const mod = (await api(e, A, 'POST', `/api/platform/orgs/${a}/members`, { userId: MOD, role: 'admin' })).status; assert.equal(mod, 200);
  const c = (await api(e, MOD, 'POST', '/api/platform/orgs', { name: 'Charlie Server' })).body.id;
  assert.equal((await api(e, MOD, 'PUT', `/api/platform/orgs/${c}/discord`, { guildId: GUILD_B })).status, 400);             // member of guild B but without Manage Server
  assert.equal((await api(e, A, 'PUT', `/api/platform/orgs/${a}/routes`, { feature: 'killfeed', channelId: CH_OTHER })).status, 400);
  assert.equal((await api(e, A, 'PUT', `/api/platform/orgs/${a}/routes`, { feature: 'killfeed', channelId: CH_B })).status, 400);
  assert.equal((await api(e, A, 'PUT', `/api/platform/orgs/${a}/routes`, { feature: 'killfeed', channelId: CH_A })).status, 200);
  assert.equal((await api(e, A, 'POST', `/api/platform/orgs/${a}/test`, { feature: 'killfeed' })).status, 200);
  assert.equal(posts.at(-1).channel, CH_A);
});

test('roles: viewers read, moderators manage bases, only admins change connections', async () => {
  reset(); const e = env(makeDb());
  const org = (await api(e, A, 'POST', '/api/platform/orgs', { name: 'Alpha Server' })).body.id, base = `/api/platform/orgs/${org}`;
  await api(e, A, 'POST', base + '/members', { userId: B, role: 'viewer' });
  await api(e, A, 'POST', base + '/members', { userId: MOD, role: 'moderator' });
  assert.equal((await api(e, B, 'GET', base)).status, 200);
  assert.equal((await api(e, B, 'POST', base + '/bases', { name: 'Home', x: 100, z: 100, radius: 50 })).status, 403);
  assert.equal((await api(e, MOD, 'POST', base + '/bases', { name: 'Home', x: 100, z: 100, radius: 50, owners: 'Bob, Alice' })).status, 200);
  assert.equal((await api(e, MOD, 'PUT', base + '/settings', { brandName: 'Mine' })).status, 403);
  assert.equal((await api(e, MOD, 'PUT', base + '/nitrado', { token: TOKEN_B })).status, 403);
  assert.equal((await api(e, A, 'POST', base + '/members', { userId: A, role: 'viewer' })).status, 200);
  assert.equal((await api(e, A, 'GET', base)).body.role, 'owner'); // owner cannot be demoted
  assert.equal((await api(e, A, 'POST', base + '/bases', { name: 'Bad', x: 1, z: 1, radius: 99999 })).status, 400);
});

const ts = n => `12:${String(n).padStart(2, '0')}:00`;
const kill = (n, killer, victim) => `${ts(n)} | Player "${victim}" (id=V${n} pos=<1, 2, 3>) killed by Player "${killer}" (id=K${n} pos=<4, 5, 6>) with M4A1 from 50.2 meters`;
const hit = (n, attacker, victim) => `${ts(n)} | Player "${victim}" (id=V${n} pos=<1, 2, 3>)[HP: 90] hit by Player "${attacker}" (id=K${n} pos=<4, 5, 6>) into Torso(1) for 12.5 damage (Bullet_556x45) with M4A1 from 50.2 meters`;
const list = (...ps) => `12:30:00 | PlayerList log: ${ps.length} players\n` + ps.map(([n, x, z], i) => `12:30:00 | Player "${n}" (id=P${i} pos=<${x}, ${z}, 10.0>)`).join('\n');
const join = (n, name) => `${ts(n)} | Player "${name}" (id=J${n} pos=<1, 2, 3>) is connected`;

test('cron: seeds silently, then posts only each tenant\'s own events to that tenant\'s channels; base pings and online list work', async () => {
  reset(); const db = makeDb(), e = env(db);
  const t1 = await setupTenant(e, A, 'Alpha Server', '4001', TOKEN_A, GUILD_A, { killfeed: CH_A, hitfeed: CH_A2, online: CH_A, base_alerts: CH_A2 });
  const t2 = await setupTenant(e, B, 'Bravo Server', '4002', TOKEN_B, GUILD_B, { killfeed: CH_B });
  await api(e, A, 'POST', t1.base + '/bases', { name: 'Alpha Compound', x: 1000, z: 2000, radius: 100, owners: ['Alice'] });
  adm['4001'] = [join(1, 'Alice'), kill(2, 'OldKiller', 'OldVictim')].join('\n');
  adm['4002'] = kill(2, 'BravoOld', 'BravoVictim');
  const t0 = Date.now() + 1000;
  await runTenantJobs(e, { now: t0 });
  assert.equal(posts.filter(p => p.body.embeds[0].title.includes('Killfeed') || p.body.embeds[0].title.includes('Hitfeed')).length, 0, 'first run must not replay history');
  assert.equal(posts.filter(p => p.body.embeds[0].title.startsWith('🟢')).length, 1, 'online list message created');
  posts.length = 0;
  adm['4001'] += '\n' + [join(3, 'Bob'), kill(4, 'Alice', 'Bob'), hit(5, 'Alice', 'Bob'), list(['Alice', 1010, 2010], ['Intruder', 1020, 2030], ['Far', 5000, 5000])].join('\n');
  adm['4002'] += '\n' + kill(6, 'BravoKiller', 'BravoVictim2');
  await runTenantJobs(e, { now: t0 + 60000 });
  const to = c => posts.filter(p => p.channel === c).map(p => p.body.embeds[0]);
  assert.match(to(CH_A).find(x => x.title.includes('Killfeed')).description, /Alice\*\* killed \*\*Bob/);
  assert.match(to(CH_A2).find(x => x.title.includes('Hitfeed')).description, /Alice\*\* hit \*\*Bob.*Torso/);
  const ping = to(CH_A2).find(x => x.title.includes('Base intrusion'));
  assert.match(ping.description, /Alpha Compound/); assert.match(ping.description, /Intruder/); assert.doesNotMatch(ping.description, /Alice|Far/);
  assert.match(to(CH_B).map(x => x.description).join(), /BravoKiller/);
  assert.ok(!to(CH_B).some(x => /Alice|Intruder/.test(x.description)), 'tenant B never sees tenant A data');
  assert.ok(!to(CH_A).some(x => /BravoKiller/.test(x.description)) && !to(CH_A2).some(x => /Bravo/.test(x.description)));
  assert.equal(edits.length, 1, 'online list is edited in place, not re-posted');
  posts.length = 0;
  await runTenantJobs(e, { now: t0 + 120000 });
  assert.equal(posts.length, 0, 'no duplicates on the next tick (killfeed, hitfeed, base ping all deduped)');
  // public page: online list + killfeed only, from the stored snapshot
  const pageSlug = (await api(e, A, 'GET', t1.base)).body.slug;
  const pub = await (await worker.fetch(new Request(`${ORIGIN}/api/public/${pageSlug}`), e)).json();
  assert.ok(pub.online.includes('Alice') && pub.kills.length >= 1 && !('hits' in pub) && !JSON.stringify(pub).includes(TOKEN_A));
  await api(e, A, 'PUT', t1.base + '/settings', { publicPage: false });
  assert.equal((await worker.fetch(new Request(`${ORIGIN}/api/public/${pageSlug}`), e)).status, 404);
});

test('cron: Discord failures keep events for retry; Nitrado failures mark the server and never leak the token', async () => {
  reset(); const db = makeDb(), e = env(db);
  const t = await setupTenant(e, A, 'Alpha Server', '4001', TOKEN_A, GUILD_A, { killfeed: CH_A });
  adm['4001'] = kill(1, 'Old', 'Older'); const t0 = Date.now() + 1000;
  await runTenantJobs(e, { now: t0 });
  adm['4001'] += '\n' + kill(2, 'New', 'Victim');
  const realFetch = globalThis.fetch;
  globalThis.fetch = async (u, i) => String(u).includes('/messages') && i?.method === 'POST' ? new Response('{}', { status: 403 }) : realFetch(u, i);
  await runTenantJobs(e, { now: t0 + 60000 });
  globalThis.fetch = realFetch;
  assert.equal((await api(e, A, 'GET', t.base)).body.live.routeErrors.killfeed.status, 403);
  posts.length = 0; await runTenantJobs(e, { now: t0 + 120000 });
  assert.match(posts[0].body.embeds[0].description, /New\*\* killed \*\*Victim/, 'unsent kill is retried once Discord recovers');
  nitradoDown = true; await runTenantJobs(e, { now: t0 + 180000 });
  const s = (await api(e, A, 'GET', t.base)).body.server; assert.equal(s.status, 'error'); assert.ok(!JSON.stringify(s).includes(TOKEN_A));
  nitradoDown = false; await runTenantJobs(e, { now: t0 + 180000 + 6 * 60000 });
  assert.equal((await api(e, A, 'GET', t.base)).body.server.status, 'connected', 'errored servers retry after the back-off');
});

test('deleting a workspace removes its data and credentials', async () => {
  reset(); const db = makeDb(), e = env(db);
  const t = await setupTenant(e, A, 'Alpha Server', '4001', TOKEN_A, GUILD_A, { killfeed: CH_A });
  assert.equal((await api(e, A, 'DELETE', t.base, { confirm: 'wrong' })).status, 400);
  const slug = (await api(e, A, 'GET', t.base)).body.slug;
  assert.equal((await api(e, A, 'DELETE', t.base, { confirm: slug })).status, 200);
  for (const table of ['server_credentials', 'managed_servers', 'discord_channel_routes', 'discord_guild_connections', 'organisation_members']) assert.equal(db.sqlite.prepare(`SELECT COUNT(*) n FROM ${table}`).get().n, 0, table);
});

test('feed settings: defaults, validation, roles, and grouped / throttled posting', async () => {
  reset(); const db = makeDb(), e = env(db);
  const t = await setupTenant(e, A, 'Alpha Server', '4001', TOKEN_A, GUILD_A, { killfeed: CH_A, hitfeed: CH_A2, online: CH_A });
  const ov = (await api(e, A, 'GET', t.base)).body;
  assert.deepEqual(ov.feedSettings.killfeed.mode, 'immediate'); assert.equal(ov.feedSettings.online.intervalMinutes, 1);
  for (const bad of [{ feature: 'killfeed', mode: 'hourly' }, { feature: 'killfeed', mode: 'grouped', intervalMinutes: 7 }, { feature: 'online', intervalMinutes: 60 }, { feature: 'base_alerts' }])
    assert.equal((await api(e, A, 'PUT', t.base + '/feeds', bad)).status, 400, JSON.stringify(bad));
  await api(e, A, 'POST', t.base + '/members', { userId: B, role: 'viewer' });
  assert.equal((await api(e, B, 'PUT', t.base + '/feeds', { feature: 'killfeed', mode: 'grouped', intervalMinutes: 5 })).status, 403);
  assert.equal((await api(e, A, 'PUT', t.base + '/feeds', { feature: 'killfeed', mode: 'grouped', intervalMinutes: 5 })).status, 200);
  assert.equal((await api(e, A, 'PUT', t.base + '/feeds', { feature: 'online', intervalMinutes: 5 })).status, 200);
  assert.equal((await api(e, A, 'GET', t.base)).body.feedSettings.killfeed.mode, 'grouped');

  adm['4001'] = join(1, 'Alice') + '\n' + kill(2, 'Old', 'Older'); const t0 = Date.now() + 1000;
  await runTenantJobs(e, { now: t0 }); posts.length = 0;
  adm['4001'] += '\n' + [kill(3, 'Alice', 'Bob'), kill(4, 'Alice', 'Cara'), kill(5, 'Dan', 'Eve'), join(6, 'Zed')].join('\n');
  await runTenantJobs(e, { now: t0 + 60000 });
  assert.ok(!posts.some(p => p.body.embeds[0].title.includes('Killfeed')), 'grouped: nothing posted before the interval');
  assert.equal(edits.length, 0, 'online list is throttled to the 5 minute refresh');
  await runTenantJobs(e, { now: t0 + 5 * 60000 + 1000 });
  const summaries = posts.filter(p => p.body.embeds[0].title.includes('Killfeed'));
  assert.equal(summaries.length, 1, 'one grouped summary');
  const d = summaries[0].body.embeds[0].description;
  assert.match(summaries[0].body.embeds[0].title, /last 5 min \(3\)/); assert.match(d, /Alice\*\* killed \*\*Bob/); assert.match(d, /Most active:\*\* Alice \(2\)/);
  assert.equal(edits.length, 1, 'online list refreshes once the interval has passed');
  posts.length = 0; await runTenantJobs(e, { now: t0 + 11 * 60000 });
  assert.equal(posts.filter(p => p.body.embeds[0].title.includes('Killfeed')).length, 0, 'no empty or duplicate summaries');
  // switching back to immediate posts new kills straight away
  await api(e, A, 'PUT', t.base + '/feeds', { feature: 'killfeed', mode: 'immediate', intervalMinutes: 5 });
  adm['4001'] += '\n' + kill(7, 'Fay', 'Gus'); posts.length = 0;
  await runTenantJobs(e, { now: t0 + 12 * 60000 });
  assert.match(posts.find(p => p.body.embeds[0].title === '☠️ Killfeed').body.embeds[0].description, /Fay\*\* killed \*\*Gus/);
});
