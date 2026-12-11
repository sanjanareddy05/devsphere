import { Router, Request, Response } from 'express';
import crypto from 'crypto';
import { Pool } from 'pg';
import { z } from 'zod';
import { requireAuth } from '../middleware/requireAuth';
import { logAuditEvent } from '../audit';
import { getWorkspaceRole, requireWorkspaceRole } from '../rbac';
import { EmailNotification, escapeHtml } from '../notifications';

export interface ChannelRevocationEvent {
  type: 'channel_member_removed';
  channelId: string;
  userId: string;
}

export function workspaceRouter(
  pool: Pool,
  publishChannelRevocation: (event: ChannelRevocationEvent) => Promise<void>
) {
  const router = Router();

  // All workspace routes require auth
  router.use(requireAuth);

  const createWorkspaceSchema = z.object({
    name: z.string().min(2).max(80),
  });

  const createChannelSchema = z.object({
    name: z.string().min(1).max(80).regex(/^[a-z0-9-_]+$/, 'Channel name must be lowercase letters, numbers, hyphens, or underscores'),
    description: z.string().max(200).optional(),
    is_private: z.boolean().optional().default(false),
  });

  const inviteSchema = z.object({
    email: z.string().email(),
    role: z.enum(['admin', 'member']).optional().default('member'),
  });

  const acceptInviteSchema = z.object({
    token: z.string().min(10),
  });

  const addChannelMemberSchema = z.object({
    userId: z.string().uuid(),
  });

  // POST /workspaces — create a new workspace
  router.post('/', async (req: Request, res: Response): Promise<void> => {
    const parsed = createWorkspaceSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: 'Validation failed', details: parsed.error.flatten() });
      return;
    }

    const client = await pool.connect();
    try {
      await client.query('BEGIN');

      // Create workspace + owner membership in a single transaction
      const { rows: [workspace] } = await client.query(
        `INSERT INTO workspaces (name, owner_id) VALUES ($1, $2)
         RETURNING id, name, owner_id, created_at`,
        [parsed.data.name, req.userId]
      );

      const workspaceWithRole = { ...workspace, role: 'admin' as const };

      await client.query(
        `INSERT INTO memberships (user_id, workspace_id, role) VALUES ($1, $2, 'admin')`,
        [req.userId, workspace.id]
      );

      // Create a default #general channel
      const { rows: [generalChannel] } = await client.query(
        `INSERT INTO channels (workspace_id, name, description) VALUES ($1, $2, $3)
         RETURNING id, name, description, is_private, created_at`,
        [workspace.id, 'general', 'General discussion']
      );

      await client.query('COMMIT');

      res.status(201).json({ workspace: workspaceWithRole, channels: [generalChannel] });
    } catch (err) {
      await client.query('ROLLBACK');
      console.error('[workspace:create]', err);
      res.status(500).json({ error: 'Failed to create workspace' });
    } finally {
      client.release();
    }
  });

  // GET /workspaces — list workspaces I'm a member of
  router.get('/', async (req: Request, res: Response): Promise<void> => {
    try {
      const { rows } = await pool.query(
        `SELECT w.id, w.name, w.owner_id, w.created_at, m.role
         FROM workspaces w
         JOIN memberships m ON m.workspace_id = w.id
         WHERE m.user_id = $1
         ORDER BY w.created_at ASC`,
        [req.userId]
      );
      res.json({ workspaces: rows });
    } catch (err) {
      console.error('[workspace:list]', err);
      res.status(500).json({ error: 'Failed to fetch workspaces' });
    }
  });

  // GET /workspaces/invites — pending invites for the current user
  router.get('/invites', async (req: Request, res: Response): Promise<void> => {
    try {
      const { rows } = await pool.query(
        `SELECT it.id, it.token, it.workspace_id, w.name AS workspace_name, it.role, it.expires_at, it.created_at
         FROM invite_tokens it
         JOIN workspaces w ON w.id = it.workspace_id
         WHERE lower(it.invitee_email) = lower($1)
           AND it.used_at IS NULL
           AND it.expires_at > now()
         ORDER BY it.created_at DESC`,
        [req.userEmail]
      );
      res.json({ invites: rows });
    } catch (err) {
      console.error('[workspace:invites]', err);
      res.status(500).json({ error: 'Failed to fetch invites' });
    }
  });

  // GET /workspaces/:id — workspace detail with member count
  router.get('/:id', async (req: Request, res: Response): Promise<void> => {
    try {
      const role = await getWorkspaceRole(pool, req.userId, req.params.id);
      if (!role) {
        res.status(403).json({ error: 'Access denied' });
        return;
      }

      const { rows: [workspace] } = await pool.query(
        `SELECT w.*, COUNT(m.id)::int as member_count
         FROM workspaces w
         JOIN memberships m ON m.workspace_id = w.id
         WHERE w.id = $1
         GROUP BY w.id`,
        [req.params.id]
      );
      res.json({ workspace: { ...workspace, role } });
    } catch (err) {
      console.error('[workspace:get]', err);
      res.status(500).json({ error: 'Internal server error' });
    }
  });

  // POST /workspaces/:id/invite — invite a user (admin only)
  router.post('/:id/invite', async (req: Request, res: Response): Promise<void> => {
    const parsed = inviteSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: 'Validation failed', details: parsed.error.flatten() });
      return;
    }

    try {
      const role = await requireWorkspaceRole(pool, req.userId, req.params.id, ['admin']);
      if (!role) {
        res.status(403).json({ error: 'Only workspace admins can invite members' });
        return;
      }

      const { rows: [workspace] } = await pool.query(
        `SELECT id, name FROM workspaces WHERE id = $1`,
        [req.params.id]
      );
      if (!workspace) {
        res.status(404).json({ error: 'Workspace not found' });
        return;
      }

      const token = crypto.randomBytes(24).toString('hex');
      const expiresAt = new Date(Date.now() + 1000 * 60 * 60 * 24 * 2).toISOString();
      const acceptUrl = `${process.env.APP_URL || 'http://localhost:5173'}/accept-invite?token=${token}`;
      const event: EmailNotification = {
        eventId: crypto.randomUUID(),
        type: 'email',
        recipient: parsed.data.email,
        subject: `You have been invited to ${workspace.name}`,
        text: `You have been invited to join ${workspace.name}. Accept your invite here: ${acceptUrl}`,
        html: `<p>You have been invited to join <strong>${escapeHtml(workspace.name)}</strong>.</p><p><a href="${escapeHtml(acceptUrl)}">Accept invite</a></p>`,
        workspaceId: workspace.id,
      };
      const client = await pool.connect();
      try {
        await client.query('BEGIN');
        await client.query(
          `INSERT INTO invite_tokens (workspace_id, inviter_id, invitee_email, token, role, expires_at)
           VALUES ($1, $2, $3, $4, $5, $6)`,
          [workspace.id, req.userId, parsed.data.email, token, parsed.data.role, expiresAt]
        );
        await client.query(
          `INSERT INTO api_gateway.outbox_events (id, event_type, payload, expires_at)
           VALUES ($1, 'email', $2::jsonb, $3)`,
          [event.eventId, JSON.stringify(event), expiresAt]
        );
        await client.query('COMMIT');
      } catch (err) {
        await client.query('ROLLBACK');
        throw err;
      } finally {
        client.release();
      }
      logAuditEvent({
        action: 'workspace_invite_created',
        userId: req.userId,
        workspaceId: workspace.id,
        target: parsed.data.email,
        metadata: { role: parsed.data.role, emailQueued: true },
      });

      res.status(200).json({
        message: 'Invite created',
        token,
        acceptUrl,
        workspaceName: workspace.name,
        email: parsed.data.email,
        emailQueued: true,
      });
    } catch (err) {
      console.error('[workspace:invite]', err);
      res.status(500).json({ error: 'Internal server error' });
    }
  });

  // POST /workspaces/accept-invite — accept invite token
  router.post('/accept-invite', async (req: Request, res: Response): Promise<void> => {
    const parsed = acceptInviteSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: 'Validation failed', details: parsed.error.flatten() });
      return;
    }

    let client: import('pg').PoolClient | undefined;
    try {
      client = await pool.connect();
      await client.query('BEGIN');
      const { rows: [invite] } = await client.query(
        `SELECT id, workspace_id, invitee_email, role, used_at, expires_at
         FROM invite_tokens
         WHERE token = $1
         FOR UPDATE`,
        [parsed.data.token]
      );
      if (!invite) {
        await client.query('ROLLBACK');
        res.status(404).json({ error: 'Invite token not found' });
        return;
      }
      if (invite.invitee_email.toLowerCase() !== req.userEmail.toLowerCase()) {
        await client.query('ROLLBACK');
        res.status(403).json({ error: 'This invitation belongs to another user' });
        return;
      }
      if (invite.used_at) {
        await client.query('ROLLBACK');
        res.status(409).json({ error: 'Invite already used' });
        return;
      }
      if (new Date(invite.expires_at) < new Date()) {
        await client.query('ROLLBACK');
        res.status(410).json({ error: 'Invite expired' });
        return;
      }

      const { rowCount } = await client.query(
        `UPDATE invite_tokens SET used_at = now()
         WHERE id = $1 AND used_at IS NULL AND expires_at > now()`,
        [invite.id]
      );
      if (rowCount !== 1) {
        await client.query('ROLLBACK');
        res.status(409).json({ error: 'Invite already used or expired' });
        return;
      }

      await client.query(
        `INSERT INTO memberships (user_id, workspace_id, role)
         VALUES ($1, $2, $3)
         ON CONFLICT (user_id, workspace_id) DO NOTHING`,
        [req.userId, invite.workspace_id, invite.role]
      );
      await client.query('COMMIT');

      logAuditEvent({
        action: 'workspace_invite_accepted',
        userId: req.userId,
        workspaceId: invite.workspace_id,
        target: invite.invitee_email,
        metadata: { role: invite.role },
      });

      res.status(200).json({ message: 'Invite accepted', workspaceId: invite.workspace_id });
    } catch (err) {
      if (client) {
        try {
          await client.query('ROLLBACK');
        } catch (rollbackError) {
          console.error('[workspace:accept-invite] rollback failed', rollbackError);
        }
      }
      console.error('[workspace:accept-invite]', err);
      res.status(500).json({ error: 'Internal server error' });
    } finally {
      client?.release();
    }
  });

  // GET /workspaces/:id/members — list members
  router.get('/:id/members', async (req: Request, res: Response): Promise<void> => {
    try {
      const role = await getWorkspaceRole(pool, req.userId, req.params.id);
      if (!role) {
        res.status(403).json({ error: 'Access denied' });
        return;
      }

      const { rows } = await pool.query(
        `SELECT u.id, u.name, u.email, u.avatar_url, m.role, m.joined_at
         FROM memberships m
         JOIN users u ON u.id = m.user_id
         WHERE m.workspace_id = $1
         ORDER BY m.joined_at ASC`,
        [req.params.id]
      );
      res.json({ members: rows });
    } catch (err) {
      console.error('[workspace:members]', err);
      res.status(500).json({ error: 'Internal server error' });
    }
  });

  // POST /workspaces/:id/channels — create a channel
  router.post('/:id/channels', async (req: Request, res: Response): Promise<void> => {
    const parsed = createChannelSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: 'Validation failed', details: parsed.error.flatten() });
      return;
    }

    try {
      const role = await getWorkspaceRole(pool, req.userId, req.params.id);
      if (!role) {
        res.status(403).json({ error: 'Access denied' });
        return;
      }
      if (role !== 'admin' && parsed.data.is_private) {
        res.status(403).json({ error: 'Only admins can create private channels' });
        return;
      }

      const client = await pool.connect();
      let channel;
      try {
        await client.query('BEGIN');
        const { rows: [createdChannel] } = await client.query(
          `INSERT INTO channels (workspace_id, name, description, is_private)
           VALUES ($1, $2, $3, $4)
           RETURNING id, name, description, is_private, created_at`,
          [req.params.id, parsed.data.name, parsed.data.description ?? null, parsed.data.is_private]
        );
        channel = createdChannel;
        if (parsed.data.is_private) {
          await client.query(
            `INSERT INTO channel_memberships (channel_id, user_id) VALUES ($1, $2)`,
            [channel.id, req.userId]
          );
        }
        await client.query('COMMIT');
      } catch (err) {
        await client.query('ROLLBACK');
        throw err;
      } finally {
        client.release();
      }
      res.status(201).json({ channel });
    } catch (err: unknown) {
      const pg = err as { code?: string };
      if (pg.code === '23505') {
        res.status(409).json({ error: 'A channel with this name already exists' });
        return;
      }
      console.error('[channel:create]', err);
      res.status(500).json({ error: 'Failed to create channel' });
    }
  });

  // POST /workspaces/:id/channels/:channelId/members — add a workspace member to a private channel
  router.post('/:id/channels/:channelId/members', async (req: Request, res: Response): Promise<void> => {
    const parsed = addChannelMemberSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: 'Validation failed', details: parsed.error.flatten() });
      return;
    }

    try {
      const role = await requireWorkspaceRole(pool, req.userId, req.params.id, ['admin']);
      if (!role) {
        res.status(403).json({ error: 'Only workspace admins can manage private channel members' });
        return;
      }

      const { rows: [membership] } = await pool.query(
        `INSERT INTO channel_memberships (channel_id, user_id)
         SELECT c.id, m.user_id
         FROM channels c
         JOIN memberships m ON m.workspace_id = c.workspace_id
         WHERE c.id = $1 AND c.workspace_id = $2
           AND c.is_private = true AND m.user_id = $3
         ON CONFLICT (channel_id, user_id) DO UPDATE SET user_id = EXCLUDED.user_id
         RETURNING channel_id, user_id`,
        [req.params.channelId, req.params.id, parsed.data.userId]
      );
      if (!membership) {
        res.status(404).json({ error: 'Private channel or workspace member not found' });
        return;
      }

      res.status(200).json({ membership });
    } catch (err) {
      console.error('[channel:add-member]', err);
      res.status(500).json({ error: 'Failed to add channel member' });
    }
  });

  // DELETE /workspaces/:id/channels/:channelId/members/:userId — remove a private channel member
  router.delete('/:id/channels/:channelId/members/:userId', async (req: Request, res: Response): Promise<void> => {
    const parsed = addChannelMemberSchema.safeParse({ userId: req.params.userId });
    if (!parsed.success) {
      res.status(400).json({ error: 'Validation failed', details: parsed.error.flatten() });
      return;
    }

    try {
      const role = await requireWorkspaceRole(pool, req.userId, req.params.id, ['admin']);
      if (!role) {
        res.status(403).json({ error: 'Only workspace admins can manage private channel members' });
        return;
      }

      const { rows: [membership] } = await pool.query(
        `DELETE FROM channel_memberships cm
         USING channels c
         WHERE cm.channel_id = c.id
           AND c.id = $1 AND c.workspace_id = $2 AND c.is_private = true
           AND cm.user_id = $3
         RETURNING cm.channel_id, cm.user_id`,
        [req.params.channelId, req.params.id, parsed.data.userId]
      );
      if (!membership) {
        res.status(404).json({ error: 'Private channel membership not found' });
        return;
      }

      let revocationPublished = true;
      try {
        await publishChannelRevocation({
          type: 'channel_member_removed',
          channelId: membership.channel_id,
          userId: membership.user_id,
        });
      } catch (error) {
        revocationPublished = false;
        console.error('[channel:remove-member] revocation publish failed; reconciliation will retry', error);
      }

      logAuditEvent({
        action: 'channel_member_removed',
        userId: req.userId,
        workspaceId: req.params.id,
        target: membership.user_id,
        metadata: { channelId: membership.channel_id, revocationPublished },
      });
      res.status(200).json({ membership, revocationPublished });
    } catch (err) {
      console.error('[channel:remove-member]', err);
      res.status(500).json({ error: 'Failed to remove channel member' });
    }
  });

  // GET /workspaces/:id/channels — list channels
  router.get('/:id/channels', async (req: Request, res: Response): Promise<void> => {
    try {
      const role = await getWorkspaceRole(pool, req.userId, req.params.id);
      if (!role) {
        res.status(403).json({ error: 'Access denied' });
        return;
      }

      const { rows } = await pool.query(
        `SELECT id, name, description, is_private, created_at
         FROM channels c
         WHERE workspace_id = $1
           AND (
             c.is_private = false
             OR EXISTS (
               SELECT 1 FROM channel_memberships cm
               WHERE cm.channel_id = c.id AND cm.user_id = $2
             )
           )
         ORDER BY created_at ASC`,
        [req.params.id, req.userId]
      );
      res.json({ channels: rows });
    } catch (err) {
      console.error('[channel:list]', err);
      res.status(500).json({ error: 'Internal server error' });
    }
  });

  return router;
}
