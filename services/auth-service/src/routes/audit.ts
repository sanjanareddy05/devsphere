import { Router, Request, Response } from 'express';
import crypto from 'crypto';
import { z } from 'zod';
import { logAuditEvent } from '../audit';

const router = Router();
const auditEventSchema = z.object({
  action: z.string().min(1).max(100).regex(/^[a-zA-Z0-9_.-]+$/),
  workspaceId: z.string().uuid().optional(),
  target: z.string().max(500).optional(),
  metadata: z.record(z.unknown()).optional(),
}).strict();

function isAuthorizedService(token: string | undefined): boolean {
  const expected = process.env.AUDIT_SERVICE_TOKEN;
  if (!expected || !token) return false;
  const expectedBuffer = Buffer.from(expected);
  const tokenBuffer = Buffer.from(token);
  if (expectedBuffer.length !== tokenBuffer.length) return false;
  return crypto.timingSafeEqual(expectedBuffer, tokenBuffer);
}

router.post('/', async (req: Request, res: Response): Promise<void> => {
  if (!process.env.AUDIT_SERVICE_TOKEN) {
    res.status(503).json({ error: 'Audit ingestion is not configured' });
    return;
  }
  if (!isAuthorizedService(req.header('x-audit-service-token'))) {
    res.status(401).json({ error: 'Unauthorized' });
    return;
  }

  const parsed = auditEventSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: 'Validation failed', details: parsed.error.flatten() });
    return;
  }
  const actorId = req.header('x-audit-actor-id');
  if (actorId && !z.string().uuid().safeParse(actorId).success) {
    res.status(400).json({ error: 'Invalid audit actor' });
    return;
  }

  try {
    await logAuditEvent({ ...parsed.data, userId: actorId });
    res.status(202).json({ message: 'Audit recorded' });
  } catch (err) {
    console.warn('[audit:post] failed', err);
    res.status(500).json({ error: 'Failed to record audit' });
  }
});

export default router;
