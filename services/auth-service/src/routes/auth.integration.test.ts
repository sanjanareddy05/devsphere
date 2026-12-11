import assert from 'node:assert/strict';
import test from 'node:test';
import type { AddressInfo } from 'node:net';
import crypto from 'node:crypto';

const testDatabaseUrl = process.env.TEST_DATABASE_URL;

test('concurrent refresh requests rotate a token at most once', { skip: !testDatabaseUrl }, async (t) => {
  if (!testDatabaseUrl) return;
  process.env.DATABASE_URL = testDatabaseUrl;
  process.env.DATABASE_SSL = process.env.TEST_DATABASE_SSL || 'false';
  process.env.JWT_ACCESS_SECRET ||= 'integration-test-access-secret';
  process.env.JWT_REFRESH_SECRET ||= 'integration-test-refresh-secret';

  const [{ pool }, { default: authRouter }, tokens, expressModule, cookieParserModule] = await Promise.all([
    import('../db'),
    import('./auth'),
    import('../tokens'),
    import('express'),
    import('cookie-parser'),
  ]);
  const express = expressModule.default;
  const app = express();
  app.use(express.json());
  app.use(cookieParserModule.default());
  app.use('/auth', authRouter);

  const server = app.listen(0);
  await new Promise<void>((resolve, reject) => {
    server.once('listening', resolve);
    server.once('error', reject);
  });
  const port = (server.address() as AddressInfo).port;
  const userEmail = `refresh-test-${crypto.randomUUID()}@example.test`;
  const registeredEmail = `register-test-${crypto.randomUUID()}@example.test`;
  let cleanupUserId: string | undefined;

  t.after(async () => {
    await new Promise<void>((resolve) => server.close(() => resolve()));
    if (cleanupUserId) await pool.query('DELETE FROM users WHERE id = $1', [cleanupUserId]);
    await pool.query('DELETE FROM users WHERE email = $1', [registeredEmail]);
    await pool.end();
  });

  const { rows: [user] } = await pool.query(
    `INSERT INTO users (email, password_hash, name)
     VALUES ($1, 'unused-test-hash', 'Refresh integration test')
     RETURNING id`,
    [userEmail]
  );
  const userId: string = user.id;
  cleanupUserId = userId;
  const refreshToken = tokens.signRefreshToken({ userId, email: userEmail });
  await pool.query(
    `INSERT INTO refresh_tokens (user_id, token_hash, expires_at)
     VALUES ($1, $2, $3)`,
    [userId, tokens.hashToken(refreshToken), tokens.getRefreshExpiry(refreshToken)]
  );

  const refresh = () => fetch(`http://127.0.0.1:${port}/auth/refresh`, {
    method: 'POST',
    headers: { cookie: `refresh_token=${refreshToken}` },
  });
  const responses = await Promise.all([refresh(), refresh()]);
  assert.deepEqual(responses.map((response) => response.status).sort(), [200, 401]);

  const register = () => fetch(`http://127.0.0.1:${port}/auth/register`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({
      email: registeredEmail,
      password: 'Integration-pass1',
      name: 'Concurrent Registration',
    }),
  });
  const registrationResponses = await Promise.all([register(), register()]);
  assert.deepEqual(
    registrationResponses.map((response) => response.status).sort(),
    [201, 409]
  );
});
