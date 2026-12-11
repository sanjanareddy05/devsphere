import { Server, Socket } from 'socket.io';
import jwt from 'jsonwebtoken';
import { ObjectId } from 'mongodb';
import { createClient } from 'redis';
import { getMessages, Message } from './db';
import { insertMessageIdempotently } from './messageIdempotency';
import {
  canAccessChannel,
  channelBelongsToWorkspace,
  getAuthorizedChannelUserIds,
  getUserWorkspaceIds,
} from './authz';
import { requireEnv } from './config';
import { isChannelPayload, isReactionPayload, isSendMessagePayload } from './socketValidation';

const JWT_ACCESS_SECRET = requireEnv('JWT_ACCESS_SECRET');

interface TokenPayload {
  userId: string;
  email: string;
  name?: string;
  exp?: number;
}

interface AuthSocket extends Socket {
  userId: string;
  userEmail: string;
  userName: string;
  tokenExpiresAt: number;
  workspaceIds: string[];
}

interface ChannelRevocationEvent {
  type: 'channel_member_removed';
  channelId: string;
  userId: string;
}

const PRESENCE_TTL_MS = 120_000;
const CHANNEL_REVOCATION_TOPIC = 'devsphere.channel-revocations';
const REGISTER_PRESENCE_SCRIPT = `
  redis.call('ZREMRANGEBYSCORE', KEYS[1], '-inf', ARGV[1])
  local count = redis.call('ZCARD', KEYS[1])
  redis.call('ZADD', KEYS[1], ARGV[2], ARGV[3])
  return count
`;
const REMOVE_PRESENCE_SCRIPT = `
  redis.call('ZREM', KEYS[1], ARGV[1])
  redis.call('ZREMRANGEBYSCORE', KEYS[1], '-inf', ARGV[2])
  local count = redis.call('ZCARD', KEYS[1])
  if count == 0 then redis.call('DEL', KEYS[1]) end
  return count
`;
const CLEANUP_PRESENCE_SCRIPT = `
  local before = redis.call('ZCARD', KEYS[1])
  redis.call('ZREMRANGEBYSCORE', KEYS[1], '-inf', ARGV[1])
  local after = redis.call('ZCARD', KEYS[1])
  if after == 0 then redis.call('DEL', KEYS[1]) end
  return { before, after }
`;

export async function registerSocketHandlers(
  io: Server,
  redis: ReturnType<typeof createClient>,
  revocationSubscriber: ReturnType<typeof createClient>
): Promise<void> {
  const cleanupTimer = setInterval(() => {
    void clearExpiredPresence(io, redis).catch((err) => {
      console.error('[socket] stale presence cleanup failed:', err);
    });
  }, 30_000);
  cleanupTimer.unref();
  const reconciliationTimer = setInterval(() => {
    void reconcileChannelMemberships(io).catch((err) => {
      console.error('[socket] channel authorization reconciliation failed:', err);
    });
  }, 30_000);
  reconciliationTimer.unref();
  redis.on('ready', () => {
    void restoreLocalPresence(io, redis).catch((err) => {
      console.error('[socket] presence restoration after Redis reconnect failed:', err);
    });
  });

  await revocationSubscriber.subscribe(CHANNEL_REVOCATION_TOPIC, (message) => {
    try {
      const event = JSON.parse(message) as Partial<ChannelRevocationEvent>;
      if (
        event.type !== 'channel_member_removed'
        || typeof event.channelId !== 'string'
        || typeof event.userId !== 'string'
      ) {
        console.error('[socket] invalid channel revocation event received');
        return;
      }
      evictChannelMember(io, event.channelId, event.userId);
    } catch (err) {
      console.error('[socket] failed to process channel revocation event:', err);
    }
  });

  // Auth middleware: verify JWT on connection
  io.use((socket: Socket, next) => {
    const token = socket.handshake.auth?.token || socket.handshake.headers?.authorization?.replace('Bearer ', '');
    if (!token) return next(new Error('Authentication token required'));

    try {
      const payload = jwt.verify(token, JWT_ACCESS_SECRET) as TokenPayload;
      if (
        typeof payload.userId !== 'string'
        || typeof payload.email !== 'string'
        || typeof payload.exp !== 'number'
      ) {
        return next(new Error('Invalid token payload'));
      }
      (socket as AuthSocket).userId = payload.userId;
      socket.data.userId = payload.userId;
      (socket as AuthSocket).userEmail = payload.email;
      (socket as AuthSocket).userName = payload.name || payload.email.split('@')[0];
      (socket as AuthSocket).tokenExpiresAt = payload.exp * 1000;
      next();
    } catch {
      next(new Error('Invalid or expired token'));
    }
  });

  io.on('connection', (rawSocket: Socket) => {
    void handleSocketConnection(io, rawSocket, redis).catch((err) => {
      console.error('[socket] connection setup failed:', err);
      rawSocket.disconnect(true);
    });
  });
}

async function restoreLocalPresence(
  io: Server,
  redis: ReturnType<typeof createClient>
): Promise<void> {
  for (const rawSocket of io.sockets.sockets.values()) {
    const socket = rawSocket as AuthSocket;
    if (!socket.connected || !Array.isArray(socket.workspaceIds)) continue;
    try {
      const previousPresenceCount = Number(await redis.eval(REGISTER_PRESENCE_SCRIPT, {
        keys: [`presence:${socket.userId}`],
        arguments: [
          String(Date.now()),
          String(Date.now() + PRESENCE_TTL_MS),
          socket.id,
        ],
      }));
      if (previousPresenceCount === 0) {
        for (const workspaceId of socket.workspaceIds) {
          io.to(`workspace:${workspaceId}`).emit('presence', {
            userId: socket.userId,
            status: 'online',
          });
        }
      }
    } catch (err) {
      console.error('[socket] presence restoration failed for socket:', socket.id, err);
    }
  }
}

export function evictChannelMember(io: Server, channelId: string, userId: string): void {
  const room = `channel:${channelId}`;
  for (const rawSocket of io.sockets.sockets.values()) {
    const socket = rawSocket as AuthSocket;
    if (socket.userId === userId && socket.rooms.has(room)) {
      void socket.leave(room);
    }
  }
}

async function checkSocketChannelAccess(
  socket: Socket,
  userId: string,
  channelId: string
): Promise<boolean | null> {
  try {
    return await canAccessChannel(userId, channelId);
  } catch (err) {
    console.error('[socket] channel authorization failed:', err);
    socket.emit('error', { message: 'Authorization service unavailable' });
    return null;
  }
}

async function emitToAuthorizedChannel(
  io: Server,
  channelId: string,
  event: string,
  payload: unknown,
  exceptSocketId?: string
): Promise<void> {
  const room = `channel:${channelId}`;
  try {
    const sockets = await io.in(room).fetchSockets();
    const userIds = Array.from(new Set(
      sockets
        .map((socket) => socket.data.userId)
        .filter((userId): userId is string => typeof userId === 'string')
    ));
    const authorizedUsers = new Set<string>();
    for (let offset = 0; offset < userIds.length; offset += 500) {
      const batch = await getAuthorizedChannelUserIds(channelId, userIds.slice(offset, offset + 500));
      for (const userId of batch) authorizedUsers.add(userId);
    }
    const authorizedSocketIds: string[] = [];

    for (const socket of sockets) {
      const userId = socket.data.userId;
      if (typeof userId !== 'string' || !authorizedUsers.has(userId)) {
        await io.in(socket.id).socketsLeave(room);
        continue;
      }
      if (socket.id !== exceptSocketId) authorizedSocketIds.push(socket.id);
    }

    if (authorizedSocketIds.length > 0) {
      io.to(authorizedSocketIds).emit(event, payload);
    }
  } catch (err) {
    console.error('[socket] channel broadcast authorization failed:', {
      channelId,
      event,
      error: err,
    });
  }
}

async function reconcileChannelMemberships(io: Server): Promise<void> {
  const memberships = new Map<string, { channelId: string; userId: string }>();
  for (const rawSocket of io.sockets.sockets.values()) {
    const socket = rawSocket as AuthSocket;
    for (const room of socket.rooms) {
      if (!room.startsWith('channel:')) continue;
      const channelId = room.slice('channel:'.length);
      const key = `${socket.userId}:${channelId}`;
      memberships.set(key, { channelId, userId: socket.userId });
    }
  }

  const checks = Array.from(memberships.values());
  for (let offset = 0; offset < checks.length; offset += 20) {
    await Promise.all(checks.slice(offset, offset + 20).map(async ({ channelId, userId }) => {
      try {
        if (!(await canAccessChannel(userId, channelId))) {
          evictChannelMember(io, channelId, userId);
        }
      } catch (err) {
        console.error('[socket] channel authorization reconciliation check failed:', {
          channelId,
          userId,
          error: err,
        });
      }
    }));
  }
}

async function handleSocketConnection(
  io: Server,
  rawSocket: Socket,
  redis: ReturnType<typeof createClient>
) {
    const socket = rawSocket as AuthSocket;
    const { userId, userName } = socket;
    const expiresIn = socket.tokenExpiresAt - Date.now();
    if (expiresIn <= 0) {
      socket.disconnect(true);
      return;
    }
    const expirationTimer = setTimeout(() => socket.disconnect(true), expiresIn);
    socket.use((_packet, next) => {
      if (Date.now() >= socket.tokenExpiresAt) {
        socket.disconnect(true);
        next(new Error('Authentication token expired'));
        return;
      }
      next();
    });

    try {
      socket.workspaceIds = await getUserWorkspaceIds(userId);
      await Promise.all(socket.workspaceIds.map((workspaceId) => socket.join(`workspace:${workspaceId}`)));
      if (!socket.connected || Date.now() >= socket.tokenExpiresAt) {
        clearTimeout(expirationTimer);
        socket.disconnect(true);
        return;
      }
      const now = Date.now();
      const previousPresenceCount = Number(await redis.eval(REGISTER_PRESENCE_SCRIPT, {
        keys: [`presence:${userId}`],
        arguments: [String(now), String(now + PRESENCE_TTL_MS), socket.id],
      }));
      if (previousPresenceCount === 0) {
        for (const workspaceId of socket.workspaceIds) {
          io.to(`workspace:${workspaceId}`).emit('presence', { userId, status: 'online' });
        }
      }
    } catch (err) {
      clearTimeout(expirationTimer);
      throw err;
    }

    const presenceHeartbeat = setInterval(() => {
      const now = Date.now();
      void redis.eval(REGISTER_PRESENCE_SCRIPT, {
        keys: [`presence:${userId}`],
        arguments: [String(now), String(now + PRESENCE_TTL_MS), socket.id],
      }).catch((err) => console.error('[socket] presence heartbeat failed:', err));
    }, PRESENCE_TTL_MS / 3);

    console.log(`[socket] connected: ${userId} (${socket.id})`);

    // ── JOIN CHANNEL ──────────────────────────────────────────────
    socket.on('join_channel', async (payload: unknown) => {
      if (!isChannelPayload(payload)) {
        socket.emit('error', { message: 'Invalid channel payload' });
        return;
      }
      const { channelId } = payload;
      const allowed = await checkSocketChannelAccess(socket, userId, channelId);
      if (allowed === null) return;
      if (!allowed) {
        socket.emit('error', { message: 'Access denied' });
        return;
      }
      try {
        await socket.join(`channel:${channelId}`);
        socket.emit('joined_channel', { channelId });
      } catch (err) {
        console.error('[socket] channel join failed:', err);
        socket.emit('error', { message: 'Unable to join channel' });
      }
    });

    socket.on('leave_channel', (payload: unknown) => {
      if (!isChannelPayload(payload)) {
        socket.emit('error', { message: 'Invalid channel payload' });
        return;
      }
      const { channelId } = payload;
      socket.leave(`channel:${channelId}`);
    });

    // ── SEND MESSAGE ──────────────────────────────────────────────
    socket.on('send_message', async (payload: unknown, ack: unknown) => {
      const acknowledge = (result: { ok: boolean; message?: Message; error?: string }) => {
        if (typeof ack === 'function') ack(result);
      };
      if (!isSendMessagePayload(payload)) {
        socket.emit('error', { message: 'Invalid message payload' });
        acknowledge({ ok: false, error: 'Invalid message payload' });
        return;
      }
      const { channelId, workspaceId, content, clientMessageId } = payload;
      let authorized: boolean;
      try {
        authorized = await canAccessChannel(userId, channelId)
          && await channelBelongsToWorkspace(channelId, workspaceId);
      } catch (err) {
        console.error('[socket] send_message authorization error:', err);
        socket.emit('error', { message: 'Authorization service unavailable' });
        acknowledge({ ok: false, error: 'Authorization service unavailable' });
        return;
      }
      if (!authorized) {
        socket.emit('error', { message: 'Access denied' });
        acknowledge({ ok: false, error: 'Access denied' });
        return;
      }

      const message: Message = {
        channelId,
        workspaceId,
        senderId: userId,
        senderName: userName,
        clientMessageId,
        content: content.trim().slice(0, 4000), // max 4KB per message
        createdAt: new Date(),
      };

      try {
        const collection = getMessages();
        const saved = await insertMessageIdempotently(
          async () => {
            const result = await collection.insertOne(message);
            return { ...message, _id: result.insertedId };
          },
          () => collection.findOne({ senderId: userId, clientMessageId }),
          message
        );

        // Broadcast to all clients in the channel (including sender for confirmation)
        await emitToAuthorizedChannel(io, channelId, 'message:new', saved);
        acknowledge({ ok: true, message: saved });
      } catch (err) {
        console.error('[socket] send_message error:', err);
        const errorMessage = err instanceof Error && err.message === 'Message idempotency key conflict'
          ? err.message
          : 'Failed to send message';
        socket.emit('error', { message: errorMessage });
        acknowledge({ ok: false, error: errorMessage });
      }
    });

    // ── TYPING ───────────────────────────────────────────────────
    socket.on('typing', async (payload: unknown) => {
      if (!isChannelPayload(payload)) {
        socket.emit('error', { message: 'Invalid channel payload' });
        return;
      }
      const { channelId } = payload;
      const allowed = await checkSocketChannelAccess(socket, userId, channelId);
      if (allowed === null) return;
      if (!allowed) {
        socket.emit('error', { message: 'Access denied' });
        return;
      }
      await emitToAuthorizedChannel(io, channelId, 'typing', { userId, userName, channelId }, socket.id);
    });

    // ── STOP TYPING ──────────────────────────────────────────────
    socket.on('stop_typing', async (payload: unknown) => {
      if (!isChannelPayload(payload)) {
        socket.emit('error', { message: 'Invalid channel payload' });
        return;
      }
      const { channelId } = payload;
      const allowed = await checkSocketChannelAccess(socket, userId, channelId);
      if (allowed === null) return;
      if (!allowed) {
        socket.emit('error', { message: 'Access denied' });
        return;
      }
      await emitToAuthorizedChannel(io, channelId, 'stop_typing', { userId, channelId }, socket.id);
    });

    // ── REACTION ─────────────────────────────────────────────────
    socket.on('add_reaction', async (payload: unknown) => {
      if (!isReactionPayload(payload)) {
        socket.emit('error', { message: 'Invalid reaction payload' });
        return;
      }
      const { messageId, channelId, emoji } = payload;
      try {
        if (!(await canAccessChannel(userId, channelId))) {
          socket.emit('error', { message: 'Access denied' });
          return;
        }
        const key = `reactions.${emoji}`;
        const result = await getMessages().updateOne(
          { _id: new ObjectId(messageId), channelId },
          { $addToSet: { [key]: userId } }
        );
        if (result.matchedCount === 1) {
          await emitToAuthorizedChannel(io, channelId, 'reaction:updated', { messageId, emoji, userId });
        } else {
          socket.emit('error', { message: 'Message not found in channel' });
        }
      } catch (err) {
        console.error('[socket] add_reaction error:', err);
        socket.emit('error', { message: 'Failed to add reaction' });
      }
    });

    // ── DISCONNECT ────────────────────────────────────────────────
    socket.on('disconnect', () => {
      clearTimeout(expirationTimer);
      clearInterval(presenceHeartbeat);
      console.log(`[socket] disconnected: ${userId} (${socket.id})`);
      const now = Date.now();
      void redis.eval(REMOVE_PRESENCE_SCRIPT, {
        keys: [`presence:${userId}`],
        arguments: [socket.id, String(now)],
      }).then((activeSockets) => {
        if (Number(activeSockets) === 0) {
          for (const workspaceId of socket.workspaceIds) {
            io.to(`workspace:${workspaceId}`).emit('presence', { userId, status: 'offline' });
          }
        }
      }).catch((err) => console.error('[socket] presence cleanup failed:', err));
    });
}

async function clearExpiredPresence(
  io: Server,
  redis: ReturnType<typeof createClient>
): Promise<void> {
  const now = Date.now();
  for await (const key of redis.scanIterator({ MATCH: 'presence:*', COUNT: 100 })) {
    const result = await redis.eval(CLEANUP_PRESENCE_SCRIPT, {
      keys: [key],
      arguments: [String(now)],
    });
    if (!Array.isArray(result) || Number(result[0]) === 0 || Number(result[1]) !== 0) continue;

    const userId = key.slice('presence:'.length);
    const workspaceIds = await getUserWorkspaceIds(userId);
    for (const workspaceId of workspaceIds) {
      io.to(`workspace:${workspaceId}`).emit('presence', { userId, status: 'offline' });
    }
  }
}
