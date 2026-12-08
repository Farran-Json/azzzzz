
// Platform sign-in. Diagnostic version.
// Keeps the platform session separate from legacy AuthenticZ player sessions.
import { b64u, fromB64u } from './crypto.js';

const enc = new TextEncoder();

const hmac = (secret, usage) =>
  crypto.subtle.importKey(
    'raw',
    enc.encode(secret),
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    [usage]
  );

export const cookieOf = (request, name) =>
  (request.headers.get('cookie') || '')
    .match(new RegExp(`(?:^|; )${name}=([^;]+)`))?.[1] || '';

export const setCookie = (name, value, age) =>
  `${name}=${value}; Path=/; HttpOnly; Secure; SameSite=Lax; Max-Age=${age}`;

export async function signSession(secret, session) {
  const payload = b64u(enc.encode(JSON.stringify(session)));
  return `${payload}.${b64u(
    await crypto.subtle.sign(
      'HMAC',
      await hmac(secret, 'sign'),
      enc.encode('platform.' + payload)
    )
  )}`;
}

export async function readSession(request, secret) {
  if (!secret) return null;

  const [payload, sig] = cookieOf(request, 'p').split('.');
  if (!payload || !sig) return null;

  try {
    if (!(await crypto.subtle.verify(
      'HMAC',
      await hmac(secret, 'verify'),
      fromB64u(sig),
      enc.encode('platform.' + payload)
    ))) return null;

    const s = JSON.parse(
      new TextDecoder().decode(fromB64u(payload))
    );

    return /^\d{17,20}$/.test(String(s.id)) &&
      Number(s.exp) > Date.now()
      ? { id: String(s.id), name: String(s.name || '') }
      : null;
  } catch {
    return null;
  }
}

export const redirect = (location, ...cookies) => {
  const h = new Headers({
    location,
    'cache-control': 'no-store'
  });

  cookies.forEach(c => h.append('set-cookie', c));
  return new Response(null, { status: 302, headers: h });
};

function diagnosticFailure(reason) {
  console.error('[PLATFORM AUTH DIAGNOSTIC]', reason);
  return redirect('/platform?login=failed', setCookie('pos', '', 0));
}

export async function handleAuth(request, env, path) {
  const url = new URL(request.url);
  const cb = url.origin + '/api/platform/auth/callback';

  if (path === '/api/platform/auth/login') {
    if (
      !env.DISCORD_CLIENT_ID ||
      !env.DISCORD_CLIENT_SECRET ||
      !env.SESSION_SECRET
    ) {
      console.error('[PLATFORM AUTH DIAGNOSTIC] Missing Worker configuration');
      return Response.json(
        { error: 'Discord login is not configured on this Worker.' },
        { status: 503 }
      );
    }

    const state = b64u(crypto.getRandomValues(new Uint8Array(18)));

    const q = new URLSearchParams({
      client_id: env.DISCORD_CLIENT_ID,
      response_type: 'code',
      scope: 'identify',
      redirect_uri: cb,
      state
    });

    return redirect(
      'https://discord.com/oauth2/authorize?' + q,
      setCookie('pos', state, 600)
    );
  }

  if (path === '/api/platform/auth/callback') {
    const code = url.searchParams.get('code');
    const state = url.searchParams.get('state');
    const savedState = cookieOf(request, 'pos');

    if (!code) return diagnosticFailure('Callback did not contain an authorization code');
    if (!savedState) return diagnosticFailure('The pos state cookie was missing');
    if (savedState !== state) return diagnosticFailure('OAuth state did not match');

    let tokenResponse;
    try {
      const response = await fetch(
        'https://discord.com/api/oauth2/token',
        {
          method: 'POST',
          headers: {
            'content-type': 'application/x-www-form-urlencoded'
          },
          body: new URLSearchParams({
            client_id: env.DISCORD_CLIENT_ID,
            client_secret: env.DISCORD_CLIENT_SECRET,
            grant_type: 'authorization_code',
            code,
            redirect_uri: cb
          })
        }
      );

      tokenResponse = await response.json();

      if (!response.ok || !tokenResponse.access_token) {
        console.error(
          '[PLATFORM AUTH DIAGNOSTIC] Discord token exchange failed:',
          response.status,
          tokenResponse.error || 'unknown_error',
          tokenResponse.error_description || 'No description'
        );
        return diagnosticFailure('Discord token exchange failed');
      }
    } catch (error) {
      console.error(
        '[PLATFORM AUTH DIAGNOSTIC] Token request failed:',
        error?.message || 'Unknown network error'
      );
      return diagnosticFailure('Token request failed');
    }

    let me;
    try {
      const response = await fetch(
        'https://discord.com/api/users/@me',
        {
          headers: {
            authorization: 'Bearer ' + tokenResponse.access_token
          }
        }
      );

      me = await response.json();

      if (!response.ok || !me.id) {
        console.error(
          '[PLATFORM AUTH DIAGNOSTIC] Discord user lookup failed:',
          response.status,
          me.message || me.error || 'No user ID returned'
        );
        return diagnosticFailure('Discord user lookup failed');
      }
    } catch (error) {
      console.error(
        '[PLATFORM AUTH DIAGNOSTIC] User request failed:',
        error?.message || 'Unknown network error'
      );
      return diagnosticFailure('User request failed');
    }

    try {
      const value = await signSession(
        env.SESSION_SECRET,
        {
          id: me.id,
          name: me.global_name || me.username || '',
          exp: Date.now() + 14 * 864e5
        }
      );

      return redirect(
        '/platform',
        setCookie('p', value, 14 * 86400),
        setCookie('pos', '', 0)
      );
    } catch (error) {
      console.error(
        '[PLATFORM AUTH DIAGNOSTIC] Session signing failed:',
        error?.message || 'Unknown signing error'
      );
      return diagnosticFailure('Session signing failed');
    }
  }

  if (
    path === '/api/platform/auth/logout' &&
    request.method === 'POST'
  ) {
    return new Response(
      JSON.stringify({ ok: true }),
      {
        headers: {
          'content-type': 'application/json',
          'set-cookie': setCookie('p', '', 0)
        }
      }
    );
  }

  return null;
}
