// Admin-only presence heatmap: every 5-minute PlayerList snapshot adds one count to the grid cell each player stands in.
// Stored per UK-agnostic UTC day as a sparse object so a long history stays small.
export const MAP_SIZE = 15360, GRID = 128, KEEP_DAYS = 30;
const day = t => new Date(t).toISOString().slice(0, 10);
export const cellOf = (x, z) => {
  if (!Number.isFinite(x) || !Number.isFinite(z) || x < 0 || z < 0 || x >= MAP_SIZE || z >= MAP_SIZE) return -1;
  return Math.floor(z / MAP_SIZE * GRID) * GRID + Math.floor(x / MAP_SIZE * GRID);
};
export async function addSnapshot(store, players, now = Date.now()) {
  const key = "d/" + day(now), cur = await store.get(key, { type: "json" }) || { cells: {}, snapshots: 0 };
  for (const p of players) { const c = cellOf(p.x, p.z); if (c >= 0) cur.cells[c] = (cur.cells[c] || 0) + 1; }
  cur.snapshots += 1; cur.updated = now;
  await store.setJSON(key, cur);
  const old = (await store.list({ prefix: "d/" })).blobs.map(b => b.key).sort().slice(0, -KEEP_DAYS);
  for (const k of old) await store.delete(k);
}
export async function loadHeatmap(store, days = 7, now = Date.now()) {
  days = Math.min(KEEP_DAYS, Math.max(1, Math.trunc(days) || 7));
  const cells = {}; let snapshots = 0, max = 0, daysWithData = 0;
  for (let i = 0; i < days; i++) {
    const d = await store.get("d/" + day(now - i * 864e5), { type: "json" }); if (!d) continue;
    daysWithData++; snapshots += d.snapshots || 0;
    for (const [c, n] of Object.entries(d.cells || {})) { cells[c] = (cells[c] || 0) + n; if (cells[c] > max) max = cells[c]; }
  }
  return { size: MAP_SIZE, grid: GRID, days, daysWithData, snapshots, max, cells: Object.entries(cells).map(([c, n]) => [Number(c), n]) };
}
