// Shared by the API (validation + overview) and the cron job (behaviour). Pure functions, no I/O.
export const FEED_DEFAULTS = {
  killfeed: { mode: 'immediate', intervalMinutes: 5 },
  hitfeed: { mode: 'immediate', intervalMinutes: 5 },
  online: { mode: 'immediate', intervalMinutes: 1 }
};
export const GROUP_INTERVALS = [1, 5, 10, 15, 30, 60];
export const ONLINE_INTERVALS = [1, 2, 5, 10, 15];

export function validateFeedSetting(feature, body) {
  const def = FEED_DEFAULTS[feature];
  if (!def) return { error: 'That feed has no timing options.' };
  const intervalMinutes = Number(body.intervalMinutes ?? def.intervalMinutes);
  if (feature === 'online') {
    if (!ONLINE_INTERVALS.includes(intervalMinutes)) return { error: `Online list refresh must be one of ${ONLINE_INTERVALS.join(', ')} minutes.` };
    return { value: { mode: 'immediate', intervalMinutes } };
  }
  const mode = body.mode ?? def.mode;
  if (!['immediate', 'grouped'].includes(mode)) return { error: 'Mode must be immediate or grouped.' };
  if (!GROUP_INTERVALS.includes(intervalMinutes)) return { error: `Summary interval must be one of ${GROUP_INTERVALS.join(', ')} minutes.` };
  return { value: { mode, intervalMinutes } };
}

// Rows from feed_settings -> { killfeed: {mode, intervalMinutes}, ... } with defaults filled in.
export function resolveFeedSettings(rows) {
  const out = Object.fromEntries(Object.entries(FEED_DEFAULTS).map(([k, v]) => [k, { ...v }]));
  for (const r of rows || []) if (out[r.feature]) out[r.feature] = { mode: r.mode, intervalMinutes: r.interval_minutes };
  return out;
}
