// Nitrado access with a customer-supplied token. Tokens are never logged or returned to browsers.
const API = 'https://api.nitrado.net';
const GAME_DIR = { xbox: 'dayzxb', playstation: 'dayzps' };
async function call(token, path) {
  const r = await fetch(API + path, { headers: { Authorization: 'Bearer ' + token } });
  if (!r.ok) throw new Error(`Nitrado ${r.status} on ${path.split('?')[0].replace(/\/\d+/g, '/:id')}`);
  return r.json();
}
export async function findService(token, serviceId) {
  if (serviceId) return String(serviceId);
  const gs = (await call(token, '/services')).data.services.find(x => x.type === 'gameserver');
  if (!gs) throw new Error('No game server found on that Nitrado token');
  return String(gs.id);
}
export const admDirFor = (info, platform, override) => {
  if (override) return override.replace(/\/?$/, '/');
  const game = GAME_DIR[platform];
  if (!game) throw new Error('Set the ADM log folder for this server (it is not auto-detected for PC).');
  return `/games/${info.username}/noftp/${game}/config/`;
};
export async function fetchAdm({ token, serviceId, admDir, platform = 'xbox' }) {
  const sid = await findService(token, serviceId);
  const info = (await call(token, `/services/${sid}/gameservers`)).data.gameserver;
  const dir = admDirFor(info, platform, admDir);
  const entries = (await call(token, `/services/${sid}/gameservers/file_server/list?dir=${encodeURIComponent(dir)}`)).data.entries;
  const adms = entries.filter(f => /\.ADM$/i.test(f.name)).sort((a, b) => b.modified_at - a.modified_at);
  const q = info.query || {};
  const meta = { serviceId: sid, dir, serverName: q.server_name || '', status: info.status, players: q.player_current ?? null, max: q.player_max ?? info.slots ?? null, admFiles: adms.length };
  if (!adms.length) return { ...meta, name: null, modified: 0, text: '' };
  const dl = (await call(token, `/services/${sid}/gameservers/file_server/download?file=${encodeURIComponent(adms[0].path)}`)).data.token;
  const res = await fetch(dl.url, { headers: { Authorization: 'Bearer ' + token } });
  if (!res.ok) throw new Error(`Nitrado log download failed (${res.status})`);
  return { ...meta, name: adms[0].name, modified: (adms[0].modified_at || 0) * 1000, text: await res.text() };
}
