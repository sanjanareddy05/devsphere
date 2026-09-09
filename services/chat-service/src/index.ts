import 'dotenv/config';
import http from 'http';
import express from 'express';
import cors from 'cors';
import { Server } from 'socket.io';
import { connectMongo, pingMongo } from './db';
import { registerSocketHandlers } from './socketHandlers';
import messagesRouter from './routes/messages';
import { requestLogger } from './logger';
import { metricsHandler, metricsMiddleware } from './metrics';
import { optionalEnv, requireEnv } from './config';

const app = express();
app.set('trust proxy', 1);
const server = http.createServer(app);
const PORT = parseInt(process.env.PORT || '3002', 10);
const FRONTEND_URL = optionalEnv('FRONTEND_URL', 'http://localhost:5173');
requireEnv('JWT_ACCESS_SECRET');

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
  try {
    await pingMongo();
    res.json({ status: 'ok', service: 'chat-service', checks: { mongodb: 'ok' }, ts: new Date().toISOString() });
  } catch {
    res.status(503).json({ status: 'degraded', service: 'chat-service', checks: { mongodb: 'error' }, ts: new Date().toISOString() });
  }
});
app.get('/metrics', metricsHandler);

app.use(messagesRouter);

async function start() {
  try {
    await connectMongo();
    registerSocketHandlers(io);

    server.listen(PORT, '0.0.0.0', () => {
      console.log(`[chat-service] Running on http://localhost:${PORT}`);
      console.log(`[chat-service] WebSocket ready`);
    });
  } catch (err) {
    console.error('[chat-service] Failed to start:', err);
    setTimeout(() => {
      void start();
    }, 3000);
  }
}

start();
