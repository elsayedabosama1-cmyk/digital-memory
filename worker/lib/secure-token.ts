// Encryption for third-party refresh tokens. The key comes from the Cloudflare
// secret store; the ciphertext lives in D1 and never reaches a client.

const enc = new TextEncoder();
const dec = new TextDecoder();

function b64(bytes: Uint8Array): string {
  let out = '';
  for (const byte of bytes) out += String.fromCharCode(byte);
  return btoa(out);
}

function unb64(value: string): Uint8Array {
  const raw = atob(value);
  const bytes = new Uint8Array(raw.length);
  for (let i = 0; i < raw.length; i += 1) bytes[i] = raw.charCodeAt(i);
  return bytes;
}

async function keyFrom(secret: string): Promise<CryptoKey> {
  const digest = await crypto.subtle.digest('SHA-256', enc.encode(`dm-token-key-v1:${secret}`));
  return crypto.subtle.importKey('raw', digest, { name: 'AES-GCM' }, false, ['encrypt', 'decrypt']);
}

export interface SealedToken {
  cipher: string;
  keyVersion: number;
}

export async function sealToken(secret: string, plaintext: string, keyVersion = 1): Promise<SealedToken> {
  const key = await keyFrom(secret);
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const cipher = await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, key, enc.encode(plaintext));
  return { cipher: `${b64(iv)}.${b64(new Uint8Array(cipher))}`, keyVersion };
}

export async function openToken(secret: string, sealed: string): Promise<string> {
  const [ivPart, bodyPart] = sealed.split('.');
  if (!ivPart || !bodyPart) throw new Error('malformed sealed token');
  const key = await keyFrom(secret);
  const plain = await crypto.subtle.decrypt(
    { name: 'AES-GCM', iv: unb64(ivPart) },
    key,
    unb64(bodyPart),
  );
  return dec.decode(plain);
}

export function tokenHint(sealed: string): string {
  const body = sealed.split('.')[1] ?? '';
  return body.slice(-6);
}
