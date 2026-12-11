import { Router, Request, Response } from 'express';
import type { PoolClient } from 'pg';
import bcrypt from 'bcrypt';
import { pool, query, queryOne } from '../db';
import { rateLimit } from 'express-rate-limit';
import {
  signAccessToken,
  signRefreshToken,
  verifyRefreshToken,
  hashToken,
  getRefreshExpiry,
} from '../tokens';
import { registerSchema, loginSchema } from '../schemas';
import { requireAuth } from '../middleware/requireAuth';
import { logAuditEvent } from '../audit';

const router = Router();
const SALT_ROUNDS = 10;
const loginLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  limit: 10,
  standardHeaders: true,
  legacyHeaders: false,
  message: { error: 'Too many login attempts. Please try again later.' },
});

interface User {
  id: string;
  email: string;
  password_hash: string;
  name: string;
  avatar_url: string | null;
  created_at: string;
}

function setCookieAndRespond(
  res: Response,
  accessToken: string,
  refreshToken: string,
  refreshExpiresAt: Date
) {
  const crossSiteCookie = process.env.COOKIE_SAME_SITE === 'none';
  res.cookie('refresh_token', refreshToken, {
    httpOnly: true,
    secure: process.env.NODE_ENV === 'production' || crossSiteCookie,
    sameSite: crossSiteCookie ? 'none' : 'strict',
    maxAge: Math.max(0, refreshExpiresAt.getTime() - Date.now()),
    path: '/auth',
  });
  return accessToken;
}

// POST /auth/register
router.post('/register', async (req: Request, res: Response): Promise<void> => {
  const parsed = registerSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: 'Validation failed', details: parsed.error.flatten() });
    return;
  }

  const { email, password, name } = parsed.data;

  let client: PoolClient | undefined;
  try {
    const password_hash = await bcrypt.hash(password, SALT_ROUNDS);
    client = await pool.connect();
    await client.query('BEGIN');
    const { rows: [user] } = await client.query<User>(
      'INSERT INTO users (email, password_hash, name) VALUES ($1, $2, $3) RETURNING id, email, name, avatar_url, created_at',
      [email, password_hash, name]
    );

    // Issue tokens
    const accessToken = signAccessToken({ userId: user.id, email: user.email, name: user.name });
    const refreshToken = signRefreshToken({ userId: user.id, email: user.email, name: user.name });
    const refreshExpiresAt = getRefreshExpiry(refreshToken);

    // Store hashed refresh token
    await client.query(
      'INSERT INTO refresh_tokens (user_id, token_hash, expires_at) VALUES ($1, $2, $3)',
      [user.id, hashToken(refreshToken), refreshExpiresAt]
    );
    await client.query('COMMIT');

    setCookieAndRespond(res, accessToken, refreshToken, refreshExpiresAt);
    await logAuditEvent({ action: 'user_registered', userId: user.id, target: user.email, metadata: { email: user.email } });
    res.status(201).json({ user: { id: user.id, email: user.email, name: user.name }, accessToken });
  } catch (err) {
    if (client) {
      try {
        await client.query('ROLLBACK');
      } catch (rollbackError) {
        console.error('[register] rollback failed', rollbackError);
      }
    }
    if (typeof err === 'object' && err !== null && 'code' in err && err.code === '23505') {
      res.status(409).json({ error: 'Email already registered' });
      return;
    }
    console.error('[register]', err);
    res.status(500).json({ error: 'Internal server error' });
  } finally {
    client?.release();
  }
});

// POST /auth/login
router.post('/login', loginLimiter, async (req: Request, res: Response): Promise<void> => {
  const parsed = loginSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: 'Validation failed', details: parsed.error.flatten() });
    return;
  }

  const { email, password } = parsed.data;

  try {
    const user = await queryOne<User>('SELECT * FROM users WHERE email = $1', [email]);
    if (!user) {
      res.status(401).json({ error: 'Invalid email or password' });
      return;
    }

    const valid = await bcrypt.compare(password, user.password_hash);
    if (!valid) {
      res.status(401).json({ error: 'Invalid email or password' });
      return;
    }

    const accessToken = signAccessToken({ userId: user.id, email: user.email, name: user.name });
    const refreshToken = signRefreshToken({ userId: user.id, email: user.email, name: user.name });
    const refreshExpiresAt = getRefreshExpiry(refreshToken);

    await query(
      'INSERT INTO refresh_tokens (user_id, token_hash, expires_at) VALUES ($1, $2, $3)',
      [user.id, hashToken(refreshToken), refreshExpiresAt]
    );

    setCookieAndRespond(res, accessToken, refreshToken, refreshExpiresAt);
    await logAuditEvent({ action: 'user_logged_in', userId: user.id, target: user.email, metadata: { email: user.email } });
    res.status(200).json({
      user: { id: user.id, email: user.email, name: user.name, avatar_url: user.avatar_url },
      accessToken,
    });
  } catch (err) {
    console.error('[login]', err);
    res.status(500).json({ error: 'Internal server error' });
  }
});

// POST /auth/refresh
router.post('/refresh', async (req: Request, res: Response): Promise<void> => {
  const token = req.cookies?.refresh_token;
  if (!token) {
    res.status(401).json({ error: 'No refresh token' });
    return;
  }

  let payload: ReturnType<typeof verifyRefreshToken>;
  try {
    payload = verifyRefreshToken(token);
  } catch {
    res.status(401).json({ error: 'Invalid refresh token' });
    return;
  }

  let client: PoolClient | undefined;
  try {
    client = await pool.connect();
    await client.query('BEGIN');
    const { rows: [stored] } = await client.query(
      `SELECT id, revoked, expires_at
       FROM refresh_tokens
       WHERE user_id = $1 AND token_hash = $2
       FOR UPDATE`,
      [payload.userId, hashToken(token)]
    );

    if (!stored || stored.revoked || new Date(stored.expires_at) <= new Date()) {
      await client.query('ROLLBACK');
      res.status(401).json({ error: 'Refresh token invalid or expired' });
      return;
    }

    const { rowCount } = await client.query(
      'UPDATE refresh_tokens SET revoked = true WHERE id = $1 AND revoked = false',
      [stored.id]
    );
    if (rowCount !== 1) {
      await client.query('ROLLBACK');
      res.status(401).json({ error: 'Refresh token invalid or expired' });
      return;
    }

    const newAccess = signAccessToken({ userId: payload.userId, email: payload.email, name: payload.name });
    const newRefresh = signRefreshToken({ userId: payload.userId, email: payload.email, name: payload.name });
    const refreshExpiresAt = getRefreshExpiry(newRefresh);
    await client.query(
      'INSERT INTO refresh_tokens (user_id, token_hash, expires_at) VALUES ($1, $2, $3)',
      [payload.userId, hashToken(newRefresh), refreshExpiresAt]
    );
    await client.query('COMMIT');

    setCookieAndRespond(res, newAccess, newRefresh, refreshExpiresAt);
    res.status(200).json({ accessToken: newAccess });
  } catch (err) {
    if (client) {
      try {
        await client.query('ROLLBACK');
      } catch (rollbackError) {
        console.error('[refresh] rollback failed', rollbackError);
      }
    }
    console.error('[refresh]', err);
    res.status(500).json({ error: 'Failed to rotate refresh token' });
  } finally {
    client?.release();
  }
});

// POST /auth/logout
router.post('/logout', async (req: Request, res: Response): Promise<void> => {
  const token = req.cookies?.refresh_token;
  let userId: string | undefined;
  if (token) {
    let payload: ReturnType<typeof verifyRefreshToken> | undefined;
    try {
      payload = verifyRefreshToken(token);
      userId = payload.userId;
    } catch {
      // Token is invalid; clear the cookie below.
    }

    if (payload) {
      try {
        await query(
          'UPDATE refresh_tokens SET revoked = true WHERE user_id = $1 AND token_hash = $2',
          [payload.userId, hashToken(token)]
        );
      } catch (err) {
        console.error('[logout] failed to revoke refresh token', err);
        res.clearCookie('refresh_token', { path: '/auth' });
        res.status(500).json({ error: 'Failed to revoke refresh token' });
        return;
      }
    }
  }

  res.clearCookie('refresh_token', { path: '/auth' });
  void logAuditEvent({ action: 'user_logged_out', userId, metadata: { source: 'auth' } });
  res.status(200).json({ message: 'Logged out successfully' });
});

// GET /auth/me
router.get('/me', requireAuth, async (req: Request, res: Response): Promise<void> => {
  try {
    const user = await queryOne<User>(
      'SELECT id, email, name, avatar_url, created_at FROM users WHERE id = $1',
      [req.userId]
    );
    if (!user) {
      res.status(404).json({ error: 'User not found' });
      return;
    }
    res.status(200).json({ user });
  } catch (err) {
    console.error('[me]', err);
    res.status(500).json({ error: 'Internal server error' });
  }
});

export default router;
