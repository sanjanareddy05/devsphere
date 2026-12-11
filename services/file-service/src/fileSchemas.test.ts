import assert from 'node:assert/strict';
import test from 'node:test';
import { MAX_FILE_BYTES, presignSchema } from './fileSchemas';

const validUpload = {
  workspaceId: '4bf5122f-3445-4c53-8d35-4ee3eadd68f3',
  channelId: 'aa5e2e4d-b053-490b-83c9-f52e8a4c99cf',
  filename: 'design.png',
  contentType: 'image/png',
  sizeBytes: MAX_FILE_BYTES,
};

test('presign schema accepts bounded upload metadata', () => {
  assert.equal(presignSchema.safeParse(validUpload).success, true);
});

test('presign schema rejects unsafe names and sizes outside the upload limit', () => {
  assert.equal(presignSchema.safeParse({ ...validUpload, filename: '../secret.txt' }).success, false);
  assert.equal(presignSchema.safeParse({ ...validUpload, filename: 'payload.html', contentType: 'text/plain' }).success, false);
  assert.equal(presignSchema.safeParse({ ...validUpload, sizeBytes: MAX_FILE_BYTES + 1 }).success, false);
  assert.equal(presignSchema.safeParse({ ...validUpload, sizeBytes: 0 }).success, false);
  assert.equal(presignSchema.safeParse({ ...validUpload, contentType: 'image/svg+xml' }).success, false);
});
