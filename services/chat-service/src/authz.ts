import { Pool } from 'pg';
import { optionalEnv } from './config';

const pool = new Pool({
  connectionString: optionalEnv('DATABASE_URL', 'postgresql://devsphere:devsphere@localhost:5432/devsphere'),
  ssl: process.env.DATABASE_SSL === 'true',
});

export async function canAccessChannel(userId: string, channelId: string) {
  const { rows: [membership] } = await pool.query(
    `SELECT 1
     FROM channels c
     JOIN memberships m ON m.workspace_id = c.workspace_id
     WHERE c.id = $1 AND m.user_id = $2
     LIMIT 1`,
    [channelId, userId]
  );

  return Boolean(membership);
}

export async function channelBelongsToWorkspace(channelId: string, workspaceId: string) {
  const { rows: [channel] } = await pool.query(
    'SELECT 1 FROM channels WHERE id = $1 AND workspace_id = $2 LIMIT 1',
    [channelId, workspaceId]
  );

  return Boolean(channel);
}
