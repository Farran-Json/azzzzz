// Shared-bot Discord helpers. The bot token is a Worker secret; customers only supply guild/channel ids.
const API = 'https://discord.com/api/v10';
export async function dcall(env, method, path, body) {
  const res = await fetch(API + path, { method, headers: { authorization: 'Bot ' + (env.DISCORD_BOT_TOKEN || ''), 'content-type': 'application/json' }, body: body ? JSON.stringify(body) : undefined });
  let data = null; try { data = await res.json(); } catch { /* empty body */ }
  return { ok: res.ok, status: res.status, data, retryAfter: data?.retry_after };
}
export const isSnowflake = v => /^\d{17,20}$/.test(String(v || ''));
export const botInviteUrl = env => env.DISCORD_CLIENT_ID ? `https://discord.com/oauth2/authorize?client_id=${env.DISCORD_CLIENT_ID}&scope=bot&permissions=19456` : null; // view channel + send messages + embed links

// True when the signed-in Discord user owns the server or holds Administrator / Manage Server there.
// Checked through the bot, so a customer cannot point alerts at a server they do not manage.
export async function userManagesGuild(env, guildId, userId) {
  const g = await dcall(env, 'GET', `/guilds/${guildId}`);
  if (!g.ok) return { ok: false, reason: 'bot-not-in-guild' };
  if (g.data.owner_id === userId) return { ok: true, guild: g.data };
  const m = await dcall(env, 'GET', `/guilds/${guildId}/members/${userId}`);
  if (!m.ok) return { ok: false, reason: 'not-a-member' };
  const roles = new Map((g.data.roles || []).map(r => [r.id, BigInt(r.permissions || 0)]));
  let perms = roles.get(guildId) || 0n;
  for (const id of m.data.roles || []) perms |= roles.get(id) || 0n;
  return (perms & 0x8n) || (perms & 0x20n) ? { ok: true, guild: g.data } : { ok: false, reason: 'no-permission' };
}
export async function verifyChannel(env, channelId, guildId) {
  if (!isSnowflake(channelId)) return { ok: false, error: 'That is not a valid Discord channel id.' };
  const c = await dcall(env, 'GET', `/channels/${channelId}`);
  if (!c.ok) return { ok: false, error: `Discord could not verify that channel (${c.status}). Make sure the bot can see it.` };
  if (c.data.guild_id !== guildId || ![0, 5].includes(c.data.type)) return { ok: false, error: 'Choose a text channel from your connected Discord server.' };
  return { ok: true, channel: c.data };
}
export async function listTextChannels(env, guildId) {
  const r = await dcall(env, 'GET', `/guilds/${guildId}/channels`);
  if (!r.ok) throw new Error(`Discord channel list failed (${r.status})`);
  return r.data.filter(c => [0, 5].includes(c.type)).sort((a, b) => a.position - b.position).map(c => ({ id: c.id, name: c.name }));
}
export const sendEmbed = (env, channelId, embed) => dcall(env, 'POST', `/channels/${channelId}/messages`, { embeds: [embed], allowed_mentions: { parse: [] } });
export const editEmbed = (env, channelId, messageId, embed) => dcall(env, 'PATCH', `/channels/${channelId}/messages/${messageId}`, { embeds: [embed], allowed_mentions: { parse: [] } });
