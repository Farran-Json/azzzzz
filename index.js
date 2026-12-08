import { runWithEnv } from './lib/runtime.js';
import wallet from '../../netlify/functions/wallet.mjs';
import worldEvents from '../../netlify/functions/world-events.mjs';
import discord from '../../netlify/functions/discord.mjs';
import feed from '../../netlify/functions/feed.js';
import earn from '../../netlify/functions/earn.mjs';
import basePingMonitor from '../../netlify/functions/base-ping-monitor.mjs';
import buildMonitor from '../../netlify/functions/build-monitor.mjs';
import discordLiveReport from '../../netlify/functions/discord-live-report.mjs';
import discordReport from '../../netlify/functions/discord-report.mjs';
import { handlePlatform } from './platform/api.js';
import { runTenantJobs } from './platform/cron.js';

const noStore = { 'cache-control': 'no-store', 'x-robots-tag': 'noindex, nofollow' };
const json = (body, status = 200) => Response.json(body, { status, headers: noStore });
function cookie(request, name) {
  return (request.headers.get('cookie') || '').match(new RegExp(`(?:^|; )${name}=([^;]+)`))?.[1] || '';
}
function fromBase64Url(value) {
  const normal = value.replace(/-/g, '+').replace(/_/g, '/');
  const binary = atob(normal + '='.repeat((4 - normal.length % 4) % 4));
  return Uint8Array.from(binary, char => char.charCodeAt(0));
}
async function hasValidSession(request, secret) {
  if (!secret) return false;
  const [payload, signature] = cookie(request, 's').split('.');
  if (!payload || !signature) return false;
  try {
    const key = await crypto.subtle.importKey('raw', new TextEncoder().encode(secret), { name: 'HMAC', hash: 'SHA-256' }, false, ['verify']);
    const valid = await crypto.subtle.verify('HMAC', key, fromBase64Url(signature), new TextEncoder().encode(payload));
    if (!valid) return false;
    const session = JSON.parse(new TextDecoder().decode(fromBase64Url(payload)));
    return !!session.id && Number(session.exp) > Date.now();
  } catch { return false; }
}
const handlers = [
  { match: p => p === '/api/discord', run: discord },
  { match: p => p === '/api/feed', run: feed },
  { match: p => p === '/api/world-events' || p.startsWith('/api/world-events/') || p.startsWith('/api/admin/world-events/'), run: worldEvents },
  { match: p => p.startsWith('/api/'), run: wallet }
];

export default {
  async fetch(request, env, ctx) {
    const url = new URL(request.url);
    if (url.pathname === '/api/health') {
      const db = env.db || env.DB;
      if (!db) return json({ ok: false, error: 'D1 binding `db` is missing.' }, 503);
      try {
        await db.prepare('SELECT 1').first();
        return json({ ok: true, service: 'AuthenticZ platform (Cloudflare)', platform: { discordLogin: !!env.DISCORD_CLIENT_ID && !!env.DISCORD_CLIENT_SECRET, bot: !!env.DISCORD_BOT_TOKEN, credentialKey: String(env.CREDENTIAL_KEY || '').length >= 32 }, database: 'connected', apiHandlers: ['wallet', 'world-events', 'discord', 'nitrado-feed'], productionCutover: false });
      } catch (error) {
        return json({ ok: false, error: 'D1 query failed', detail: error.message }, 503);
      }
    }
    if (url.pathname === '/api/migration-readiness') {
      return json({
        status: 'application-api-port-in-progress',
        convertedHandlers: ['wallet', 'world-events', 'discord interactions', 'Nitrado feed', 'earnings cron', 'base-ping cron', 'Discord live-report cron', 'Discord summary cron'],
        database: 'D1 key/value compatibility store',
        outstanding: ['Netlify Blobs export/import and reconciliation', 'multi-tenant authentication and tenant-scoped V28 stores', 'Discord per-organisation guild/channel routing', 'R2 or alternative image storage for faction flags', 'end-to-end staging tests against real Discord and Nitrado credentials'],
        warning: 'Do not change production DNS until data migration and staging verification are complete.'
      });
    }
    // Multi-tenant platform: dashboard API, platform login, and public server pages.
    if (url.pathname.startsWith('/api/platform/') || url.pathname.startsWith('/api/public/')) {
      const response = await handlePlatform(request, env);
      if (response) return response;
    }
    if (/^\/s\/[a-z0-9-]{1,40}\/?$/.test(url.pathname) && env.ASSETS?.fetch) return env.ASSETS.fetch(new Request(new URL('/server', url), request));
       if ((url.pathname === '/platform' || url.pathname === '/platform/') && env.ASSETS?.fetch) return env.ASSETS.fetch(new Request(new URL('/platform.html', url), request));
    // These endpoints expose server-owned information. Require the signed Discord
    // session before the browser can retrieve any private workspace data.
    const privateRoute = url.pathname === '/api/feed' || url.pathname === '/api/top' ||
      url.pathname === '/api/bounties' || url.pathname === '/api/factions' ||
      url.pathname === '/api/status' || url.pathname === '/api/world-events' ||
      url.pathname.startsWith('/api/world-events/') || url.pathname.startsWith('/api/admin/');
    if (privateRoute && !(await hasValidSession(request, env.SESSION_SECRET))) {
      return json({ error: 'Sign in with Discord to access your private server workspace.' }, 401);
    }
    const route = handlers.find(item => item.match(url.pathname));
    if (route) {
      try {
        return await runWithEnv(env, () => route.run(request));
      } catch (error) {
        console.error('AuthenticZ API error', url.pathname, error);
        return json({ error: 'The request could not be completed.', detail: error.message }, 500);
      }
    }
    if (!env.ASSETS?.fetch) return new Response('Static assets binding ASSETS is missing.', { status: 503, headers: noStore });
    return env.ASSETS.fetch(request);
  },

  async scheduled(controller, env, ctx) {
    const cron = controller.cron;
    const jobs = [];
    if (cron === '*/10 * * * *') jobs.push(earn);
    if (cron === '* * * * *') { jobs.push(basePingMonitor, discordLiveReport, buildMonitor); ctx.waitUntil(runTenantJobs(env).catch(e => console.error('tenant jobs failed', e.message))); }
    if (cron === '*/30 * * * *') jobs.push(discordReport);
    const run = runWithEnv(env, async () => {
      const results = await Promise.allSettled(jobs.map(job => job()));
      for (const result of results) if (result.status === 'rejected') console.error('AuthenticZ scheduled job failed', result.reason);
    });
    ctx.waitUntil(run);
  }
};
