import 'dotenv/config';
import crypto from 'crypto';
import express, { NextFunction, Request, Response } from 'express';
import cors from 'cors';
import helmet from 'helmet';
import jwt from 'jsonwebtoken';
import { z } from 'zod';
import { metricsHandler, metricsMiddleware } from './metrics';
import { initializeDatabase, pingDatabase, pool } from './db';
import { canAccessChannel, pingWorkspaceApi } from './authorization';
import { MAX_FILE_BYTES, presignSchema } from './fileSchemas';
import { matchesFileContentType } from './fileContentValidation';
import {
  createDownloadUrl,
  createUploadForm,
  deleteObject,
  FILE_UPLOAD_TTL_SECONDS,
  initializeBucket,
  pingStorage,
  readUploadedObject,
  verifyUploadedObject,
} from './storage';

const app = express();
app.set('trust proxy', 1);
const port = Number(process.env.PORT || 3003);
const jwtSecret = process.env.JWT_ACCESS_SECRET || '';
if (!jwtSecret) throw new Error('Missing required environment variable: JWT_ACCESS_SECRET');
if (!process.env.INTERNAL_SERVICE_TOKEN) {
  throw new Error('Missing required environment variable: INTERNAL_SERVICE_TOKEN');
}

declare global {
  namespace Express {
    interface Request {
      userId?: string;
    }
  }
}

function requireAuth(req: Request, res: Response, next: NextFunction): void {
  const authHeader = req.headers.authorization;
  if (!authHeader?.startsWith('Bearer ')) {
    res.status(401).json({ error: 'Missing or invalid Authorization header' });
    return;
  }

  try {
    const payload = jwt.verify(authHeader.slice(7), jwtSecret);
    if (typeof payload !== 'object' || typeof payload.userId !== 'string') {
      res.status(401).json({ error: 'Invalid access token' });
      return;
    }
    req.userId = payload.userId;
    next();
  } catch {
    res.status(401).json({ error: 'Invalid or expired access token' });
  }
}

app.use(helmet());
app.use(metricsMiddleware);
app.use(cors({
  origin: process.env.FRONTEND_URL || 'http://localhost:5173',
  credentials: true,
}));
app.use(express.json({ limit: '10kb' }));

app.get('/health', async (_req, res) => {
  const checks: Record<string, string> = {};
  try { await pingDatabase(); checks.postgres = 'ok'; } catch { checks.postgres = 'error'; }
  try { await pingStorage(); checks.object_storage = 'ok'; } catch { checks.object_storage = 'error'; }
  try { await pingWorkspaceApi(); checks.workspace_api = 'ok'; } catch { checks.workspace_api = 'error'; }
  const healthy = Object.values(checks).every((check) => check === 'ok');
  res.status(healthy ? 200 : 503).json({
    status: healthy ? 'ok' : 'degraded',
    service: 'file-service',
    checks,
    ts: new Date().toISOString(),
  });
});
app.get('/metrics', metricsHandler);

app.post('/files/presign', requireAuth, async (req: Request, res: Response): Promise<void> => {
  const parsed = presignSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: 'Validation failed', details: parsed.error.flatten() });
    return;
  }

  try {
    const allowed = await canAccessChannel(req.userId!, parsed.data.channelId, parsed.data.workspaceId);
    if (!allowed) {
      res.status(403).json({ error: 'Access denied' });
      return;
    }

    const fileId = crypto.randomUUID();
    const key = `${parsed.data.workspaceId}/${parsed.data.channelId}/${fileId}`;
    const form = await createUploadForm(key, parsed.data.contentType);
    await pool.query(
      `INSERT INTO file_service.file_objects
       (id, workspace_id, channel_id, owner_id, object_key, filename, content_type, size_bytes)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8)`,
      [
        fileId,
        parsed.data.workspaceId,
        parsed.data.channelId,
        req.userId,
        key,
        parsed.data.filename,
        parsed.data.contentType,
        parsed.data.sizeBytes,
      ]
    );

    res.status(201).json({
      fileId,
      upload: form,
      maxFileSizeBytes: MAX_FILE_BYTES,
      expiresInSeconds: FILE_UPLOAD_TTL_SECONDS,
    });
  } catch (err) {
    console.error('[files:presign]', err);
    res.status(502).json({ error: 'Unable to create upload URL' });
  }
});

app.post('/files/:id/complete', requireAuth, async (req: Request, res: Response): Promise<void> => {
  if (!z.string().uuid().safeParse(req.params.id).success) {
    res.status(400).json({ error: 'Invalid file ID' });
    return;
  }

  try {
    const { rows: [file] } = await pool.query(
      `SELECT id, workspace_id, channel_id, object_key, filename, content_type, size_bytes, status
       FROM file_service.file_objects WHERE id = $1 AND owner_id = $2`,
      [req.params.id, req.userId]
    );
    if (!file) {
      res.status(404).json({ error: 'File not found' });
      return;
    }
    if (file.status === 'ready') {
      res.status(200).json({ fileId: file.id, status: file.status });
      return;
    }

    const allowed = await canAccessChannel(req.userId!, file.channel_id, file.workspace_id);
    if (!allowed) {
      res.status(403).json({ error: 'Access denied' });
      return;
    }

    const object = await verifyUploadedObject(file.object_key);
    if (object.ContentLength !== Number(file.size_bytes) || object.ContentType !== file.content_type) {
      await deleteObject(file.object_key);
      await pool.query(
        `DELETE FROM file_service.file_objects
         WHERE id = $1 AND owner_id = $2 AND status = 'pending'`,
        [file.id, req.userId]
      );
      res.status(400).json({ error: 'Uploaded object does not match the declared metadata' });
      return;
    }

    const bytes = await readUploadedObject(file.object_key);
    if (!matchesFileContentType(bytes, file.content_type)) {
      await deleteObject(file.object_key);
      await pool.query(
        `DELETE FROM file_service.file_objects
         WHERE id = $1 AND owner_id = $2 AND status = 'pending'`,
        [file.id, req.userId]
      );
      res.status(400).json({ error: 'Uploaded file contents do not match an allowed file type' });
      return;
    }

    await pool.query(
      `UPDATE file_service.file_objects
       SET status = 'ready', updated_at = now()
       WHERE id = $1 AND owner_id = $2 AND status = 'pending'`,
      [file.id, req.userId]
    );
    res.status(200).json({ fileId: file.id, status: 'ready' });
  } catch (err) {
    console.error('[files:complete]', err);
    res.status(502).json({ error: 'Unable to verify uploaded file' });
  }
});

app.get('/files/:id/download', requireAuth, async (req: Request, res: Response): Promise<void> => {
  if (!z.string().uuid().safeParse(req.params.id).success) {
    res.status(400).json({ error: 'Invalid file ID' });
    return;
  }

  try {
    const { rows: [file] } = await pool.query(
      `SELECT workspace_id, channel_id, object_key, filename
       FROM file_service.file_objects
       WHERE id = $1 AND status = 'ready'`,
      [req.params.id]
    );
    if (!file) {
      res.status(404).json({ error: 'File not found' });
      return;
    }

    const allowed = await canAccessChannel(req.userId!, file.channel_id, file.workspace_id);
    if (!allowed) {
      res.status(403).json({ error: 'Access denied' });
      return;
    }

    const url = await createDownloadUrl(file.object_key, file.filename);
    res.json({ url, expiresInSeconds: 60 });
  } catch (err) {
    console.error('[files:download]', err);
    res.status(502).json({ error: 'Unable to create download URL' });
  }
});

async function start() {
  try {
    await initializeDatabase();
    await initializeBucket();
    app.listen(port, '0.0.0.0', () => {
      console.log(`[file-service] Running on http://localhost:${port}`);
    });
  } catch (err) {
    console.error('[file-service] Failed to start:', err);
    setTimeout(() => {
      void start();
    }, 5000);
  }
}

start();
