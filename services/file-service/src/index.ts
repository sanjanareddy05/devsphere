import 'dotenv/config';
import express from 'express';
import cors from 'cors';
import helmet from 'helmet';
import { metricsHandler, metricsMiddleware } from './metrics';

const app = express();
const port = Number(process.env.PORT || 3003);

app.use(helmet());
app.use(metricsMiddleware);
app.use(cors({ origin: process.env.FRONTEND_URL || 'http://localhost:5173', credentials: true }));
app.use(express.json({ limit: '1mb' }));

app.get('/health', (_req, res) => {
  res.json({ status: 'ok', service: 'file-service', ts: new Date().toISOString() });
});
app.get('/metrics', metricsHandler);

app.post('/files/presign', (_req, res) => {
  res.status(501).json({ error: 'File uploads are scaffolded for Phase 2; configure object storage before enabling.' });
});

app.listen(port, '0.0.0.0', () => {
  console.log(`[file-service] Running on http://localhost:${port}`);
});
