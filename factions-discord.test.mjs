// Faction -> private Discord role + channel, member sync via linked gamertags, leader commands, base alerts into the faction channel.
// Discord and Nitrado are replaced by a fake fetch that records every call.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import crypto, { webcrypto } from 'node:crypto';
globalThis.crypto ||= webcrypto;
const { default: worker } = await import('../src/index.js');

function makeDb() {
  const sqlite = new DatabaseSync(':memory:');
  for (const f of readdirSync(new URL('../migrations/', import.meta.url)).sort()) sqlite.exec(readFileSync(new URL('../migrations/' + f, import.meta.url), 'utf8'));
  const stmt = sql => { let args = []; return { bind(...a) { args = a; return this; }, async first() { return sqlite.prepare(sql).get(...args) ?? null; },
    async all() { return { results: sqlite.prepare(sql).all(...args) }; }, async run() { const r = sqlite.prepare(sql).run(...args); return { meta: { changes: r.changes } }; }, _run() { return sqlite.prepare(sql).run(...args); } }; };
  return { prepare: stmt, async batch(list) { sqlite.exec('BEGIN'); try { list.forEach(s => s._run()); sqlite.exec('COMMIT'); } catch (e) { sqlite.exec('ROLLBACK'); throw e; } return []; } };
}
const { publicKey, privateKey } = crypto.generateKeyPairSync('ed25519');
const PUB = publicKey.export({ format: 'der', type: 'spki' }).subarray(-32).toString('hex');
const GUILD = '999999999999999999', APP = '555555555555555555', ADMIN = '100000000000000001', U1 = '111111111111111111', U2 = '222222222222222222', U3 = '333333333333333333', U4 = '444444444444444444';
const SECRET = 'test-session-secret-0123456789';
const mkEnv = () => ({ db: makeDb(), DISCORD_PUBLIC_KEY: PUB, ADMIN_IDS: ADMIN, SESSION_SECRET: SECRET, DISCORD_CLIENT_ID: APP, DISCORD_CLIENT_SECRET: 'x', DISCORD_BOT_TOKEN: 'bot', DISCORD_GUILD_ID: GUILD,
  DISCORD_WEBHOOK_FACTIONS: 'https://discord.com/api/webhooks/1/abc', NITRADO_TOKEN: 'n', SERVICE_ID: '1', ADM_DIR: '/adm/' });

let calls = [], channelId = 'C100', admText = '';
globalThis.fetch = async (url, init = {}) => {
  const u = String(url), method = init.method || 'GET', body = typeof init.body === 'string' ? JSON.parse(init.body) : init.body;
  calls.push({ method, url: u, body });
  const j = (data, status = 200) => new Response(data === null ? null : JSON.stringify(data), { status });
  if (u.includes('/webhooks/')) return j({ id: 'MSG1' });
  if (u.endsWith(`/guilds/${GUILD}/roles`) && method === 'POST') return j({ id: 'R100' });
  if (u.endsWith(`/guilds/${GUILD}/channels`) && method === 'POST') return j({ id: channelId, name: body.name });
  if (/\/guilds\/\d+\/members\/\d+\/roles\/R100$/.test(u)) return u.includes(U4) ? j({ message: 'Unknown Member' }, 404) : j(null, 204);
  if (/\/channels\/[A-Z0-9]+$/.test(u) && method === 'PATCH') return j({ id: channelId, name: body.name });
  if (/\/channels\/[A-Z0-9]+$/.test(u) && method === 'DELETE') return j({});
  if (/\/channels\/[A-Z0-9]+\/messages$/.test(u)) return j({ id: 'M2' });
  if (/\/roles\/R100$/.test(u) && (method === 'PATCH' || method === 'DELETE')) return j({});
  if (u.startsWith('https://api.nitrado.net')) {
    if (u.endsWith('/gameservers')) return j({ data: { gameserver: { username: 'x' } } });
    if (u.includes('/file_server/list')) return j({ data: { entries: [{ name: 'a.ADM', path: '/adm/a.ADM', modified_at: Math.floor(Date.now() / 1000), created_at: 1 }] } });
    if (u.includes('/file_server/download')) return j({ data: { token: { url: 'https://dl.example/a' } } });
  }
  if (u === 'https://dl.example/a') return new Response(admText);
  return j({ message: 'unexpected ' + method + ' ' + u }, 500);
};
const callsTo = (re, method) => calls.filter(c => re.test(c.url) && (!method || c.method === method));

async function slash(env, user, name, options = {}) {
  const raw = JSON.stringify({ type: 2, member: { user: { id: user, username: 'u' + user.slice(-1) } }, data: { name, options: Object.entries(options).map(([k, v]) => ({ name: k, value: v })) } });
  const ts = String(Date.now()), sig = crypto.sign(null, Buffer.from(ts + raw), privateKey).toString('hex');
  const res = await worker.fetch(new Request('https://stage.example/api/discord', { method: 'POST', headers: { 'x-signature-timestamp': ts, 'x-signature-ed25519': sig }, body: raw }), env);
  return (await res.json()).data;
}
const sessionCookie = id => { const p = Buffer.from(JSON.stringify({ id, exp: Date.now() + 1e7 })).toString('base64url'); return 's=' + p + '.' + crypto.createHmac('sha256', SECRET).update(p).digest('base64url'); };
async function admin(env, method, path, body) {
  const res = await worker.fetch(new Request('https://stage.example' + path, { method, headers: { cookie: sessionCookie(ADMIN), 'content-type': 'application/json' }, body: body ? JSON.stringify(body) : undefined }), env);
  return { status: res.status, body: await res.json() };
}
const factionsList = async env => (await (await worker.fetch(new Request('https://stage.example/api/factions', { headers: { cookie: sessionCookie(U1) } }), env)).json()).factions;
const FLAG = 'data:image/png;base64,iVBORw0KGgo=';
const adm = (...players) => `10:00:00 | PlayerList log: ${players.length} players\n` + players.map(([n, x, z]) => `10:00:00 | Player "${n}"(id=ID${n} pos=<${x}, ${z}, 10.0>)`).join('\n');

test('creating a faction makes a private role + channel and gives linked members access', async () => {
  const env = mkEnv(); calls = [];
  await slash(env, U1, 'usernamelink', { gamertag: 'Alice' }); await slash(env, U2, 'usernamelink', { gamertag: 'Bob' });
  calls = [];
  const r = await admin(env, 'POST', '/api/admin/factions', { name: 'Red Wolves', leader: 'Alice', members: 'Bob\nCarl', flagData: FLAG });
  assert.equal(r.status, 200); assert.match(r.body.message, /Private channel #faction-red-wolves/); assert.match(r.body.message, /Carl/);
  const ch = callsTo(/\/guilds\/\d+\/channels$/, 'POST')[0].body;
  assert.equal(ch.name, 'faction-red-wolves');
  assert.deepEqual(ch.permission_overwrites.find(o => o.id === GUILD), { id: GUILD, type: 0, deny: '1024' }, '@everyone cannot see it');
  assert.ok(ch.permission_overwrites.some(o => o.id === 'R100' && BigInt(o.allow) & 1024n), 'faction role can see it');
  assert.deepEqual(callsTo(/members\/\d+\/roles\/R100$/, 'PUT').map(c => c.url.match(/members\/(\d+)/)[1]).sort(), [U1, U2]);
  const list = await factionsList(env);
  assert.equal(list[0].hasDiscord, true);
  assert.ok(!JSON.stringify(list).includes('R100') && !JSON.stringify(list).includes('C100'), 'ids are not public');
});

test('linking later grants access; leader adds/removes members with commands; others cannot', async () => {
  const env = mkEnv();
  await slash(env, U1, 'usernamelink', { gamertag: 'Alice' }); await slash(env, U2, 'usernamelink', { gamertag: 'Bob' });
  const { body } = await admin(env, 'POST', '/api/admin/factions', { name: 'Red Wolves', leader: 'Alice', members: 'Bob\nCarl', flagData: FLAG });
  const id = (await factionsList(env))[0].id;
  calls = [];
  await slash(env, U3, 'usernamelink', { gamertag: 'carl' });
  assert.deepEqual(callsTo(/members\/\d+\/roles\/R100$/, 'PUT').map(c => c.url.match(/members\/(\d+)/)[1]), [U3], 'Carl got the role as soon as he linked');
  calls = [];
  assert.match((await slash(env, U2, 'faction-add', { faction: id, gamertag: 'Eve' })).content, /Only the faction leader or staff/);
  assert.equal(callsTo(/roles\/R100/).length, 0);
  assert.match((await slash(env, U1, 'faction-add', { faction: id, gamertag: 'Dan' })).content, /Added \*\*Dan\*\*/);
  assert.match((await slash(env, U1, 'faction-add', { faction: id, gamertag: 'dan' })).content, /already in/);
  assert.match((await slash(env, U1, 'faction-remove', { faction: id, gamertag: 'Alice' })).content, /can't remove the leader/);
  calls = [];
  assert.match((await slash(env, U1, 'faction-remove', { faction: id, gamertag: 'Bob' })).content, /Removed \*\*Bob\*\*/);
  assert.deepEqual(callsTo(/members\/\d+\/roles\/R100$/, 'DELETE').map(c => c.url.match(/members\/(\d+)/)[1]), [U2], "Bob's access was taken away");
  assert.ok(callsTo(/webhooks/, 'PATCH').length >= 1, 'announcement embed refreshed');
  assert.match((await slash(env, ADMIN, 'faction-members', { faction: id })).content, /Alice.*leader[\s\S]*Carl[\s\S]*Dan/);
  calls = [];
  await slash(env, U3, 'usernameunlink', { gamertag: 'carl' });
  assert.equal(callsTo(/members\/\d+\/roles\/R100$/, 'DELETE').length, 1, 'unlinking removes access');
  // autocomplete
  const raw = JSON.stringify({ type: 4, member: { user: { id: U1 } }, data: { name: 'faction-add', options: [{ name: 'faction', value: 'red', focused: true }] } });
  const ts = String(Date.now()), sig = crypto.sign(null, Buffer.from(ts + raw), privateKey).toString('hex');
  const ac = await (await worker.fetch(new Request('https://stage.example/api/discord', { method: 'POST', headers: { 'x-signature-timestamp': ts, 'x-signature-ed25519': sig }, body: raw }), env)).json();
  assert.deepEqual(ac.data.choices, [{ name: 'Red Wolves', value: id }]);
});

test('base alerts go to the faction channel and ping the faction; rename and delete clean up', async () => {
  const env = mkEnv();
  await slash(env, U1, 'usernamelink', { gamertag: 'Alice' });
  await admin(env, 'POST', '/api/admin/factions', { name: 'Red Wolves', leader: 'Alice', members: 'Bob', flagData: FLAG });
  const id = (await factionsList(env))[0].id;
  const noChan = await admin(env, 'POST', '/api/admin/factions', { name: 'Blue Bears', leader: 'Zed', members: 'Yan', flagData: FLAG, createDiscordAccess: false });
  assert.equal(noChan.status, 200);
  const bears = (await factionsList(env)).find(f => f.name === 'Blue Bears');
  assert.equal((await admin(env, 'POST', '/api/admin/base-pings', { name: 'Bear Den', factionId: bears.id, x: 100, z: 100, radius: 100 })).status, 400, 'no channel and no faction channel is refused');
  const bp = await admin(env, 'POST', '/api/admin/base-pings', { name: 'Wolf Den', factionId: id, x: 1000, z: 1000, radius: 150 });
  assert.equal(bp.status, 200); assert.equal(bp.body.base.useFactionChannel, true); assert.equal(bp.body.base.channelId, 'C100');
  admText = adm(['Alice', 1010, 1010], ['Raider', 1020, 1000], ['Far', 5000, 5000]); calls = [];
  const pending = []; await worker.scheduled({ cron: '* * * * *' }, env, { waitUntil: p => pending.push(p) }); await Promise.allSettled(pending);
  const alerts = callsTo(/\/channels\/C100\/messages$/, 'POST').filter(c => /INTRUSION/.test(c.body.content));
  assert.equal(alerts.length, 1, 'only the raider triggers, not the owner or the far player');
  assert.match(alerts[0].body.content, /^<@&R100> 🚨/); assert.match(alerts[0].body.content, /Raider/); assert.deepEqual(alerts[0].body.allowed_mentions, { parse: [], roles: ['R100'] });
  // rename + delete
  calls = [];
  const ed = await admin(env, 'PUT', '/api/admin/factions/' + id, { name: 'Grey Wolves', leader: 'Alice', members: 'Bob', flagData: FLAG });
  assert.equal(ed.status, 200); assert.ok(callsTo(/\/channels\/C100$/, 'PATCH')[0].body.name === 'faction-grey-wolves'); assert.ok(callsTo(/roles\/R100$/, 'PATCH').length === 1);
  calls = [];
  assert.equal((await admin(env, 'DELETE', '/api/admin/factions/' + id)).status, 200);
  assert.equal(callsTo(/\/channels\/C100$/, 'DELETE').length, 1); assert.equal(callsTo(/roles\/R100$/, 'DELETE').length, 1);
});

