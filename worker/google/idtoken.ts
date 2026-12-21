import type { Env } from '../env';
import { HttpError } from '../lib/http';

export interface GoogleIdentity {
  sub: string;
  email: string;
  emailVerified: boolean;
  name: string | null;
}

interface JwkSet {
  keys?: Array<Record<string, unknown>>;
}

interface IdTokenClaims {
  iss?: string;
  aud?: string;
  exp?: number;
  iat?: number;
  sub?: string;
  email?: string;
  email_verified?: boolean | string;
  name?: string;
}

const VALID_ISSUERS = new Set(['accounts.google.com', 'https://accounts.google.com']);
const JWKS_TTL_MS = 60 * 60 * 1000;
const CLOCK_SKEW_SECONDS = 120;

let jwksCache: { url: string; keys: Map<string, CryptoKey>; fetchedAt: number } | null = null;

function decodeBase64Url(value: string): Uint8Array {
  const normalized = value.replace(/-/g, '+').replace(/_/g, '/');
  const padded = normalized.padEnd(normalized.length + ((4 - (normalized.length % 4)) % 4), '=');
  const raw = atob(padded);
  const bytes = new Uint8Array(raw.length);
  for (let i = 0; i < raw.length; i += 1) bytes[i] = raw.charCodeAt(i);
  return bytes;
}

function decodeJson<T>(value: string): T {
  try {
    return JSON.parse(new TextDecoder().decode(decodeBase64Url(value))) as T;
  } catch {
    throw new HttpError(401, 'رمز الدخول من Google غير صالح', 'google_token_invalid');
  }
}

function jwksUrl(env: Env): string {
  return env.GOOGLE_JWKS_URL || 'https://www.googleapis.com/oauth2/v3/certs';
}

async function loadKeys(env: Env, force = false): Promise<Map<string, CryptoKey>> {
  const url = jwksUrl(env);
  if (!force && jwksCache && jwksCache.url === url && Date.now() - jwksCache.fetchedAt < JWKS_TTL_MS) {
    return jwksCache.keys;
  }
  const response = await fetch(url);
  if (!response.ok) throw new HttpError(502, 'تعذر جلب مفاتيح Google للتحقق من الدخول', 'google_jwks_failed');
  const body = (await response.json()) as JwkSet;
  const keys = new Map<string, CryptoKey>();
  for (const jwk of body.keys ?? []) {
    if (jwk.kty !== 'RSA' || typeof jwk.kid !== 'string') continue;
    try {
      const key = await crypto.subtle.importKey(
        'jwk',
        jwk as unknown as JsonWebKey,
        { name: 'RSASSA-PKCS1-v1_5', hash: 'SHA-256' },
        false,
        ['verify'],
      );
      keys.set(jwk.kid, key);
    } catch {
      // A key we cannot import is skipped; another kid in the set may verify.
    }
  }
  if (keys.size === 0) throw new HttpError(502, 'مفاتيح Google غير قابلة للاستخدام', 'google_jwks_empty');
  jwksCache = { url, keys, fetchedAt: Date.now() };
  return keys;
}

/**
 * Verifies a Google ID token the way a server must: signature against Google's
 * published keys, then issuer, audience, expiry and a verified email address.
 * Nothing here trusts the client beyond the token bytes themselves.
 */
export async function verifyGoogleIdToken(env: Env, idToken: string): Promise<GoogleIdentity> {
  const parts = (idToken || '').split('.');
  if (parts.length !== 3) throw new HttpError(401, 'رمز الدخول من Google غير صالح', 'google_token_invalid');
  const [headerPart, payloadPart, signaturePart] = parts;
  const header = decodeJson<{ alg?: string; kid?: string }>(headerPart);
  if (header.alg !== 'RS256' || !header.kid) throw new HttpError(401, 'خوارزمية توقيع Google غير مدعومة', 'google_token_invalid');

  let keys = await loadKeys(env);
  let key = keys.get(header.kid);
  if (!key) {
    // Google rotates its signing keys; one refresh covers a rotation.
    keys = await loadKeys(env, true);
    key = keys.get(header.kid);
  }
  if (!key) throw new HttpError(401, 'مفتاح توقيع Google غير معروف', 'google_token_invalid');

  const signed = new TextEncoder().encode(`${headerPart}.${payloadPart}`);
  const valid = await crypto.subtle.verify('RSASSA-PKCS1-v1_5', key, decodeBase64Url(signaturePart), signed);
  if (!valid) throw new HttpError(401, 'توقيع رمز الدخول غير صحيح', 'google_token_invalid');

  const claims = decodeJson<IdTokenClaims>(payloadPart);
  if (!claims.iss || !VALID_ISSUERS.has(claims.iss)) throw new HttpError(401, 'مصدر رمز الدخول غير معروف', 'google_token_invalid');
  const audience = env.GOOGLE_CLIENT_ID ?? '';
  if (!audience || claims.aud !== audience) throw new HttpError(401, 'رمز الدخول ليس لهذا التطبيق', 'google_token_audience');
  const now = Math.floor(Date.now() / 1000);
  if (typeof claims.exp !== 'number' || claims.exp + CLOCK_SKEW_SECONDS < now) {
    throw new HttpError(401, 'انتهت صلاحية رمز الدخول', 'google_token_expired');
  }
  if (typeof claims.iat === 'number' && claims.iat - CLOCK_SKEW_SECONDS > now) {
    throw new HttpError(401, 'وقت إصدار رمز الدخول غير منطقي', 'google_token_invalid');
  }
  if (!claims.sub || !claims.email) throw new HttpError(401, 'رمز الدخول لا يحمل بريدًا', 'google_token_invalid');
  const verified = claims.email_verified === true || claims.email_verified === 'true';
  if (!verified) throw new HttpError(403, 'بريد حساب Google غير موثّق', 'email_unverified');

  return { sub: claims.sub, email: claims.email, emailVerified: true, name: claims.name ?? null };
}
