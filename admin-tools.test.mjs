// Admin-only tools: Nitrado server control switches, private heatmap, build log. Nitrado and Discord are faked.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import crypto, { webcrypto } from 'node:crypto';
globalThis.crypto ||= webcrypto;
const { default: worker } = await import('../src/index.js');
const { clearAdmCache } = await import('../../netlify/lib/nitrado.mjs');
function makeDb() {
  const sqlite = new DatabaseSync(':memory:');
  for (const f of readdirSync(new URL('../migrations/', import.meta.url)).sort()) sqlite.exec(readFileSync(new URL('../migrations/' + f, import.meta.url), 'utf8'));
  const stmt = sql => { let args = []; return { bind(...a) { args = a; return this; }, async first() { return sqlite.prepare(sql).get(...args) ?? null; },
    async all() { return { results: sqlite.prepare(sql).all(...args) }; }, async run() { const r = sqlite.prepare(sql).run(...args); return { meta: { changes: r.changes } }; }, _run() { return sqlite.prepare(sql).run(...args); } }; };
  return { prepare: stmt, async batch(list) { sqlite.exec('BEGIN'); try { list.forEach(s => s._run()); sqlite.exec('COMMIT'); } catch (e) { sqlite.exec('ROLLBACK'); throw e; } return []; } };
}
const SECRET = 'test-session-secret-0123456789', ADMIN = '100000000000000001', PLAYER = '111111111111111111', BUILDS_CH = '888888888888888888';
const env = () => ({ db: makeDb(), DISCORD_CLIENT_ID: '555555555555555555', DISCORD_CLIENT_SECRET: 'x', SESSION_SECRET: SECRET, ADMIN_IDS: ADMIN, NITRADO_TOKEN: 'n', SERVICE_ID: '1', ADM_DIR: '/adm/', DISCORD_BOT_TOKEN: 'bot', DISCORD_GUILD_ID: '999999999999999999', DISCORD_BUILDS_CHANNEL_ID: BUILDS_CH });
const cookie = id => { const p = Buffer.from(JSON.stringify({ id, exp: Date.now() + 1e7 })).toString('base64url'); return 's=' + p + '.' + crypto.createHmac('sha256', SECRET).update(p).digest('base64url'); };
const call = async (e, who, method, path, body) => { const r = await worker.fetch(new Request('https://stage.example' + path, { method, headers: { cookie: cookie(who), 'content-type': 'application/json' }, body: body ? JSON.stringify(body) : undefined }), e); return { status: r.status, body: await r.json() }; };

let config, restarts, posts, admText, refuse;
const reset = () => { config = { disableBaseDamage: '0', disableContainerDamage: '0', adminLogBuildActions: '1' }; restarts = 0; posts = []; refuse = false; clearAdmCache(); };
globalThis.fetch = async (url, init = {}) => {
  const u = String(url), method = init.method || 'GET', j = (d, status = 200) => new Response(JSON.stringify(d), { status });
  if (u.includes('discord.com')) { posts.push({ url: u, body: JSON.parse(init.body) }); return j({}); }
  if (u.endsWith('/services/1/gameservers') && method === 'GET') return j({ data: { gameserver: { username: 'x', status: 'started', slots: 20, query: { player_current: 3, server_name: 'AuthenticZ' }, settings: { config } } } });
  if (u.endsWith('/gameservers/settings') && method === 'POST') { const p = new URLSearchParams(init.body); if (!refuse) config[p.get('key')] = p.get('value'); return j({ status: 'success' }); }
  if (u.endsWith('/gameservers/restart') && method === 'POST') { restarts++; return j({ status: 'success' }); }
  if (u.includes('/file_server/list')) return j({ data: { entries: [{ name: 'a.ADM', path: '/adm/a.ADM', modified_at: Math.floor(Date.now() / 1000), created_at: 1 }] } });
  if (u.includes('/file_server/download')) return j({ data: { token: { url: 'https://dl.example/a' } } });
  if (u === 'https://dl.example/a') return new Response(admText);
  return j({ message: 'unexpected ' + method + ' ' + u }, 500);
};
const tick = async e => { clearAdmCache(); const p = []; await worker.scheduled({ cron: '* * * * *' }, e, { waitUntil: x => p.push(x) }); await Promise.allSettled(p); };

test('server control: admin only, reads real values, verifies changes, audits, restart needs confirmation', async () => {
  reset(); const e = env();
  assert.equal((await call(e, PLAYER, 'GET', '/api/admin/server-control')).status, 403);
  assert.equal((await call(e, PLAYER, 'POST', '/api/admin/server-control', { key: 'disableBaseDamage', enabled: true })).status, 403);
  const info = (await call(e, ADMIN, 'GET', '/api/admin/server-control')).body;
  assert.equal(info.status, 'started'); assert.equal(info.players, 3);
  const get = k => info.controls.find(c => c.key === k).value;
  assert.equal(get('disableBaseDamage'), false); assert.equal(get('adminLogBuildActions'), true); assert.equal(get('adminLogPlayerList'), null, 'unreported settings are shown as unknown, not guessed');
  const on = await call(e, ADMIN, 'POST', '/api/admin/server-control', { key: 'disableBaseDamage', enabled: true });
  assert.equal(on.status, 200); assert.match(on.body.message, /Base damage off is now ON.*Restart/); assert.equal(config.disableBaseDamage, '1');
  assert.equal((await call(e, ADMIN, 'POST', '/api/admin/server-control', { key: 'maxPlayers', enabled: true })).status, 502, 'only allow-listed settings can be changed');
  refuse = true;
  const bad = await call(e, ADMIN, 'POST', '/api/admin/server-control', { key: 'disableContainerDamage', enabled: true });
  assert.equal(bad.status, 502); assert.match(bad.body.error, /did not change/, 'a change Nitrado silently ignored is reported, not claimed');
  assert.equal((await call(e, ADMIN, 'POST', '/api/admin/server-control', { action: 'restart' })).status, 400); assert.equal(restarts, 0);
  assert.equal((await call(e, ADMIN, 'POST', '/api/admin/server-control', { action: 'restart', confirm: 'RESTART', message: 'Update' })).status, 200); assert.equal(restarts, 1);
  const audit = (await call(e, ADMIN, 'GET', '/api/admin/server-control')).body.audit;
  assert.deepEqual(audit.map(a => a.action), ['restart', 'setting']); assert.equal(audit[1].by, ADMIN);
});

const list = (...ps) => `12:30:00 | PlayerList log: ${ps.length} players\n` + ps.map(([n, x, z, h], i) => `12:30:00 | Player "${n}" (id=P${i} pos=<${x}, ${z}, ${h}>)`).join('\n');
test('heatmap uses the north coordinate (2nd number), accumulates, and is admin only', async () => {
  reset(); const e = env();
  admText = list(['Alice', 1000, 2000, 50], ['Bob', 1010, 2010, 900], ['Far', 14000, 14000, 5]);
  await tick(e);
  assert.equal((await call(e, PLAYER, 'GET', '/api/admin/heatmap')).status, 403);
  const h = (await call(e, ADMIN, 'GET', '/api/admin/heatmap?days=1')).body, cells = Object.fromEntries(h.cells);
  assert.equal(h.snapshots, 1); assert.equal(cells[16 * 128 + 8], 2, 'Alice and Bob share the cell for X 1000 / north 2000, whatever their heights');
  assert.equal(cells[Math.floor(14000 / 120) * 128 + Math.floor(14000 / 120)], 1); assert.equal(h.max, 2);
  admText = list(['Alice', 1005, 2005, 60]); await tick(e);
  assert.equal(Object.fromEntries((await call(e, ADMIN, 'GET', '/api/admin/heatmap?days=1')).body.cells)[16 * 128 + 8], 3, 'new snapshots add to the same history');
  await tick(e);   // same snapshot again must not double count
  assert.equal((await call(e, ADMIN, 'GET', '/api/admin/heatmap?days=1')).body.snapshots, 2);
});

test('build log: parsed, de-duplicated, admin only, and posted to the staff channel only for NEW activity', async () => {
  reset(); const e = env();
  const base = '10:15:32 | Player "Raider" (id=AAA pos=<3605.9, 2296.0, 6.0>) built Fence with Shovel\n10:16:02 | Player "Raider"(id=AAA, pos=<3606.1, 2297.5, 6.0>) placed Fireplace\n';
  admText = base + list(['Raider', 3605, 2296, 6]); await tick(e);
  assert.equal(posts.filter(p => p.url.includes(BUILDS_CH)).length, 0, 'first scan imports history silently');
  assert.equal((await call(e, PLAYER, 'GET', '/api/admin/builds')).status, 403);
  let b = (await call(e, ADMIN, 'GET', '/api/admin/builds')).body;
  assert.equal(b.total, 2); assert.deepEqual([b.events[1].player, b.events[1].action, b.events[1].item, b.events[1].tool, b.events[1].x, b.events[1].z], ['Raider', 'built', 'Fence', 'Shovel', 3605.9, 2296]);
  await tick(e); assert.equal((await call(e, ADMIN, 'GET', '/api/admin/builds')).body.total, 2, 'no duplicates');
  admText = '10:20:00 | Player "Raider" (id=AAA pos=<3600.0, 2300.0, 6.0>) destroyed Fence Gate with Axe\n' + base; await tick(e);
  b = (await call(e, ADMIN, 'GET', '/api/admin/builds')).body; assert.equal(b.total, 3); assert.equal(b.events[0].action, 'destroyed');
  const sent = posts.filter(p => p.url.includes(`/channels/${BUILDS_CH}/messages`));
  assert.equal(sent.length, 1); assert.match(sent[0].body.embeds[0].description, /Raider.* destroyed .*Fence Gate.* with Axe.*X 3600, Z 2300/);
});
