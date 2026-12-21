import type { Env } from '../env';
import { HttpError } from '../lib/http';
import { randomToken, sha256Hex } from '../lib/crypto';
import { openToken, sealToken } from '../lib/secure-token';

export const GOOGLE_SCOPES = [
  'https://www.googleapis.com/auth/photospicker.mediaitems.readonly',
  'openid',
  'email',
  'profile',
];

const STATE_TTL_MINUTES = 20;

function base64Url(bytes: Uint8Array): string {
  let raw = '';
  for (const byte of bytes) raw += String.fromCharCode(byte);
  return btoa(raw).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

export function googleConfigured(env: Env): boolean {
  return Boolean(env.GOOGLE_CLIENT_ID && env.GOOGLE_CLIENT_SECRET);
}

function apiBase(env: Env): string {
  return env.GOOGLE_API_BASE || 'https://oauth2.googleapis.com';
}

function authBase(env: Env): string {
  return env.GOOGLE_AUTH_BASE || 'https://accounts.google.com';
}

// The token endpoint cannot serve the user's identity: that lives on the OpenID
// Connect userinfo endpoint, a different host.
function userInfoUrl(env: Env): string {
  return env.GOOGLE_USERINFO_URL || 'https://openidconnect.googleapis.com/v1/userinfo';
}

async function pkce(): Promise<{ verifier: string; challenge: string }> {
  const verifier = randomToken(32);
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(verifier));
  return { verifier, challenge: base64Url(new Uint8Array(digest)) };
}

export async function createAuthRequest(env: Env, userId: string, origin: string): Promise<{ url: string; state: string }> {
  if (!googleConfigured(env)) throw new HttpError(501, 'ربط Google غير مهيأ على الخادم بعد', 'google_not_configured');
  const { verifier, challenge } = await pkce();
  const state = `${CONNECT_STATE_PREFIX}${randomToken(24)}`;
  const stateHash = await sha256Hex(state);
  const now = new Date();
  const expires = new Date(now.getTime() + STATE_TTL_MINUTES * 60 * 1000);
  const redirect = env.GOOGLE_REDIRECT_URI || `${origin}/api/google/callback`;
  await env.DB.prepare(
    'INSERT INTO google_oauth_states (id, user_id, state_hash, code_verifier, redirect_uri, created_at, expires_at) VALUES (?, ?, ?, ?, ?, ?, ?)',
  )
    .bind(crypto.randomUUID(), userId, stateHash, verifier, redirect, now.toISOString(), expires.toISOString())
    .run();
  const params = new URLSearchParams({
    client_id: env.GOOGLE_CLIENT_ID ?? '',
    redirect_uri: redirect,
    response_type: 'code',
    scope: GOOGLE_SCOPES.join(' '),
    access_type: 'offline',
    include_granted_scopes: 'true',
    prompt: 'consent',
    code_challenge: challenge,
    code_challenge_method: 'S256',
    state,
  });
  return { url: `${authBase(env)}/o/oauth2/v2/auth?${params.toString()}`, state };
}

export const SIGNIN_SCOPES = ['openid', 'email', 'profile'];
export const SIGNIN_STATE_PREFIX = 'signin.';
export const CONNECT_STATE_PREFIX = 'connect.';

/** Sign-in asks only for identity, never for Photos. */
export async function createSignInRequest(env: Env, userId: string, origin: string): Promise<{ url: string; state: string }> {
  if (!googleConfigured(env)) throw new HttpError(501, 'تسجيل الدخول بGoogle غير مهيأ على الخادم بعد', 'google_not_configured');
  const { verifier, challenge } = await pkce();
  // The flow is carried inside the state value, so sign-in can share the redirect URI
  // that is already registered for connecting Photos — no Google console change needed.
  const state = `${SIGNIN_STATE_PREFIX}${randomToken(24)}`;
  const stateHash = await sha256Hex(state);
  const now = new Date();
  const expires = new Date(now.getTime() + STATE_TTL_MINUTES * 60 * 1000);
  const redirect = env.GOOGLE_SIGNIN_REDIRECT_URI || env.GOOGLE_REDIRECT_URI || `${origin}/api/google/callback`;
  await env.DB.prepare(
    'INSERT INTO google_oauth_states (id, user_id, state_hash, code_verifier, redirect_uri, created_at, expires_at) VALUES (?, ?, ?, ?, ?, ?, ?)',
  )
    .bind(crypto.randomUUID(), userId, stateHash, verifier, redirect, now.toISOString(), expires.toISOString())
    .run();
  const params = new URLSearchParams({
    client_id: env.GOOGLE_CLIENT_ID ?? '',
    redirect_uri: redirect,
    response_type: 'code',
    scope: SIGNIN_SCOPES.join(' '),
    prompt: 'select_account',
    code_challenge: challenge,
    code_challenge_method: 'S256',
    state,
  });
  return { url: `${authBase(env)}/o/oauth2/v2/auth?${params.toString()}`, state };
}

export interface PendingAuth {
  userId: string;
  verifier: string;
  redirectUri: string;
}

export async function consumeAuthState(env: Env, state: string): Promise<PendingAuth | null> {
  if (!state) return null;
  const hash = await sha256Hex(state);
  const row = await env.DB.prepare(
    'SELECT id, user_id, code_verifier, redirect_uri, expires_at, used_at FROM google_oauth_states WHERE state_hash = ?',
  )
    .bind(hash)
    .first<{ id: string; user_id: string; code_verifier: string; redirect_uri: string; expires_at: string; used_at: string | null }>();
  if (!row || row.used_at) return null;
  if (new Date(row.expires_at).getTime() < Date.now()) return null;
  await env.DB.prepare('UPDATE google_oauth_states SET used_at = ? WHERE id = ? AND used_at IS NULL')
    .bind(new Date().toISOString(), row.id)
    .run();
  return { userId: row.user_id, verifier: row.code_verifier, redirectUri: row.redirect_uri };
}

export interface GoogleTokens {
  accessToken: string;
  refreshToken: string | null;
  expiresAt: string;
  scopes: string;
  idToken: string | null;
}

interface TokenResponse {
  access_token?: string;
  refresh_token?: string;
  expires_in?: number;
  scope?: string;
  id_token?: string;
  error?: string;
  error_description?: string;
}

export async function exchangeCode(env: Env, code: string, pending: PendingAuth): Promise<GoogleTokens> {
  const body = new URLSearchParams({
    code,
    client_id: env.GOOGLE_CLIENT_ID ?? '',
    client_secret: env.GOOGLE_CLIENT_SECRET ?? '',
    redirect_uri: pending.redirectUri,
    grant_type: 'authorization_code',
    code_verifier: pending.verifier,
  });
  const response = await fetch(`${apiBase(env)}/token`, {
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded' },
    body,
  });
  const payload = (await response.json().catch(() => ({}))) as TokenResponse;
  if (!response.ok || !payload.access_token) {
    throw new HttpError(502, `تعذر إتمام ربط Google: ${payload.error_description ?? payload.error ?? response.status}`, 'google_exchange_failed');
  }
  return {
    accessToken: payload.access_token,
    refreshToken: payload.refresh_token ?? null,
    expiresAt: new Date(Date.now() + (payload.expires_in ?? 3600) * 1000).toISOString(),
    scopes: payload.scope ?? GOOGLE_SCOPES.join(' '),
    idToken: payload.id_token ?? null,
  };
}

export async function refreshAccessToken(env: Env, refreshToken: string): Promise<{ accessToken: string; expiresAt: string }> {
  const body = new URLSearchParams({
    client_id: env.GOOGLE_CLIENT_ID ?? '',
    client_secret: env.GOOGLE_CLIENT_SECRET ?? '',
    refresh_token: refreshToken,
    grant_type: 'refresh_token',
  });
  const response = await fetch(`${apiBase(env)}/token`, {
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded' },
    body,
  });
  const payload = (await response.json().catch(() => ({}))) as TokenResponse;
  if (!response.ok || !payload.access_token) {
    throw new HttpError(401, 'انتهت صلاحية ربط Google. أعد الربط', 'google_refresh_failed');
  }
  return {
    accessToken: payload.access_token,
    expiresAt: new Date(Date.now() + (payload.expires_in ?? 3600) * 1000).toISOString(),
  };
}

export interface GoogleIdentity {
  sub: string;
  email: string;
  name: string | null;
}

export async function fetchIdentity(env: Env, accessToken: string): Promise<GoogleIdentity> {
  const response = await fetch(userInfoUrl(env), { headers: { authorization: `Bearer ${accessToken}` } });
  if (!response.ok) throw new HttpError(502, 'تعذر قراءة حساب Google', 'google_userinfo_failed');
  const payload = (await response.json()) as { sub?: string; email?: string; name?: string };
  if (!payload.sub || !payload.email) throw new HttpError(502, 'حساب Google لم يرجع هوية صالحة', 'google_userinfo_failed');
  return { sub: payload.sub, email: payload.email, name: payload.name ?? null };
}

export async function revokeToken(env: Env, token: string): Promise<void> {
  await fetch(`${apiBase(env)}/revoke?token=${encodeURIComponent(token)}`, { method: 'POST' }).catch(() => undefined);
}

export async function storeAccount(
  env: Env,
  userId: string,
  identity: GoogleIdentity,
  tokens: GoogleTokens,
): Promise<string> {
  const now = new Date().toISOString();
  const existing = await env.DB.prepare('SELECT id FROM google_accounts WHERE user_id = ? AND google_sub = ?')
    .bind(userId, identity.sub)
    .first<{ id: string }>();
  const id = existing?.id ?? crypto.randomUUID();
  const refresh = tokens.refreshToken;
  if (!refresh) {
    // Google only returns a refresh token on the first consent. Keep the stored one.
    await env.DB.prepare(
      `UPDATE google_accounts SET email = ?, display_name = ?, scopes = ?, status = 'active', last_error = NULL,
         updated_at = ?, last_used_at = ?, revoked_at = NULL WHERE id = ?`,
    )
      .bind(identity.email, identity.name, tokens.scopes, now, now, id)
      .run();
    return id;
  }
  const sealed = await sealToken(env.SESSION_SECRET, refresh);
  if (existing) {
    await env.DB.prepare(
      `UPDATE google_accounts SET email = ?, display_name = ?, scopes = ?, token_cipher = ?, token_key_version = ?,
         status = 'active', last_error = NULL, updated_at = ?, last_used_at = ?, revoked_at = NULL WHERE id = ?`,
    )
      .bind(identity.email, identity.name, tokens.scopes, sealed.cipher, sealed.keyVersion, now, now, id)
      .run();
  } else {
    await env.DB.prepare(
      `INSERT INTO google_accounts (id, user_id, google_sub, email, display_name, scopes, token_cipher, token_key_version,
         status, created_at, updated_at, last_used_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'active', ?, ?, ?)`,
    )
      .bind(id, userId, identity.sub, identity.email, identity.name, tokens.scopes, sealed.cipher, sealed.keyVersion, now, now, now)
      .run();
  }
  return id;
}

export async function accountAccessToken(env: Env, accountId: string, userId: string): Promise<string> {
  const row = await env.DB.prepare(
    'SELECT id, token_cipher, status, revoked_at, scopes FROM google_accounts WHERE id = ? AND user_id = ?',
  )
    .bind(accountId, userId)
    .first<{ id: string; token_cipher: string; status: string; revoked_at: string | null; scopes: string }>();
  if (!row) throw new HttpError(404, 'حساب Google غير موجود', 'not_found');
  if (row.revoked_at || row.status === 'revoked') throw new HttpError(409, 'هذا الحساب ملغي. أعد الربط', 'google_revoked');
  if (!(row.scopes || '').includes('photospicker')) {
    throw new HttpError(409, 'هذا الحساب مربوط بدون إذن الصور. ألغِ الربط ثم أعد الربط حتى يطلب Google الإذن من جديد', 'google_scope_missing');
  }
  const refresh = await openToken(env.SESSION_SECRET, row.token_cipher);
  const refreshed = await refreshAccessToken(env, refresh);
  await env.DB.prepare('UPDATE google_accounts SET last_used_at = ? WHERE id = ?').bind(new Date().toISOString(), row.id).run();
  return refreshed.accessToken;
}
