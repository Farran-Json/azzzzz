import test from 'node:test';
import assert from 'node:assert/strict';
import { requireOrganisationId, assertRole } from '../src/lib/tenant.js';

test('organisation scope must come from a session context', () => {
  assert.equal(requireOrganisationId({ organisationId: 'org_123' }), 'org_123');
  assert.throws(() => requireOrganisationId({}), { status: 401 });
  assert.throws(() => requireOrganisationId({ organisationId: '  ' }), { status: 401 });
});

test('role checks fail closed and accept explicitly allowed roles', () => {
  assert.equal(assertRole({ role: 'owner' }, ['owner', 'admin']).role, 'owner');
  assert.throws(() => assertRole({ role: 'viewer' }, ['owner', 'admin']), { status: 403 });
  assert.throws(() => assertRole(null, ['owner']), { status: 403 });
});
