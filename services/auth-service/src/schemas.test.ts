import assert from 'node:assert/strict';
import test from 'node:test';
import { loginSchema, registerSchema } from './schemas';

test('registerSchema accepts a strong registration payload', () => {
  const parsed = registerSchema.safeParse({
    email: 'ada@example.com',
    password: 'StrongPass1',
    name: 'Ada Lovelace',
  });

  assert.equal(parsed.success, true);
});

test('registerSchema rejects weak passwords', () => {
  const parsed = registerSchema.safeParse({
    email: 'ada@example.com',
    password: 'password',
    name: 'Ada Lovelace',
  });

  assert.equal(parsed.success, false);
});

test('loginSchema requires a valid email', () => {
  const parsed = loginSchema.safeParse({
    email: 'not-an-email',
    password: 'anything',
  });

  assert.equal(parsed.success, false);
});
