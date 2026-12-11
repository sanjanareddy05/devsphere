import assert from 'node:assert/strict';
import test from 'node:test';
import { isChannelPayload, isReactionPayload, isSendMessagePayload } from './socketValidation';

const channelId = 'd9428888-122b-4a2e-8b48-4f69e7c2d4d1';
const workspaceId = 'a9428888-122b-4a2e-8b48-4f69e7c2d4d1';

test('socket channel and message payload validators enforce identifiers and message bounds', () => {
  assert.equal(isChannelPayload({ channelId }), true);
  assert.equal(isChannelPayload({ channelId: '../private' }), false);
  const clientMessageId = 'b9428888-122b-4a2e-8b48-4f69e7c2d4d1';
  assert.equal(isSendMessagePayload({ channelId, workspaceId, clientMessageId, content: 'hello' }), true);
  assert.equal(isSendMessagePayload({ channelId, workspaceId, content: 'hello' }), false);
  assert.equal(isSendMessagePayload({ channelId, workspaceId, clientMessageId, content: '   ' }), false);
  assert.equal(isSendMessagePayload({ channelId, workspaceId, clientMessageId, content: 'x'.repeat(4001) }), false);
});

test('socket reaction payload validator accepts emoji and rejects unsafe keys', () => {
  assert.equal(isReactionPayload({ messageId: '0123456789abcdef01234567', channelId, emoji: '👍' }), true);
  assert.equal(isReactionPayload({ messageId: '0123456789abcdef01234567', channelId, emoji: 'a.b' }), false);
  assert.equal(isReactionPayload({ messageId: 'invalid', channelId, emoji: '👍' }), false);
});
