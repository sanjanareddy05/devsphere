import assert from 'node:assert/strict';
import test from 'node:test';
import { matchesFileContentType } from './fileContentValidation';

test('file content validation matches common file signatures to declared types', () => {
  assert.equal(
    matchesFileContentType(new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), 'image/png'),
    true
  );
  assert.equal(
    matchesFileContentType(new TextEncoder().encode('%PDF-1.7'), 'application/pdf'),
    true
  );
  assert.equal(
    matchesFileContentType(new TextEncoder().encode('plain text'), 'text/plain'),
    true
  );
});

test('file content validation rejects spoofed formats and binary data as text', () => {
  assert.equal(
    matchesFileContentType(new TextEncoder().encode('<html>bad</html>'), 'image/png'),
    false
  );
  assert.equal(
    matchesFileContentType(new Uint8Array([0x00, 0xff]), 'text/plain'),
    false
  );
});
