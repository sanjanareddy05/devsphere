import 'dotenv/config';
import express from 'express';
import cors from 'cors';
import helmet from 'helmet';
import { Pool } from 'pg';
import { createClient } from 'redis';
import { RedisStore } from 'rate-limit-redis';
import { rateLimit } from 'express-rate-limit';
import type { RequestHandler } from 'express';
import { workspaceRouter } from './routes/workspaces';
import { internalRouter } from './routes/internal';
import { requestLoggerMiddleware } from './logger';
import { requestLogger } from './middleware/requestLogger';
import { notFoundHandler, errorHandler } from './middleware/errorHandling';
import { metricsHandler, metricsMiddleware } from './metrics';
import { optionalEnv, requireEnv } from './config';
import { initializeOutbox, startOutboxDispatcher } from './outbox';

const app = express();
app.set('trust proxy', 1);
const PORT = parseInt(process.env.PORT || '3000', 10);
const DATABASE_URL = optionalEnv('DATABASE_URL', 'postgresql://devsphere:devsphere@localhost:5432/devsphere');
const REDIS_URL = optionalEnv('REDIS_URL', 'redis://localhost:6379');
const FRONTEND_URL = optionalEnv('FRONTEND_URL', 'http://localhost:5173');
requireEnv('JWT_ACCESS_SECRET');

// PostgreSQL
const pool = new Pool({ connectionString: DATABASE_URL, ssl: process.env.DATABASE_SSL === 'true' });

// Redis-backed rate limiting is initialized during startup so the gateway does
// not silently fall back to per-process memory limits in production.
const redisClient = createClient({ url: REDIS_URL });
redisClient.on('error', (err) => console.error('[redis] connection error:', err.message));
const CHANNEL_REVOCATION_TOPIC = 'devsphere.channel-revocations';

let rateLimiter: RequestHandler = (_req, _res, next) => next();

// Security middleware
app.use(helmet());
app.use(requestLoggerMiddleware);
app.use(requestLogger);
app.use(metricsMiddleware);
app.use(cors({
  origin: FRONTEND_URL,
  credentials: true,
}));
app.use(express.json({ limit: '10kb' }));

app.use((req, res, next) => rateLimiter(req, res, next));

// Health
app.get('/health', async (_req, res) => {
  const checks: Record<string, string> = { api: 'ok' };
  try {
    await pool.query('SELECT 1');
    checks.postgres = 'ok';
  } catch {
    checks.postgres = 'error';
  }
  try {
    await redisClient?.ping();
    checks.redis = 'ok';
  } catch {
    checks.redis = 'unavailable';
  }
  const healthy = checks.postgres === 'ok' && checks.redis === 'ok';
  res.status(healthy ? 200 : 503).json({
    status: healthy ? 'ok' : 'degraded',
    service: 'api-gateway',
    checks,
    ts: new Date().toISOString(),
  });
});
app.get('/metrics', metricsHandler);

// Routes
app.use('/workspaces', workspaceRouter(pool, async (event) => {
  await redisClient.publish(CHANNEL_REVOCATION_TOPIC, JSON.stringify(event));
}));
app.use('/internal', internalRouter(pool));

// 404
app.use(notFoundHandler);

// Error handler
app.use(errorHandler);

async function start() {
  try {
    await pool.query('SELECT 1');
    console.log('[api-gateway] PostgreSQL connected ✓');
    await initializeOutbox(pool);
    console.log('[api-gateway] Transactional outbox initialized ✓');

    await redisClient.connect();
    console.log('[api-gateway] Redis connected ✓');

    const redisStore = new RedisStore({
      sendCommand: async (...args: string[]) => redisClient.sendCommand(args),
    });

    rateLimiter = rateLimit({
      windowMs: 60 * 1000,
      max: 100,
      standardHeaders: true,
      legacyHeaders: false,
      message: { error: 'Too many requests, please slow down.' },
      store: redisStore,
    });

    startOutboxDispatcher(pool);
    app.listen(PORT, '0.0.0.0', () => {
      console.log(`[api-gateway] Running on http://localhost:${PORT}`);
    });
  } catch (err) {
    console.error('[api-gateway] Failed to start:', err);
    setTimeout(() => {
      void start();
    }, 3000);
  }
}

start();
