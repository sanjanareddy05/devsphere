import assert from 'node:assert/strict';
import test from 'node:test';
import type { Server } from 'socket.io';

test('channel revocation evicts only matching local sockets from the channel room', async () => {
  process.env.JWT_ACCESS_SECRET ||= 'channel-revocation-test-secret';
  const { evictChannelMember } = await import('./socketHandlers');
  const revokedRoom = 'channel:private-1';
  const revokedSocket = {
    userId: 'user-1',
    rooms: new Set(['socket-1', revokedRoom, 'workspace:workspace-1']),
    leave(room: string) {
      this.rooms.delete(room);
    },
  };
  const unrelatedUserSocket = {
    userId: 'user-2',
    rooms: new Set(['socket-2', revokedRoom]),
    leave(room: string) {
      this.rooms.delete(room);
    },
  };
  const otherChannelSocket = {
    userId: 'user-1',
    rooms: new Set(['socket-3', 'channel:private-2']),
    leave(room: string) {
      this.rooms.delete(room);
    },
  };
  const io = {
    sockets: {
      sockets: new Map([
        ['socket-1', revokedSocket],
        ['socket-2', unrelatedUserSocket],
        ['socket-3', otherChannelSocket],
      ]),
    },
  } as unknown as Server;

  evictChannelMember(io, 'private-1', 'user-1');

  assert.equal(revokedSocket.rooms.has(revokedRoom), false);
  assert.equal(revokedSocket.rooms.has('workspace:workspace-1'), true);
  assert.equal(unrelatedUserSocket.rooms.has(revokedRoom), true);
  assert.equal(otherChannelSocket.rooms.has('channel:private-2'), true);
});
