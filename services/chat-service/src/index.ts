import 'dotenv/config';
import http from 'http';
import express from 'express';
import cors from 'cors';
import { Server } from 'socket.io';
import { createAdapter } from '@socket.io/redis-adapter';
import { createClient } from 'redis';
import { connectMongo, pingMongo } from './db';
import { registerSocketHandlers } from './socketHandlers';
import messagesRouter from './routes/messages';
import { pingWorkspaceGateway } from './authz';
import { requestLogger } from './logger';
import { metricsHandler, metricsMiddleware } from './metrics';
import { optionalEnv, requireEnv } from './config';

const app = express();
app.set('trust proxy', 1);
const server = http.createServer(app);
const PORT = parseInt(process.env.PORT || '3002', 10);
const FRONTEND_URL = optionalEnv('FRONTEND_URL', 'http://localhost:5173');
const REDIS_URL = optionalEnv('REDIS_URL', 'redis://localhost:6379');
const API_GATEWAY_URL = optionalEnv('API_GATEWAY_URL', 'http://localhost:3000');
requireEnv('JWT_ACCESS_SECRET');
requireEnv('INTERNAL_SERVICE_TOKEN');

const redisPubClient = createClient({ url: REDIS_URL });
const redisSubClient = redisPubClient.duplicate();
const redisPresenceClient = redisPubClient.duplicate();
const redisRevocationClient = redisPubClient.duplicate();
for (const client of [redisPubClient, redisSubClient, redisPresenceClient, redisRevocationClient]) {
  client.on('error', (err) => console.error('[redis] connection error:', err.message));
}
let adapterInitialized = false;

// Socket.IO with CORS
const io = new Server(server, {
  cors: {
    origin: FRONTEND_URL,
    methods: ['GET', 'POST'],
    credentials: true,
  },
  pingTimeout: 60000,
  pingInterval: 25000,
});

app.use(requestLogger);
app.use(metricsMiddleware);
app.use(cors({ origin: FRONTEND_URL, credentials: true }));
app.use(express.json());

app.get('/health', async (_req, res) => {
  const checks: Record<string, string> = {};
  try { await pingMongo(); checks.mongodb = 'ok'; } catch { checks.mongodb = 'error'; }
  try { await pingWorkspaceGateway(); checks.workspace_api = 'ok'; } catch { checks.workspace_api = 'error'; }
  try { await redisPresenceClient.ping(); checks.redis = 'ok'; } catch { checks.redis = 'error'; }
  checks.redis_revocations = redisRevocationClient.isReady ? 'ok' : 'error';
  const healthy = Object.values(checks).every((check) => check === 'ok');
  res.status(healthy ? 200 : 503).json({
    status: healthy ? 'ok' : 'degraded',
    service: 'chat-service',
    checks,
    ts: new Date().toISOString(),
  });
});
app.get('/metrics', metricsHandler);

app.use(messagesRouter);

async function start() {
  try {
    await Promise.all(
      [redisPubClient, redisSubClient, redisPresenceClient, redisRevocationClient]
        .filter((client) => !client.isOpen)
        .map((client) => client.connect())
    );
    if (!adapterInitialized) {
      io.adapter(createAdapter(redisPubClient, redisSubClient));
      adapterInitialized = true;
    }
    await connectMongo();
    await registerSocketHandlers(io, redisPresenceClient, redisRevocationClient);

    server.listen(PORT, '0.0.0.0', () => {
      console.log(`[chat-service] Running on http://localhost:${PORT}`);
      console.log(`[chat-service] WebSocket ready`);
      console.log(`[chat-service] Workspace authorization via ${API_GATEWAY_URL}`);
    });
  } catch (err) {
    console.error('[chat-service] Failed to start:', err);
    setTimeout(() => {
      void start();
    }, 3000);
  }
}

start();
