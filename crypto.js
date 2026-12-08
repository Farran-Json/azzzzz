// AES-GCM envelope for provider credentials. The key comes from the CREDENTIAL_KEY Worker secret.
// The server id is bound in as additional data, so a ciphertext copied to another server will not decrypt.
const enc = new TextEncoder(), dec = new TextDecoder();
export const KEY_VERSION = 'v1';
export const b64u = bytes => btoa(String.fromCharCode(...new Uint8Array(bytes))).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
export const fromB64u = text => { const n = text.replace(/-/g, '+').replace(/_/g, '/'); return Uint8Array.from(atob(n + '='.repeat((4 - n.length % 4) % 4)), c => c.charCodeAt(0)); };

async function aesKey(secret) {
  if (!secret || String(secret).length < 32) throw new Error('CREDENTIAL_KEY must be set to a random secret of at least 32 characters');
  return crypto.subtle.importKey('raw', await crypto.subtle.digest('SHA-256', enc.encode('az-credentials:' + secret)), 'AES-GCM', false, ['encrypt', 'decrypt']);
}
export async function encryptSecret(secret, plaintext, serverId) {
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const ct = await crypto.subtle.encrypt({ name: 'AES-GCM', iv, additionalData: enc.encode(serverId) }, await aesKey(secret), enc.encode(plaintext));
  return `${KEY_VERSION}.${b64u(iv)}.${b64u(ct)}`;
}
export async function decryptSecret(secret, packed, serverId) {
  const [version, iv, ct] = String(packed).split('.');
  if (version !== KEY_VERSION || !iv || !ct) throw new Error('Unsupported credential format');
  const pt = await crypto.subtle.decrypt({ name: 'AES-GCM', iv: fromB64u(iv), additionalData: enc.encode(serverId) }, await aesKey(secret), fromB64u(ct));
  return dec.decode(pt);
}
