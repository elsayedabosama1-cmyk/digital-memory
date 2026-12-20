import test from 'node:test';
import assert from 'node:assert/strict';
import { sealToken, openToken, tokenHint } from '../.build/secure-token.js';

test('sealed tokens round trip and never contain the plaintext', async () => {
  const secret = 'test-secret';
  const plaintext = '1//refresh-token-value';
  const sealed = await sealToken(secret, plaintext);
  assert.ok(!sealed.cipher.includes('refresh-token-value'));
  assert.equal(sealed.keyVersion, 1);
  assert.equal(await openToken(secret, sealed.cipher), plaintext);
  assert.equal(tokenHint(sealed.cipher).length, 6);
});

test('two seals of the same token differ and a wrong key cannot open it', async () => {
  const first = await sealToken('a', 'same');
  const second = await sealToken('a', 'same');
  assert.notEqual(first.cipher, second.cipher);
  await assert.rejects(() => openToken('b', first.cipher));
  await assert.rejects(() => openToken('a', 'not-a-token'));
});
