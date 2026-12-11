import { ObjectId } from 'mongodb';

export interface MessageCursor {
  createdAt: Date;
  id: ObjectId;
}

export function parseMessageLimit(value: unknown): number | null {
  if (value === undefined) return 30;
  if (typeof value !== 'string' || !/^\d+$/.test(value)) return null;
  const limit = Number(value);
  return Number.isInteger(limit) && limit >= 1 && limit <= 100 ? limit : null;
}

export function encodeMessageCursor(createdAt: Date, id: ObjectId): string {
  return Buffer.from(JSON.stringify({ createdAt: createdAt.toISOString(), id: id.toHexString() }))
    .toString('base64url');
}

export function decodeMessageCursor(value: unknown): MessageCursor | null {
  if (typeof value !== 'string' || value.length > 256 || !/^[A-Za-z0-9_-]+$/.test(value)) {
    return null;
  }

  try {
    const parsed: unknown = JSON.parse(Buffer.from(value, 'base64url').toString('utf8'));
    if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) return null;

    const cursor = parsed as { createdAt?: unknown; id?: unknown };
    if (typeof cursor.createdAt !== 'string' || typeof cursor.id !== 'string' || !ObjectId.isValid(cursor.id)) {
      return null;
    }

    const createdAt = new Date(cursor.createdAt);
    if (Number.isNaN(createdAt.getTime()) || createdAt.toISOString() !== cursor.createdAt) return null;
    return { createdAt, id: new ObjectId(cursor.id) };
  } catch {
    return null;
  }
}
