import assert from 'node:assert/strict';
import test from 'node:test';
import { ObjectId } from 'mongodb';
import { decodeMessageCursor, encodeMessageCursor, parseMessageLimit } from './messageCursor';

test('message cursors round-trip timestamp and object ID', () => {
  const createdAt = new Date('2026-12-09T01:02:03.004Z');
  const id = new ObjectId('0123456789abcdef01234567');

  const cursor = decodeMessageCursor(encodeMessageCursor(createdAt, id));

  assert.equal(cursor?.createdAt.toISOString(), createdAt.toISOString());
  assert.equal(cursor?.id.toHexString(), id.toHexString());
});

test('message cursor parsing rejects malformed and non-canonical cursors', () => {
  assert.equal(decodeMessageCursor('not-a-cursor'), null);
  assert.equal(decodeMessageCursor(Buffer.from('{"createdAt":"2026-12-09","id":"0123456789abcdef01234567"}').toString('base64url')), null);
});

test('message pagination limits default to 30 and reject out-of-range values', () => {
  assert.equal(parseMessageLimit(undefined), 30);
  assert.equal(parseMessageLimit('1'), 1);
  assert.equal(parseMessageLimit('100'), 100);
  assert.equal(parseMessageLimit('0'), null);
  assert.equal(parseMessageLimit('101'), null);
  assert.equal(parseMessageLimit('2.5'), null);
});
