import assert from 'node:assert/strict';
import test from 'node:test';

test('chat authz module exports channel access checks', async () => {
  const authz = await import('./authz');

  assert.equal(typeof authz.canAccessChannel, 'function');
  assert.equal(typeof authz.channelBelongsToWorkspace, 'function');
});
