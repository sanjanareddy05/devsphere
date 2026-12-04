
import { io, Socket } from 'socket.io-client';
import { socketBaseUrl } from '@/config';

let socket: Socket | null = null;

export function getSocket(token: string): Socket {
  if (socket) {
    socket.auth = { token };

    if (!socket.connected && !socket.active) {
      socket.connect();
    }

    return socket;
  }

  socket = io(
    import.meta.env.DEV
      ? window.location.origin
      : socketBaseUrl,
    {
      path: '/socket.io',
      auth: { token },
      autoConnect: true,
      reconnection: true,
      reconnectionAttempts: 5,
      reconnectionDelay: 1000,
      transports: ['polling', 'websocket'],
    }
  );

  socket.on('connect', () => {
    console.log('[socket] connected:', socket?.id);
  });

  socket.on('disconnect', (reason) => {
    console.log('[socket] disconnected:', reason);
  });

  socket.on('connect_error', (err) => {
    console.error('[socket] connection error:', err.message);
  });

  socket.on('error', (err) => {
    console.error('[socket] server error:', err);
  });

  socket.on('joined_channel', (data) => {
    console.log('[socket] joined channel:', data);
  });

  return socket;
}

export function disconnectSocket() {
  socket?.disconnect();
  socket = null;
}

export function getActiveSocket(): Socket | null {
  return socket;
}
