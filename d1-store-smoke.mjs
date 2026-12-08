import { D1Store } from '../src/lib/d1-store.js';
const rows = new Map();
const db = {
  prepare(sql) {
    let args = [];
    return {
      bind(...values) { args = values; return this; },
      async first() {
        const [store, key] = args;
        const row = rows.get(`${store}\0${key}`);
        if (sql.includes('SELECT value_json FROM')) return row ? { value_json: row.value_json } : null;
        if (sql.includes('SELECT value_json, revision')) return row ? { value_json: row.value_json, revision: row.revision } : null;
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
const store = new D1Store(db, 'wallet');
await store.setJSON('u/123', { balance: 50 });
if ((await store.get('u/123')).balance !== 50) throw new Error('JSON read/write failed');
const listed = await store.list({ prefix: 'u/' });
if (listed.blobs.length !== 1 || listed.blobs[0].key !== 'u/123') throw new Error('prefix listing failed');
const first = await store.getWithMetadata('u/123');
if (!first?.data || first.etag !== '1') throw new Error('metadata read failed');
const changed = await store.setJSON('u/123', { balance: 75 }, { onlyIfMatch: first.etag });
const stale = await store.setJSON('u/123', { balance: 100 }, { onlyIfMatch: first.etag });
if (!changed.modified || stale.modified || (await store.get('u/123')).balance !== 75) throw new Error('optimistic concurrency guard failed');
const created = await store.setJSON('once', { ok: true }, { onlyIfNew: true });
const duplicate = await store.setJSON('once', { ok: false }, { onlyIfNew: true });
if (!created.modified || duplicate.modified) throw new Error('create-only guard failed');
await store.delete('once');
if (await store.get('once') !== null) throw new Error('delete failed');
console.log('D1Store compatibility smoke tests passed');
