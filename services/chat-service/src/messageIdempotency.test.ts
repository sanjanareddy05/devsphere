import assert from 'node:assert/strict';
import test from 'node:test';
import { ObjectId } from 'mongodb';
import { Message } from './db';
import { insertMessageIdempotently } from './messageIdempotency';

function duplicateKeyError(): Error & { code: number } {
  return Object.assign(new Error('duplicate key'), { code: 11000 });
}

const message: Message = {
  channelId: 'channel-1',
  workspaceId: 'workspace-1',
  senderId: 'user-1',
  senderName: 'Member',
  clientMessageId: 'client-message-1',
  content: 'hello',
  createdAt: new Date('2026-12-09T01:02:03.004Z'),
};

test('message retries resolve to the original stored document', async () => {
  const stored = { ...message, _id: new ObjectId('0123456789abcdef01234567') };
  const result = await insertMessageIdempotently(
    async () => { throw duplicateKeyError(); },
    async () => stored,
    message
  );

  assert.equal(result, stored);
});

test('reusing a message idempotency key with different content conflicts', async () => {
  await assert.rejects(
    insertMessageIdempotently(
      async () => { throw duplicateKeyError(); },
      async () => ({ ...message, content: 'different message' }),
      message
    ),
    /Message idempotency key conflict/
  );
});
