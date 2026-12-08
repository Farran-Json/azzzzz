// Signed Discord interactions against the real worker + real SQLite migrations: link, unlink, trader price lists.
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
const env = db => ({ db, DISCORD_PUBLIC_KEY: PUB, ADMIN_IDS: '' });
const U1 = '111111111111111111', U2 = '222222222222222222';
async function cmd(e, user, name, options = []) {
  const raw = JSON.stringify({ type: 2, member: { user: { id: user, username: 'user' + user.slice(-1) } }, data: { name, options: Object.entries(options).map(([k, v]) => ({ name: k, value: v })) } });
  const ts = String(Date.now());
  const sig = crypto.sign(null, Buffer.from(ts + raw), privateKey).toString('hex');
  const res = await worker.fetch(new Request('https://stage.example/api/discord', { method: 'POST', headers: { 'x-signature-timestamp': ts, 'x-signature-ed25519': sig }, body: raw }), e);
  assert.equal(res.status, 200); const body = await res.json(); return body.data;
}
const text = d => d.content || d.embeds?.map(x => x.title + '\n' + x.description).join('\n');

test('rejects unsigned requests', async () => {
  const res = await worker.fetch(new Request('https://stage.example/api/discord', { method: 'POST', body: '{"type":2}' }), env(makeDb()));
  assert.equal(res.status, 401);
});

test('players link, check, and unlink a gamertag entirely in Discord', async () => {
  const e = env(makeDb());
  assert.match(text(await cmd(e, U1, 'usernamelink')), /not linked yet/);
  assert.match(text(await cmd(e, U1, 'balance')), /usernamelink/);
  assert.match(text(await cmd(e, U1, 'usernamelink', { gamertag: 'Bad<>Tag' })), /doesn't look like a gamertag/);
  assert.match(text(await cmd(e, U1, 'usernamelink', { gamertag: 'Alice X' })), /linked \*\*Alice X\*\*/);
  assert.match(text(await cmd(e, U1, 'usernamelink')), /linked as \*\*Alice X\*\*.*£0/);
  const pub = await cmd(e, U1, 'balance'); assert.ok(!pub.flags, 'balance is public');
  assert.ok(!(await cmd(e, U1, 'usernamelink', { gamertag: 'Pub Check' })).flags, 'a successful link is public');
  await cmd(e, U1, 'usernameunlink', { gamertag: 'Pub Check' });
  assert.match(text(await cmd(e, U1, 'usernamelink', { gamertag: 'alice x' })), /already linked to you/);
  assert.match(text(await cmd(e, U2, 'usernamelink', { gamertag: 'ALICE X' })), /already linked to another Discord account/);
  assert.match(text(await cmd(e, U2, 'usernamelink', { gamertag: 'Bob' })), /linked/);
  assert.match(text(await cmd(e, U1, 'balance')), /£0/);
  for (const g of ['One', 'Two', 'Three']) await cmd(e, U1, 'usernamelink', { gamertag: g });
  assert.match(text(await cmd(e, U1, 'usernamelink', { gamertag: 'Four' })), /only link 3/);
  assert.match(text(await cmd(e, U1, 'usernameunlink', { gamertag: 'Two' })), /removed/);
  assert.match(text(await cmd(e, U2, 'usernamelink', { gamertag: 'Two' })), /linked/, 'a freed gamertag can be claimed again');
});

test('/traderprices and /tradesell show the right lists, categories and search', async () => {
  const e = env(makeDb());
  const prices = await cmd(e, U1, 'traderprices'); assert.ok(!prices.flags, 'price lists are public');
  assert.match(text(prices), /Explosives/); assert.doesNotMatch(text(prices), /Vehicle Parts/);
  assert.match(text(await cmd(e, U1, 'traderprices', { category: 'Explosives' })), /\*\*IED\*\* — £8,000/);
  assert.match(text(await cmd(e, U1, 'tradesell')), /Vehicle Parts/);
  assert.match(text(await cmd(e, U1, 'tradesell', { category: 'Existing Rates' })), /Bear Pelt\*\* — £1,500/);
  assert.match(text(await cmd(e, U1, 'tradesell', { search: 'pelt' })), /Wolf Pelt/);
  assert.match(text(await cmd(e, U1, 'traderprices', { search: 'zzzz' })), /No items matching/);
  const big = await cmd(e, U1, 'tradesell', { category: 'Weapons' }); assert.ok(text(big).length < 4096);
});
