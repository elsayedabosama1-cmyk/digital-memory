import test from 'node:test';
import assert from 'node:assert/strict';
import { sha256Hex, randomToken, hmacBase64Url, timingSafeEqual, arrayBufferToBase64, base64ToBytes } from '../.build/crypto.js';
import { HttpError } from '../.build/http.js';

test('sha256Hex is stable and 64 chars', async () => {
  const first = await sha256Hex('كلمة سر');
  const second = await sha256Hex('كلمة سر');
  assert.equal(first, second);
  assert.equal(first.length, 64);
  assert.notEqual(first, await sha256Hex('كلمة سر '));
});

test('randomToken is unique and hex', () => {
  const tokens = new Set(Array.from({ length: 50 }, () => randomToken(16)));
  assert.equal(tokens.size, 50);
  for (const token of tokens) assert.match(token, /^[0-9a-f]{32}$/);
});

test('hmac signs and verifies', async () => {
  const signature = await hmacBase64Url('secret', 'attachment:123');
  assert.equal(signature, await hmacBase64Url('secret', 'attachment:123'));
  assert.notEqual(signature, await hmacBase64Url('secret', 'attachment:124'));
  assert.notEqual(signature, await hmacBase64Url('secret2', 'attachment:123'));
});

test('timingSafeEqual compares without early exit', () => {
  assert.equal(timingSafeEqual('abc', 'abc'), true);
  assert.equal(timingSafeEqual('abc', 'abd'), false);
  assert.equal(timingSafeEqual('abc', 'abcd'), false);
});

test('base64 roundtrip preserves bytes', () => {
  const bytes = new Uint8Array([0, 1, 2, 250, 251, 252]);
  const encoded = arrayBufferToBase64(bytes.buffer);
  const decoded = base64ToBytes(encoded);
  assert.deepEqual([...decoded], [...bytes]);
});

test('HttpError carries status and code', () => {
  const error = new HttpError(403, 'ممنوع', 'forbidden');
  assert.equal(error.status, 403);
  assert.equal(error.code, 'forbidden');
  assert.ok(error instanceof Error);
});
