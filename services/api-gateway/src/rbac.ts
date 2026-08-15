import { Pool } from 'pg';

export type WorkspaceRole = 'admin' | 'member';

export async function getWorkspaceRole(pool: Pool, userId: string, workspaceId: string) {
  const { rows: [membership] } = await pool.query<{ role: WorkspaceRole }>(
    'SELECT role FROM memberships WHERE user_id = $1 AND workspace_id = $2',
    [userId, workspaceId]
  );

  return membership?.role ?? null;
}

export async function requireWorkspaceRole(
  pool: Pool,
  userId: string,
  workspaceId: string,
  allowedRoles: WorkspaceRole[]
) {
  const role = await getWorkspaceRole(pool, userId, workspaceId);
  return role && allowedRoles.includes(role) ? role : null;
}
