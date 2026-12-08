// Buying world events (loot / horde / gas) from Discord, staff handling, refunds, and the public price list.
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
const ADMIN = '100000000000000001', U1 = '111111111111111111', SECRET = 'test-session-secret-0123456789', EVENTS_CH = '777777777777777777';
const env = () => ({ db: makeDb(), DISCORD_PUBLIC_KEY: PUB, ADMIN_IDS: ADMIN, SESSION_SECRET: SECRET, DISCORD_BOT_TOKEN: 'bot', DISCORD_EVENTS_CHANNEL_ID: EVENTS_CH });
let posted = [];
globalThis.fetch = async (url, init = {}) => { posted.push({ url: String(url), body: init.body ? JSON.parse(init.body) : null }); return new Response('{}', { status: 200 }); };
async function slash(e, user, name, options = {}) {
  const raw = JSON.stringify({ type: 2, member: { user: { id: user, username: 'u' + user.slice(-1) } }, data: { name, options: Object.entries(options).map(([k, v]) => ({ name: k, value: v })) } });
  const ts = String(Date.now()), sig = crypto.sign(null, Buffer.from(ts + raw), privateKey).toString('hex');
  const res = await worker.fetch(new Request('https://stage.example/api/discord', { method: 'POST', headers: { 'x-signature-timestamp': ts, 'x-signature-ed25519': sig }, body: raw }), e);
  return (await res.json()).data;
}
const text = d => d.content || d.embeds?.map(x => x.title + '\n' + x.description).join('\n');
const cookie = id => { const p = Buffer.from(JSON.stringify({ id, exp: Date.now() + 1e7 })).toString('base64url'); return 's=' + p + '.' + crypto.createHmac('sha256', SECRET).update(p).digest('base64url'); };
const setConfig = (e, body) => worker.fetch(new Request('https://stage.example/api/admin/world-events/config', { method: 'PUT', headers: { cookie: cookie(ADMIN), 'content-type': 'application/json' }, body: JSON.stringify(body) }), e);
const CONFIG = { lootTiers: { standard: { enabled: true, price: 5000 }, military: { enabled: true, price: 15000 }, elite: { enabled: true, price: 40000 } }, horde: { prices: { 10: 2000, 20: 3500, 30: 5000, 45: 7000, 60: 9000 } }, gas: { prices: { 10: 2000, 20: 3500, 30: 5000, 45: 7000, 60: 9000 } } };
const money = async (e, who) => (await slash(e, ADMIN, 'balance', { user: who })).content;

test('players buy events in Discord, staff review them, rejected orders refund', async () => {
  const e = env(); await setConfig(e, CONFIG);
  const list = await slash(e, U1, 'events'); assert.ok(!list.flags, 'public'); assert.match(text(list), /Standard Supply Airdrop.*£5,000/s); assert.match(text(list), /10 min £2,000/);
  assert.match(text(await slash(e, U1, 'buyevent', { type: 'loot', tier: 'standard' })), /usernamelink/, 'must link first');
  await slash(e, U1, 'usernamelink', { gamertag: 'Alice' }); await slash(e, ADMIN, 'give', { user: U1, amount: 12000 });
  assert.match(text(await slash(e, U1, 'buyevent', { type: 'loot' })), /Pick a \*\*tier\*\*/);
  assert.match(text(await slash(e, U1, 'buyevent', { type: 'horde', zombies: 55, duration: 10 })), /Choose 10/, 'zombie count must be a multiple of 10');
  posted = [];
  const bought = await slash(e, U1, 'buyevent', { type: 'loot', tier: 'standard' });
  assert.ok(!bought.flags, 'a purchase is public'); assert.match(text(bought), /bought .*Standard Supply Airdrop.* £5,000.*AZ-[0-9A-F]{10}/s);
  const id = text(bought).match(/AZ-[0-9A-F]{10}/)[0];
  assert.ok(posted.some(p => p.url.endsWith(`/channels/${EVENTS_CH}/messages`) && p.body.content.includes(id)), 'staff channel notified');
  assert.match(await money(e, U1), /£7,000/);
  assert.match(text(await slash(e, U1, 'buyevent', { type: 'loot', tier: 'military' })), /already purchased this event type today/);
  assert.match(text(await slash(e, U1, 'buyevent', { type: 'horde', zombies: 200, duration: 60 })), /Not enough wallet funds/);
  const horde = await slash(e, U1, 'buyevent', { type: 'horde', zombies: 50, duration: 10 }); assert.match(text(horde), /Zombie Horde.*50 zombies.* £500/s);
  assert.match(text(await slash(e, U1, 'event-orders')), /Staff only/);
  const orders = await slash(e, ADMIN, 'event-orders'); assert.match(text(orders), new RegExp(id)); assert.match(text(orders), /Zombie Horde/);
  assert.match(text(await slash(e, U1, 'event-status', { order: id, status: 'Approved' })), /Staff only/);
  assert.match(text(await slash(e, ADMIN, 'event-status', { order: id, status: 'Deployed', notes: 'dropped at NWAF' })), /now \*\*Deployed\*\*/);
  assert.match(await money(e, U1), /£6,500/, 'deploying does not refund');
  const hid = text(horde).match(/AZ-[0-9A-F]{10}/)[0];
  assert.match(text(await slash(e, ADMIN, 'event-status', { order: hid, status: 'Rejected' })), /Rejected\*\* — the player was refunded/);
  assert.match(await money(e, U1), /£7,000/);
  assert.match(text(await slash(e, ADMIN, 'event-status', { order: hid, status: 'Approved' })), /already been refunded/);
  assert.match(text(await slash(e, ADMIN, 'event-status', { order: 'AZ-NOPE', status: 'Approved' })), /not found/i);
});
