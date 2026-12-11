import { Router, Request, Response } from 'express';
import jwt from 'jsonwebtoken';
import { getMessages } from '../db';
import { canAccessChannel } from '../authz';
import { requireEnv } from '../config';
import { decodeMessageCursor, encodeMessageCursor, parseMessageLimit } from '../messageCursor';

const router = Router();
const JWT_ACCESS_SECRET = requireEnv('JWT_ACCESS_SECRET');

// Auth middleware (inline for chat service)
function requireAuth(req: Request, res: Response, next: () => void): void {
  const token = req.headers.authorization?.replace('Bearer ', '');
  if (!token) { res.status(401).json({ error: 'Unauthorized' }); return; }
  try {
    const payload = jwt.verify(token, JWT_ACCESS_SECRET) as { userId: string };
    (req as Request & { userId: string }).userId = payload.userId;
    next();
  } catch {
    res.status(401).json({ error: 'Invalid token' });
  }
}

/**
 * GET /channels/:channelId/messages
 * Cursor-based pagination — returns messages older than the (createdAt, _id) cursor.
 * Better than offset: stays consistent when new messages arrive.
 */
router.get('/channels/:channelId/messages', requireAuth, async (req: Request, res: Response): Promise<void> => {
  const { channelId } = req.params;
  const limit = parseMessageLimit(req.query.limit);
  if (limit === null) {
    res.status(400).json({ error: 'Limit must be an integer between 1 and 100' });
    return;
  }

  const cursorParam = req.query.cursor;
  const cursor = cursorParam === undefined ? null : decodeMessageCursor(cursorParam);
  if (cursorParam !== undefined && !cursor) {
    res.status(400).json({ error: 'Invalid cursor' });
    return;
  }

  try {
    const allowed = await canAccessChannel((req as Request & { userId: string }).userId, channelId);
    if (!allowed) {
      res.status(403).json({ error: 'Access denied' });
      return;
    }

    const filter: Record<string, unknown> = { channelId };
    if (cursor) {
      filter.$or = [
        { createdAt: { $lt: cursor.createdAt } },
        { createdAt: cursor.createdAt, _id: { $lt: cursor.id } },
      ];
    }

    const messages = await getMessages()
      .find(filter)
      .sort({ createdAt: -1, _id: -1 })
      .limit(limit)
      .toArray();

    // Return in chronological order (oldest first)
    messages.reverse();

    const oldestMessage = messages[0];
    const nextCursor = messages.length === limit && oldestMessage._id
      ? encodeMessageCursor(oldestMessage.createdAt, oldestMessage._id)
      : null;

    res.json({ messages, nextCursor, hasMore: messages.length === limit });
  } catch (err) {
    console.error('[messages:history]', err);
    res.status(500).json({ error: 'Failed to fetch messages' });
  }
});

export default router;
