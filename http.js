export function json(data, status = 200, extraHeaders = {}) {
  return Response.json(data, {
    status,
    headers: { 'cache-control': 'no-store', 'x-content-type-options': 'nosniff', ...extraHeaders }
  });
}

export function methodNotAllowed(allowed) {
  return json({ error: 'Method not allowed' }, 405, { allow: allowed.join(', ') });
}
