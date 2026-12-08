/**
 * Tenant-scope helpers. These helpers deliberately do not trust organisation
 * identifiers supplied by a browser request. Callers must pass an organisation
 * resolved from a verified session and membership lookup.
 */
export function requireOrganisationId(session) {
  const id = session?.organisationId;
  if (typeof id !== 'string' || !id.trim()) {
    const error = new Error('An authenticated organisation context is required');
    error.status = 401;
    throw error;
  }
  return id;
}

export async function requireMembership(db, userId, organisationId) {
  if (!userId || !organisationId) return null;
  return db.prepare(
    `SELECT m.organisation_id, m.user_id, m.role, o.status
       FROM organisation_members m
       JOIN organisations o ON o.id = m.organisation_id
      WHERE m.user_id = ? AND m.organisation_id = ? AND o.status = 'active'`
  ).bind(String(userId), String(organisationId)).first();
}

export function assertRole(membership, allowedRoles) {
  if (!membership || !allowedRoles.includes(membership.role)) {
    const error = new Error('Insufficient organisation permissions');
    error.status = 403;
    throw error;
  }
  return membership;
}
