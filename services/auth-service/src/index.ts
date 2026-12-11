import 'dotenv/config';
import express from 'express';
import cors from 'cors';
import cookieParser from 'cookie-parser';
import authRouter from './routes/auth';
import auditRouter from './routes/audit';
import { requestLogger } from './logger';
import { pool } from './db';
import { metricsHandler, metricsMiddleware } from './metrics';
import { optionalEnv } from './config';

const app = express();
app.set('trust proxy', 1);
const PORT = parseInt(process.env.PORT || '3001', 10);
const FRONTEND_URL = optionalEnv('FRONTEND_URL', 'http://localhost:5173');

// Middleware
app.use(cors({
  origin: FRONTEND_URL,
  credentials: true,
}));
app.use(requestLogger);
app.use(metricsMiddleware);
app.use(express.json({ limit: '10kb' }));
app.use(cookieParser());

// Health check
app.get('/health', async (_req, res) => {
  try {
    await pool.query('SELECT 1');
    res.json({ status: 'ok', service: 'auth-service', checks: { postgres: 'ok' }, ts: new Date().toISOString() });
  } catch {
    res.status(503).json({ status: 'degraded', service: 'auth-service', checks: { postgres: 'error' }, ts: new Date().toISOString() });
  }
});
app.get('/metrics', metricsHandler);

// Routes
app.use('/auth', authRouter);
app.use('/audit', auditRouter);

// Start
async function start() {
  try {
    // Verify DB connection
    await pool.query('SELECT 1');
    console.log('[auth-service] PostgreSQL connected ✓');

    app.listen(PORT, '0.0.0.0', () => {
      console.log(`[auth-service] Running on http://localhost:${PORT}`);
    });
  } catch (err) {
    console.error('[auth-service] Failed to connect to database:', err);
    setTimeout(() => {
      void start();
    }, 3000);
  }
}

start();
