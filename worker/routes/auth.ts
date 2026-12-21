import type { Ctx } from '../env';
import { HttpError, json, readJson, sessionCookie, clearSessionCookie } from '../lib/http';
import { SESSION_TTL_DAYS, activeDeviceCount, createInvite, enroll, ownerUserId, readSession, requireSession, revokeDevice, signInWithGoogle } from '../auth';
import { SIGNIN_STATE_PREFIX, consumeAuthState, createSignInRequest, exchangeCode } from '../google/oauth';
import { verifyGoogleIdToken } from '../google/idtoken';
import { audit } from '../lib/audit';
import { allowRequest } from '../lib/ratelimit';

function secureCookie(url: URL): boolean {
  return url.protocol === 'https:';
}

export async function enrollHandler(ctx: Ctx): Promise<Response> {
  const body = await readJson<{ code?: string; label?: string }>(ctx.req);
  const result = await enroll(ctx.env, ctx.req, String(body.code ?? ''), String(body.label ?? ''));
  const cookie = sessionCookie(result.cookie, SESSION_TTL_DAYS * 24 * 60 * 60, secureCookie(ctx.url));
  const session = await readSession(ctx.env, new Request(ctx.req.url, { headers: { cookie: `dm_session=${result.cookie}` } }));
  return json(
    {
      enrolled: true,
      method: result.method,
      user: { id: result.userId, name: session?.userName ?? 'المالك' },
      device: { id: result.deviceId, label: session?.deviceLabel ?? '' },
    },
    { headers: { 'set-cookie': cookie } },
  );
}

function redirectWithCookie(url: string, cookie?: string): Response {
  const headers = new Headers({ location: url, 'cache-control': 'no-store' });
  if (cookie) headers.set('set-cookie', cookie);
  return new Response(null, { status: 302, headers });
}

export async function googleSignInStart(ctx: Ctx): Promise<Response> {
  const origin = ctx.url.origin;
  let userId = await ownerUserId(ctx.env);
  if (!userId) {
    userId = 'owner';
    await ctx.env.DB.prepare('INSERT OR IGNORE INTO users (id, name, created_at) VALUES (?, ?, ?)')
      .bind(userId, 'المالك', new Date().toISOString())
      .run();
  }
  try {
    const { url } = await createSignInRequest(ctx.env, userId, origin);
    return redirectWithCookie(url);
  } catch (error) {
    const code = error instanceof HttpError ? error.code : 'google_signin_failed';
    return redirectWithCookie(`${origin}/#/locked?error=${encodeURIComponent(code)}`);
  }
}

export async function googleSignInCallback(ctx: Ctx): Promise<Response> {
  const origin = ctx.url.origin;
  const state = ctx.url.searchParams.get('state') ?? '';
  const code = ctx.url.searchParams.get('code') ?? '';
  const denied = ctx.url.searchParams.get('error');
  if (denied) return redirectWithCookie(`${origin}/#/locked?error=denied`);
  if (!state.startsWith(SIGNIN_STATE_PREFIX)) return redirectWithCookie(`${origin}/#/locked?error=invalid_state`);
  const pending = await consumeAuthState(ctx.env, state);
  if (!pending || !code) return redirectWithCookie(`${origin}/#/locked?error=invalid_state`);
  try {
    const tokens = await exchangeCode(ctx.env, code, pending);
    if (!tokens.idToken) return redirectWithCookie(`${origin}/#/locked?error=missing_id_token`);
    const identity = await verifyGoogleIdToken(ctx.env, tokens.idToken);
    const result = await signInWithGoogle(ctx.env, identity, 'تسجيل Google');
    return redirectWithCookie(`${origin}/#/`, sessionCookie(result.cookie, SESSION_TTL_DAYS * 24 * 60 * 60, secureCookie(ctx.url)));
  } catch (error) {
    const reason = error instanceof HttpError ? error.code : 'google_signin_failed';
    return redirectWithCookie(`${origin}/#/locked?error=${encodeURIComponent(reason)}`);
  }
}

export async function sessionHandler(ctx: Ctx): Promise<Response> {
  if (!ctx.session) {
    const owner = await ctx.env.DB.prepare('SELECT id FROM users WHERE deleted_at IS NULL LIMIT 1').first<{ id: string }>();
    return json({ authenticated: false, enrolled: Boolean(owner) });
  }
  const devices = await activeDeviceCount(ctx.env, ctx.session.userId);
  return json({
    authenticated: true,
    user: { id: ctx.session.userId, name: ctx.session.userName },
    device: { id: ctx.session.deviceId, label: ctx.session.deviceLabel },
    devices,
  });
}

export async function logoutHandler(ctx: Ctx): Promise<Response> {
  const session = requireSession(ctx.session);
  await ctx.env.DB.prepare('UPDATE sessions SET revoked_at = ? WHERE id = ?')
    .bind(new Date().toISOString(), session.sessionId)
    .run();
  await audit(ctx.env, session.userId, 'session.logout', 'session', session.sessionId, {});
  return json({ ok: true }, { headers: { 'set-cookie': clearSessionCookie(secureCookie(ctx.url)) } });
}

export async function listDevicesHandler(ctx: Ctx): Promise<Response> {
  const session = requireSession(ctx.session);
  const devices = await ctx.env.DB.prepare(
    `SELECT id, label, created_at, last_seen_at, revoked_at FROM devices
     WHERE user_id = ? AND revoked_at IS NULL ORDER BY created_at ASC`,
  )
    .bind(session.userId)
    .all<{ id: string; label: string; created_at: string; last_seen_at: string | null; revoked_at: string | null }>();
  const invites = await ctx.env.DB.prepare(
    `SELECT id, created_at, expires_at, used_at, used_by_device_id FROM enroll_codes
     WHERE user_id = ? AND kind = 'invite' ORDER BY created_at DESC LIMIT 20`,
  )
    .bind(session.userId)
    .all<{ id: string; created_at: string; expires_at: string; used_at: string | null; used_by_device_id: string | null }>();
  return json({
    currentDeviceId: session.deviceId,
    devices: (devices.results || []).map((d) => ({
      id: d.id,
      label: d.label,
      createdAt: d.created_at,
      lastSeenAt: d.last_seen_at,
      revokedAt: d.revoked_at,
    })),
    invites: (invites.results || []).map((i) => ({
      id: i.id,
      createdAt: i.created_at,
      expiresAt: i.expires_at,
      usedAt: i.used_at,
      state: i.used_at ? 'used' : new Date(i.expires_at).getTime() < Date.now() ? 'expired' : 'valid',
    })),
  });
}

export async function createInviteHandler(ctx: Ctx): Promise<Response> {
  const session = requireSession(ctx.session);
  const allowed = await allowRequest(ctx.env, `invite:${session.userId}`, 20, 3600);
  if (!allowed) throw new HttpError(429, 'أنشأت روابط كثيرة. انتظر قليلًا', 'rate_limited');
  const invite = await createInvite(ctx.env, session.userId, session.deviceId);
  return json({ code: invite.code, expiresAt: invite.expiresAt, ttlMinutes: 60 });
}

export async function revokeDeviceHandler(ctx: Ctx): Promise<Response> {
  const session = requireSession(ctx.session);
  const deviceId = ctx.params.id;
  if (deviceId === session.deviceId) {
    throw new HttpError(400, 'لا يمكن إلغاء الجهاز الحالي من هنا. استخدم خروج الجهاز', 'cannot_revoke_current');
  }
  const removed = await revokeDevice(ctx.env, session.userId, deviceId);
  if (!removed) throw new HttpError(404, 'الجهاز غير موجود', 'not_found');
  return json({ revoked: true, deviceId });
}

export async function logoutDeviceHandler(ctx: Ctx): Promise<Response> {
  const session = requireSession(ctx.session);
  await ctx.env.DB.prepare('UPDATE sessions SET revoked_at = ? WHERE id = ?').bind(new Date().toISOString(), session.sessionId).run();
  await revokeDevice(ctx.env, session.userId, session.deviceId);
  return json({ ok: true, removedDevice: session.deviceId }, { headers: { 'set-cookie': clearSessionCookie(secureCookie(ctx.url)) } });
}

/** Public liveness check. No environment, storage, provider or error detail. */
export async function healthHandler(ctx: Ctx): Promise<Response> {
  try {
    await ctx.env.DB.prepare('SELECT 1 AS ok').first();
    return json({ ok: true, service: 'digital-memory' });
  } catch {
    return json({ ok: false, service: 'digital-memory' }, { status: 503 });
  }
}

/** AI reachability check. Requires a device session and is rate limited: it spends model quota. */
export async function aiHealthHandler(ctx: Ctx): Promise<Response> {
  const session = requireSession(ctx.session);
  const allowed = await allowRequest(ctx.env, `aihealth:${session.userId}`, 10, 3600);
  if (!allowed) throw new HttpError(429, 'فحص الذكاء الاصطناعي متاح 10 مرات في الساعة', 'rate_limited');
  try {
    const result = (await ctx.env.AI.run('@cf/baai/bge-m3', { text: ['فحص'] })) as { data?: unknown };
    return json({ ai: Array.isArray(result?.data) });
  } catch {
    return json({ ai: false });
  }
}
