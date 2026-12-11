import assert from 'node:assert/strict';
import test from 'node:test';
import jwt from 'jsonwebtoken';

test('refresh tokens carry unique JWT IDs', async () => {
  process.env.JWT_ACCESS_SECRET = 'test-access-secret';
  process.env.JWT_REFRESH_SECRET = 'test-refresh-secret';

  const { signRefreshToken, getRefreshExpiry } = await import('./tokens');
  const firstToken = signRefreshToken({ userId: 'user-1', email: 'user@example.com' });
  const secondToken = signRefreshToken({ userId: 'user-1', email: 'user@example.com' });
  const first = jwt.decode(firstToken) as jwt.JwtPayload;
  const second = jwt.decode(secondToken) as jwt.JwtPayload;

  assert.equal(typeof first.jti, 'string');
  assert.notEqual(first.jti, second.jti);
  assert.equal(getRefreshExpiry(firstToken).getTime(), first.exp! * 1000);
});
