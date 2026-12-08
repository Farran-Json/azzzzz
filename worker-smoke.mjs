import test from 'node:test';
import assert from 'node:assert/strict';
import worker from '../src/index.js';
import { webcrypto } from 'node:crypto';
globalThis.crypto ||= webcrypto;

const sessionSecret = 'test-session-secret';
async function signedCookie(id = '123456789012345678') {
  const payload = Buffer.from(JSON.stringify({ id, exp: Date.now() + 60000 })).toString('base64url');
  const key = await crypto.subtle.importKey('raw', new TextEncoder().encode(sessionSecret), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  const sig = Buffer.from(await crypto.subtle.sign('HMAC', key, new TextEncoder().encode(payload))).toString('base64url');
  return `s=${payload}.${sig}`;
}

const rows = new Map();
const db = {
  prepare(sql) {
    let args = [];
    return {
      bind(...values) { args = values; return this; },
      async first() {
        if (sql.startsWith('SELECT 1')) return { ok: 1 };
        const [store, key] = args;
        const row = rows.get(`${store}\0${key}`);
        if (sql.includes('SELECT value_json, revision')) return row ? { value_json: row.value_json, revision: row.revision } : null;
        if (sql.includes('SELECT value_json FROM')) return row ? { value_json: row.value_json } : null;
        return null;
      },
      async run() {
        if (sql.startsWith('INSERT OR IGNORE')) {
          const [store,key,value_json] = args, id = `${store}\0${key}`;
          if (rows.has(id)) return { meta: { changes: 0 } };
          rows.set(id,{value_json,revision:1}); return {meta:{changes:1}};
        }
        if (sql.startsWith('UPDATE az_kv')) {
          const [value_json,store,key,expected] = args, id = `${store}\0${key}`, row=rows.get(id);
          if (!row || String(row.revision)!==expected) return {meta:{changes:0}};
          rows.set(id,{value_json,revision:row.revision+1}); return {meta:{changes:1}};
        }
        if (sql.startsWith('INSERT INTO az_kv')) {
          const [store,key,value_json]=args,id=`${store}\0${key}`,row=rows.get(id);
          rows.set(id,{value_json,revision:row ? row.revision+1 : 1}); return {meta:{changes:1}};
        }
        if (sql.startsWith('DELETE FROM')) { const id=`${args[0]}\0${args[1]}`; const had=rows.delete(id); return {meta:{changes:had?1:0}}; }
        return {meta:{changes:0}};
      },
      async all() {
        const [store, length, prefix] = args;
        return {results:[...rows.keys()].filter(id=>id.startsWith(`${store}\0`)).map(id=>id.split('\0')[1]).filter(key=>key.slice(0,length)===prefix).sort().map(key=>({key}))};
      }
    };
  }
};

test('health endpoint accepts the existing lowercase D1 binding', async () => {
  const response = await worker.fetch(new Request('https://staging.example/api/health'), { db });
  assert.equal(response.status, 200);
  const body = await response.json();
  assert.equal(body.ok, true);
  assert.equal(body.database, 'connected');
});

test('health endpoint fails clearly when D1 is not bound', async () => {
  const response = await worker.fetch(new Request('https://staging.example/api/health'), {});
  assert.equal(response.status, 503);
  assert.match((await response.json()).error, /D1 binding/);
});

test('private V28 status API rejects visitors without a Discord session', async () => {
  const response = await worker.fetch(new Request('https://staging.example/api/status'), { db, SESSION_SECRET: sessionSecret });
  assert.equal(response.status, 401);
});

test('V28 status API is routed for a signed-in Discord session', async () => {
  const response = await worker.fetch(new Request('https://staging.example/api/status', { headers: { cookie: await signedCookie() } }), { db, SESSION_SECRET: sessionSecret });
  assert.equal(response.status, 200);
  const body = await response.json();
  assert.equal(body.version, 'v13');
  assert.deepEqual(body.you, { discordId: '123456789012345678', isAdmin: false });
});

test('private faction API uses the D1 compatibility store after login', async () => {
  const response = await worker.fetch(new Request('https://staging.example/api/factions', { headers: { cookie: await signedCookie() } }), { db, SESSION_SECRET: sessionSecret });
  assert.equal(response.status, 200);
  assert.deepEqual((await response.json()).factions, []);
});

test('world events API requires a signed-in Discord session', async () => {
  const denied = await worker.fetch(new Request('https://staging.example/api/world-events'), { db, SESSION_SECRET: sessionSecret });
  assert.equal(denied.status, 401);
  const response = await worker.fetch(new Request('https://staging.example/api/world-events', { headers: { cookie: await signedCookie() } }), { db, SESSION_SECRET: sessionSecret });
  assert.equal(response.status, 200);
  const body = await response.json();
  assert.equal(body.admin, false);
  assert.ok(body.config.lootTiers.length >= 3);
});

test('missing static asset binding returns a diagnostic instead of throwing', async () => {
  const response = await worker.fetch(new Request('https://staging.example/'), { db });
  assert.equal(response.status, 503);
  assert.match(await response.text(), /Static assets binding/);
});

test('Discord login starts an interactive OAuth flow and sets the state cookie', async () => {
  const response = await worker.fetch(new Request('https://staging.example/api/auth/login'), {
    db, DISCORD_CLIENT_ID: '123456789012345678', DISCORD_CLIENT_SECRET: 'test-secret', SESSION_SECRET: sessionSecret
  });
  assert.equal(response.status, 302);
  const location = new URL(response.headers.get('location'));
  assert.equal(location.hostname, 'discord.com');
  assert.equal(location.pathname, '/oauth2/authorize');
  assert.equal(location.searchParams.get('client_id'), '123456789012345678');
  assert.equal(location.searchParams.get('redirect_uri'), 'https://staging.example/api/auth/callback');
  assert.equal(location.searchParams.get('prompt'), null);
  assert.match(response.headers.get('set-cookie') || '', /os=/);
});

test('Discord callback rejects a missing or mismatched OAuth state safely', async () => {
  const response = await worker.fetch(new Request('https://staging.example/api/auth/callback?code=fake&state=wrong', {
    headers: { cookie: 'os=expected-state' }
  }), { db, DISCORD_CLIENT_ID: '123456789012345678', DISCORD_CLIENT_SECRET: 'test-secret', SESSION_SECRET: sessionSecret });
  assert.equal(response.status, 302);
  assert.match(response.headers.get('location') || '', /login=failed/);
});

test('Discord OAuth callback creates a verifiable signed session cookie', async () => {
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async (input, init = {}) => {
    const url = String(input);
    if (url.includes('/api/oauth2/token')) return new Response(JSON.stringify({ access_token: 'mock-access-token' }), { status: 200, headers: { 'content-type': 'application/json' } });
    if (url.includes('/api/users/@me/connections')) return new Response('[]', { status: 200, headers: { 'content-type': 'application/json' } });
    if (url.includes('/api/users/@me')) return new Response(JSON.stringify({ id: '987654321098765432', username: 'TestPlayer', global_name: 'Test Player' }), { status: 200, headers: { 'content-type': 'application/json' } });
    throw new Error(`Unexpected mocked fetch: ${url}`);
  };
  try {
    const response = await worker.fetch(new Request('https://staging.example/api/auth/callback?code=mock-code&state=state-123', {
      headers: { cookie: 'os=state-123' }
    }), { db, DISCORD_CLIENT_ID: '123456789012345678', DISCORD_CLIENT_SECRET: 'test-secret', SESSION_SECRET: sessionSecret, ADMIN_IDS: '' });
    assert.equal(response.status, 302);
    assert.equal(response.headers.get('location'), '/?tab=wallet');
    const cookies = response.headers.getSetCookie?.() || [response.headers.get('set-cookie') || ''];
    const sessionCookie = cookies.find(value => /^s=/.test(value));
    assert.ok(sessionCookie, 'session cookie should be issued after successful OAuth');
    const cookieValue = sessionCookie.match(/^s=([^;]+)/)?.[1];
    const check = await worker.fetch(new Request('https://staging.example/api/status', { headers: { cookie: `s=${cookieValue}` } }), { db, SESSION_SECRET: sessionSecret });
    assert.equal(check.status, 200, 'newly issued session must pass Worker signature validation');
  } finally {
    globalThis.fetch = originalFetch;
  }
});
