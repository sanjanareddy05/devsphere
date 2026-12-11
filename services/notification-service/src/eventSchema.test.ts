import assert from 'node:assert/strict';
import test from 'node:test';
import { eventSchema } from './eventSchema';

const validEvent = {
  eventId: '4bf5122f-3445-4c53-8d35-4ee3eadd68f3',
  type: 'email',
  recipient: 'member@example.com',
  subject: 'Workspace invitation',
  text: 'Accept the workspace invitation.',
};

test('notification schema accepts email events and optional HTML content', () => {
  assert.equal(eventSchema.safeParse(validEvent).success, true);
  assert.equal(eventSchema.safeParse({ ...validEvent, html: '<p>Invite</p>' }).success, true);
});

test('notification schema rejects malformed recipients and unknown fields', () => {
  assert.equal(eventSchema.safeParse({ ...validEvent, recipient: 'not-an-email' }).success, false);
  assert.equal(eventSchema.safeParse({ ...validEvent, isAdmin: true }).success, false);
});
