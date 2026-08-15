import assert from 'node:assert/strict';
import test from 'node:test';
import { requireWorkspaceRole } from './rbac';

test('requireWorkspaceRole returns role when user has an allowed role', async () => {
  const pool = {
    query: async () => ({ rows: [{ role: 'admin' }] }),
  };

  const role = await requireWorkspaceRole(pool as never, 'user-1', 'workspace-1', ['admin']);

  assert.equal(role, 'admin');
});

test('requireWorkspaceRole returns null when role is not allowed', async () => {
  const pool = {
    query: async () => ({ rows: [{ role: 'member' }] }),
  };

  const role = await requireWorkspaceRole(pool as never, 'user-1', 'workspace-1', ['admin']);

  assert.equal(role, null);
});
