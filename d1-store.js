/**
 * D1-backed compatibility store for the Netlify Blobs JSON key/value model.
 * Preserves store/key namespaces and supports the methods used by V28 handlers.
 */
export class D1Store {
  constructor(db, store) {
    if (!db || !store) throw new Error('D1 database and store name are required');
    this.db = db;
    this.store = String(store);
  }

  async get(key, options = {}) {
    const row = await this.db.prepare(
      'SELECT value_json FROM az_kv WHERE store = ? AND key = ?'
    ).bind(this.store, String(key)).first();
    if (!row) return null;
    if (options.type === 'text') return row.value_json;
    try { return JSON.parse(row.value_json); } catch { return row.value_json; }
  }

  async setJSON(key, value, options = {}) {
    const k = String(key);
    const json = JSON.stringify(value);
    if (json === undefined) throw new TypeError('D1Store cannot store undefined values');

    if (options.onlyIfNew) {
      const r = await this.db.prepare(
        'INSERT OR IGNORE INTO az_kv (store, key, value_json) VALUES (?, ?, ?)'
      ).bind(this.store, k, json).run();
      return { modified: (r.meta?.changes || 0) > 0 };
    }

    if (options.onlyIfMatch) {
      // Compare-and-swap in a single SQL statement; avoids a read/write race.
      const r = await this.db.prepare(
        'UPDATE az_kv SET value_json = ?, updated_at = unixepoch(), revision = revision + 1 WHERE store = ? AND key = ? AND CAST(revision AS TEXT) = ?'
      ).bind(json, this.store, k, String(options.onlyIfMatch)).run();
      return { modified: (r.meta?.changes || 0) > 0 };
    }

    await this.db.prepare(
      'INSERT INTO az_kv (store, key, value_json) VALUES (?, ?, ?) ON CONFLICT(store, key) DO UPDATE SET value_json = excluded.value_json, updated_at = unixepoch(), revision = az_kv.revision + 1'
    ).bind(this.store, k, json).run();
    return { modified: true };
  }

  async set(key, value) { return this.setJSON(key, value); }

  async delete(key) {
    await this.db.prepare('DELETE FROM az_kv WHERE store = ? AND key = ?')
      .bind(this.store, String(key)).run();
  }

  async list({ prefix = '' } = {}) {
    const p = String(prefix);
    const rows = await this.db.prepare(
      'SELECT key FROM az_kv WHERE store = ? AND substr(key, 1, ?) = ? ORDER BY key'
    ).bind(this.store, p.length, p).all();
    return { blobs: (rows.results || []).map(row => ({ key: row.key })) };
  }

  async getWithMetadata(key) {
    const row = await this.db.prepare(
      'SELECT value_json, revision FROM az_kv WHERE store = ? AND key = ?'
    ).bind(this.store, String(key)).first();
    if (!row) return null;
    let data;
    try { data = JSON.parse(row.value_json); } catch { data = row.value_json; }
    return { data, etag: String(row.revision) };
  }
}

export function getStore(env, name) { return new D1Store(env.DB, name); }
