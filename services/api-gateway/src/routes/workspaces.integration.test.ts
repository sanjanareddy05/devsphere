import assert from 'node:assert/strict';
import test from 'node:test';
import type { AddressInfo } from 'node:net';
import crypto from 'node:crypto';
import jwt from 'jsonwebtoken';
import { Pool } from 'pg';

const testDatabaseUrl = process.env.TEST_DATABASE_URL;

test('invite acceptance is atomic, invitee-bound, and preserves existing roles', { skip: !testDatabaseUrl }, async (t) => {
  if (!testDatabaseUrl) return;
  process.env.JWT_ACCESS_SECRET ||= 'integration-test-access-secret';
  process.env.INTERNAL_SERVICE_TOKEN = 'integration-test-internal-secret';
  process.env.DATABASE_URL = testDatabaseUrl;

  const { workspaceRouter } = await import('./workspaces');
  const { internalRouter } = await import('./internal');
  const { initializeOutbox } = await import('../outbox');
  const pool = new Pool({
    connectionString: testDatabaseUrl,
    ssl: process.env.TEST_DATABASE_SSL === 'true',
  });
  await initializeOutbox(pool);
  const express = (await import('express')).default;
  const app = express();
  app.use(express.json());
  app.use('/internal', internalRouter(pool));
  const revocationEvents: Array<{ channelId: string; userId: string }> = [];
  app.use('/workspaces', workspaceRouter(pool, async (event) => {
    revocationEvents.push({ channelId: event.channelId, userId: event.userId });
  }));

  const server = app.listen(0);
  await new Promise<void>((resolve, reject) => {
    server.once('listening', resolve);
    server.once('error', reject);
  });
  const port = (server.address() as AddressInfo).port;
  const jwtSecret = process.env.JWT_ACCESS_SECRET || 'integration-test-access-secret';
  const testId = crypto.randomUUID();
  const inviterEmail = `invite-owner-${testId}@example.test`;
  const inviteeEmail = `invitee-${testId}@example.test`;
  const strangerEmail = `stranger-${testId}@example.test`;
  const inviteToken = crypto.randomBytes(24).toString('hex');
  let userIds: string[] = [];
  let workspaceId: string | undefined;

  t.after(async () => {
    await new Promise<void>((resolve) => server.close(() => resolve()));
    if (workspaceId) {
      await pool.query(
        `DELETE FROM api_gateway.outbox_events WHERE payload->>'workspaceId' = $1`,
        [workspaceId]
      );
    }
    if (workspaceId) await pool.query('DELETE FROM workspaces WHERE id = $1', [workspaceId]);
    if (userIds.length) await pool.query('DELETE FROM users WHERE id = ANY($1::uuid[])', [userIds]);
    await pool.end();
  });

  const { rows: users } = await pool.query(
    `INSERT INTO users (email, password_hash, name)
     VALUES ($1, 'unused-test-hash', 'Invite integration test owner'),
            ($2, 'unused-test-hash', 'Invite integration test member'),
            ($3, 'unused-test-hash', 'Invite integration test stranger')
     RETURNING id, email`,
    [inviterEmail, inviteeEmail, strangerEmail]
  );
  const inviter = users.find((user) => user.email === inviterEmail);
  const invitee = users.find((user) => user.email === inviteeEmail);
  const stranger = users.find((user) => user.email === strangerEmail);
  assert.ok(inviter && invitee && stranger);
  userIds = [inviter.id, invitee.id, stranger.id];

  const { rows: [workspace] } = await pool.query(
    `INSERT INTO workspaces (name, owner_id) VALUES ($1, $2) RETURNING id`,
    [`Invite race ${testId}`, inviter.id]
  );
  workspaceId = workspace.id;
  await pool.query(
    `INSERT INTO memberships (user_id, workspace_id, role)
     VALUES ($1, $3, 'admin'), ($2, $3, 'admin')`,
    [inviter.id, invitee.id, workspace.id]
  );
  await pool.query(
    `INSERT INTO invite_tokens (workspace_id, inviter_id, invitee_email, token, role, expires_at)
     VALUES ($1, $2, $3, $4, 'member', now() + interval '1 day')`,
    [workspace.id, inviter.id, inviteeEmail, inviteToken]
  );

  const request = (email: string) => fetch(`http://127.0.0.1:${port}/workspaces/accept-invite`, {
    method: 'POST',
    headers: {
      authorization: `Bearer ${jwt.sign({ userId: email === inviteeEmail ? invitee.id : stranger.id, email }, jwtSecret)}`,
      'content-type': 'application/json',
    },
    body: JSON.stringify({ token: inviteToken }),
  });

  assert.equal((await request(strangerEmail)).status, 403);
  const responses = await Promise.all([request(inviteeEmail), request(inviteeEmail)]);
  assert.deepEqual(responses.map((response) => response.status).sort(), [200, 409]);

  const { rows: [membership] } = await pool.query(
    'SELECT role FROM memberships WHERE user_id = $1 AND workspace_id = $2',
    [invitee.id, workspace.id]
  );
  assert.equal(membership.role, 'admin');
  const { rows: [invite] } = await pool.query(
    'SELECT used_at FROM invite_tokens WHERE token = $1',
    [inviteToken]
  );
  assert.ok(invite.used_at);

  const createInvite = await fetch(`http://127.0.0.1:${port}/workspaces/${workspace.id}/invite`, {
    method: 'POST',
    headers: {
      authorization: `Bearer ${jwt.sign({ userId: inviter.id, email: inviterEmail }, jwtSecret)}`,
      'content-type': 'application/json',
    },
    body: JSON.stringify({ email: `outbox-${testId}@example.test` }),
  });
  assert.equal(createInvite.status, 200);
  assert.equal((await createInvite.json() as { emailQueued: boolean }).emailQueued, true);
  const { rows: [outboxEvent] } = await pool.query(
    `SELECT status, event_type, payload
     FROM api_gateway.outbox_events
     WHERE payload->>'workspaceId' = $1`,
    [workspace.id]
  );
  assert.equal(outboxEvent.status, 'pending');
  assert.equal(outboxEvent.event_type, 'email');
  assert.ok(outboxEvent.payload.eventId);

  const { rows: [channel] } = await pool.query(
    `INSERT INTO channels (workspace_id, name, is_private)
     VALUES ($1, $2, true) RETURNING id`,
    [workspace.id, `private-${testId}`]
  );
  await pool.query(
    'INSERT INTO channel_memberships (channel_id, user_id) VALUES ($1, $2), ($1, $3)',
    [channel.id, invitee.id, inviter.id]
  );
  const removeMember = await fetch(
    `http://127.0.0.1:${port}/workspaces/${workspace.id}/channels/${channel.id}/members/${invitee.id}`,
    {
      method: 'DELETE',
      headers: {
        authorization: `Bearer ${jwt.sign({ userId: inviter.id, email: inviterEmail }, jwtSecret)}`,
      },
    }
  );
  assert.equal(removeMember.status, 200);
  assert.deepEqual(revocationEvents, [{ channelId: channel.id, userId: invitee.id }]);
  const { rowCount: remainingChannelMemberships } = await pool.query(
    'SELECT 1 FROM channel_memberships WHERE channel_id = $1 AND user_id = $2',
    [channel.id, invitee.id]
  );
  assert.equal(remainingChannelMemberships, 0);

  const authorizedUsers = await fetch(`http://127.0.0.1:${port}/internal/channel-authorized-users`, {
    method: 'POST',
    headers: {
      'x-internal-service-token': process.env.INTERNAL_SERVICE_TOKEN,
      'content-type': 'application/json',
    },
    body: JSON.stringify({ channelId: channel.id, userIds: [inviter.id, invitee.id] }),
  });
  assert.equal(authorizedUsers.status, 200);
  assert.deepEqual((await authorizedUsers.json() as { userIds: string[] }).userIds, [inviter.id]);
});
