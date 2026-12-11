
import { io, Socket } from 'socket.io-client';
import { socketBaseUrl } from '@/config';
import { refreshAccessToken } from '@/api/client';
import { subscribeToAuthMessages } from '@/authCoordination';

let socket: Socket | null = null;

subscribeToAuthMessages((message) => {
  if (message.type === 'logout') disconnectSocket();
});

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
      retries: 3,
      ackTimeout: 10000,
      transports: ['polling', 'websocket'],
    }
  );

  socket.on('connect', () => {
    console.log('[socket] connected:', socket?.id);
  });

  socket.on('disconnect', (reason) => {
    console.log('[socket] disconnected:', reason);
    if (reason === 'io server disconnect' && socket) {
      void refreshAccessToken().then((freshToken) => {
        if (!socket) return;
        socket.auth = { token: freshToken };
        socket.connect();
      }).catch((error) => {
        console.error('[socket] failed to refresh after disconnect:', error);
      });
    }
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
