import { Router, Request, Response, NextFunction } from 'express';
import crypto from 'crypto';
import { Pool } from 'pg';
import { z } from 'zod';

const channelAccessSchema = z.object({
  userId: z.string().uuid().optional(),
  channelId: z.string().uuid(),
  workspaceId: z.string().uuid().optional(),
}).strict();

const userWorkspacesSchema = z.object({
  userId: z.string().uuid(),
}).strict();

const channelUsersSchema = z.object({
  channelId: z.string().uuid(),
  userIds: z.array(z.string().uuid()).max(500),
}).strict();

function requireInternalService(req: Request, res: Response, next: NextFunction): void {
  const expected = process.env.INTERNAL_SERVICE_TOKEN;
  const provided = req.header('x-internal-service-token');
  if (!expected) {
    res.status(503).json({ error: 'Internal service authentication is not configured' });
    return;
  }
  if (!provided) {
    res.status(401).json({ error: 'Unauthorized' });
    return;
  }

  const expectedBuffer = Buffer.from(expected);
  const providedBuffer = Buffer.from(provided);
  if (
    expectedBuffer.length !== providedBuffer.length
    || !crypto.timingSafeEqual(expectedBuffer, providedBuffer)
  ) {
    res.status(401).json({ error: 'Unauthorized' });
    return;
  }
  next();
}

export function internalRouter(pool: Pool) {
  const router = Router();
  router.use(requireInternalService);

  router.post('/channel-access', async (req: Request, res: Response): Promise<void> => {
    const parsed = channelAccessSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: 'Validation failed', details: parsed.error.flatten() });
      return;
    }

    try {
      const { rows: [channel] } = await pool.query(
        `SELECT c.workspace_id, c.is_private,
                EXISTS (
                  SELECT 1 FROM memberships m
                  WHERE m.workspace_id = c.workspace_id AND m.user_id = $1
                ) AS is_workspace_member,
                EXISTS (
                  SELECT 1 FROM channel_memberships cm
                  WHERE cm.channel_id = c.id AND cm.user_id = $1
                ) AS is_channel_member
         FROM channels c
         WHERE c.id = $2`,
        [parsed.data.userId ?? null, parsed.data.channelId]
      );
      const channelBelongsToWorkspace = Boolean(channel)
        && (!parsed.data.workspaceId || channel.workspace_id === parsed.data.workspaceId);
      const canAccessChannel = channelBelongsToWorkspace
        && Boolean(parsed.data.userId)
        && Boolean(channel?.is_workspace_member)
        && (!channel?.is_private || Boolean(channel?.is_channel_member));

      res.json({ channelBelongsToWorkspace, canAccessChannel });
    } catch (err) {
      console.error('[internal:channel-access]', err);
      res.status(500).json({ error: 'Authorization lookup failed' });
    }
  });

  router.post('/user-workspaces', async (req: Request, res: Response): Promise<void> => {
    const parsed = userWorkspacesSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: 'Validation failed', details: parsed.error.flatten() });
      return;
    }

    try {
      const { rows } = await pool.query(
        'SELECT workspace_id FROM memberships WHERE user_id = $1',
        [parsed.data.userId]
      );
      res.json({ workspaceIds: rows.map((row) => row.workspace_id) });
    } catch (err) {
      console.error('[internal:user-workspaces]', err);
      res.status(500).json({ error: 'Workspace lookup failed' });
    }
  });

  router.post('/channel-authorized-users', async (req: Request, res: Response): Promise<void> => {
    const parsed = channelUsersSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: 'Validation failed', details: parsed.error.flatten() });
      return;
    }

    try {
      const { rows } = await pool.query(
        `WITH requested_users AS (
           SELECT DISTINCT unnest($2::uuid[]) AS user_id
         )
         SELECT requested_users.user_id
         FROM requested_users
         JOIN channels c ON c.id = $1
         JOIN memberships m
           ON m.workspace_id = c.workspace_id AND m.user_id = requested_users.user_id
         WHERE c.is_private = false
            OR EXISTS (
              SELECT 1 FROM channel_memberships cm
              WHERE cm.channel_id = c.id AND cm.user_id = requested_users.user_id
            )`,
        [parsed.data.channelId, parsed.data.userIds]
      );
      res.json({ userIds: rows.map((row) => row.user_id) });
    } catch (err) {
      console.error('[internal:channel-authorized-users]', err);
      res.status(500).json({ error: 'Channel authorization lookup failed' });
    }
  });

  return router;
}
