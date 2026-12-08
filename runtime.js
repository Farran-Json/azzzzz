import { AsyncLocalStorage } from 'node:async_hooks';
import { D1Store } from './d1-store.js';

const requestContext = new AsyncLocalStorage();
export const runWithEnv = (env, fn) => requestContext.run(env, fn);
export const currentEnv = () => requestContext.getStore() || {};
export const process = { env: new Proxy({}, { get(_target, key) { return currentEnv()[key] ?? ''; } }) };
export function getStore(name) {
  const env = currentEnv();
  const db = env.db || env.DB;
  if (!db) throw new Error('Cloudflare D1 binding `db` is missing.');
  return new D1Store(db, name);
}
