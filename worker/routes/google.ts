import type { Ctx } from '../env';
import { HttpError, json } from '../lib/http';
import { requireSession } from '../auth';
import { audit } from '../lib/audit';
import { createPickerSession, pickerSessionState, runImportSync, startImportRun } from '../google/import';
import type { ImportMode } from '../google/import';
import { dedupeReport, groupsCsv, rebuildGroups } from '../dedupe';
import { googleSignInCallback } from './auth';
import {
  SIGNIN_STATE_PREFIX,
  accountAccessToken,
  consumeAuthState,
  createAuthRequest,
  exchangeCode,
  fetchIdentity,
  googleConfigured,
  storeAccount,
} from '../google/oauth';

interface AccountRow {
  id: string;
  email: string;
  display_name: string | null;
  status: string;
  last_error: string | null;
  created_at: string;
  last_used_at: string | null;
  revoked_at: string | null;
  scopes: string;
}

function accountView(row: AccountRow) {
  return {
    id: row.id,
    email: row.email,
    name: row.display_name,
    status: row.revoked_at ? 'revoked' : row.status,
    lastError: row.last_error,
    createdAt: row.created_at,
    lastUsedAt: row.last_used_at,
    needsPickerScope: !(row.scopes || '').includes('photospicker'),
  };
}

export async function googleAccounts(ctx: Ctx): Promise<Response> {
  const session = requireSession(ctx.session);
  const rows = await ctx.env.DB.prepare(
    `SELECT id, email, display_name, status, last_error, created_at, last_used_at, revoked_at, scopes
     FROM google_accounts WHERE user_id = ? ORDER BY created_at`,
  )
    .bind(session.userId)
    .all<AccountRow>();
  return json({ configured: googleConfigured(ctx.env), accounts: (rows.results ?? []).map(accountView) });
}

export async function googleConnect(ctx: Ctx): Promise<Response> {
  const session = requireSession(ctx.session);
  const { url } = await createAuthRequest(ctx.env, session.userId, ctx.url.origin);
  return json({ url });
}

export async function googleCallback(ctx: Ctx): Promise<Response> {
  const state = ctx.url.searchParams.get('state') ?? '';
  // One redirect URI serves both flows; the state says which one this is.
  if (state.startsWith(SIGNIN_STATE_PREFIX)) return googleSignInCallback(ctx);
  const code = ctx.url.searchParams.get('code') ?? '';
  const denied = ctx.url.searchParams.get('error');
  const appUrl = (result: string) => `${ctx.url.origin}/#/settings?google=${result}`;
  if (denied) return Response.redirect(appUrl('denied'), 302);
  const pending = await consumeAuthState(ctx.env, state);
  if (!pending) return Response.redirect(appUrl('invalid_state'), 302);
  if (!code) return Response.redirect(appUrl('missing_code'), 302);
  try {
    const tokens = await exchangeCode(ctx.env, code, pending);
    const identity = await fetchIdentity(ctx.env, tokens.accessToken);
    const accountId = await storeAccount(ctx.env, pending.userId, identity, tokens);
    await audit(ctx.env, pending.userId, 'google.connected', 'google_account', accountId, { email: identity.email });
    return Response.redirect(appUrl('connected'), 302);
  } catch (err) {
    const reason = err instanceof HttpError ? err.code : 'exchange_failed';
    return Response.redirect(appUrl(reason), 302);
  }
}

export async function googleRevoke(ctx: Ctx): Promise<Response> {
  const session = requireSession(ctx.session);
  const id = ctx.params.id;
  const row = await ctx.env.DB.prepare('SELECT id, token_cipher FROM google_accounts WHERE id = ? AND user_id = ?')
    .bind(id, session.userId)
    .first<{ id: string; token_cipher: string }>();
  if (!row) throw new HttpError(404, 'حساب Google غير موجود', 'not_found');
  const now = new Date().toISOString();
  await ctx.env.DB.prepare(
    "UPDATE google_accounts SET status = 'revoked', revoked_at = ?, updated_at = ?, token_cipher = '' WHERE id = ?",
  )
    .bind(now, now, id)
    .run();
  await audit(ctx.env, session.userId, 'google.revoked', 'google_account', id, {});
  return json({ revoked: true, id });
}

export async function googleAccountToken(ctx: Ctx): Promise<string> {
  const session = requireSession(ctx.session);
  return accountAccessToken(ctx.env, ctx.params.id, session.userId);
}

/**
 * A Google grant can be narrower than what the account row last saw (a user can untick a
 * permission, or an old token can be revoked). When Google says the Photos scope is gone,
 * record that on the account so the app shows «إعادة الربط لإذن الصور» instead of a dead end.
 */
async function forgetPickerScope(env: Ctx['env'], userId: string, accountId: string): Promise<void> {
  const row = await env.DB.prepare('SELECT scopes FROM google_accounts WHERE id = ? AND user_id = ?')
    .bind(accountId, userId)
    .first<{ scopes: string }>();
  if (!row) return;
  const scopes = (row.scopes || '')
    .split(/\s+/)
    .filter((scope) => scope && !scope.includes('photospicker'))
    .join(' ');
  await env.DB.prepare('UPDATE google_accounts SET scopes = ? WHERE id = ? AND user_id = ?').bind(scopes, accountId, userId).run();
}

export async function googlePicker(ctx: Ctx): Promise<Response> {
  const session = requireSession(ctx.session);
  const token = await accountAccessToken(ctx.env, ctx.params.id, session.userId);
  let created: { id: string; pickerUri: string };
  try {
    created = await createPickerSession(ctx.env, token);
  } catch (error) {
    if (error instanceof HttpError && error.code === 'google_scope_missing') {
      await forgetPickerScope(ctx.env, session.userId, ctx.params.id);
    }
    throw error;
  }
  await audit(ctx.env, session.userId, 'google.picker_started', 'google_account', ctx.params.id, { sessionId: created.id });
  return json(created);
}

export async function googleImport(ctx: Ctx): Promise<Response> {
  const session = requireSession(ctx.session);
  const body = (await ctx.req.json().catch(() => ({}))) as { sessionId?: string; mode?: string };
  const sessionId = String(body.sessionId ?? '').trim();
  const mode: ImportMode = body.mode === 'dedupe' ? 'dedupe' : 'archive';
  if (!sessionId) throw new HttpError(400, 'جلسة الاختيار مطلوبة', 'missing_session');
  const token = await accountAccessToken(ctx.env, ctx.params.id, session.userId);
  const state = await pickerSessionState(ctx.env, token, sessionId);
  if (!state.ready) throw new HttpError(409, 'لم يتم اختيار أي ملف بعد في صفحة Google', 'picker_not_ready');
  const wait = ctx.url.searchParams.get('wait') === '1';
  if (wait) {
    const result = await runImportSync(ctx.env, session.userId, ctx.params.id, sessionId, mode);
    await audit(ctx.env, session.userId, 'google.import_finished', 'google_import_run', result.runId, { ...result.summary });
    return json({ runId: result.runId, summary: result.summary, status: 'done' });
  }
  const runId = await startImportRun(ctx.env, session.userId, ctx.params.id, sessionId, mode);
  await audit(ctx.env, session.userId, 'google.import_started', 'google_import_run', runId, {});
  return json({ runId, status: 'running' }, { status: 202 });
}

export async function googlePickerState(ctx: Ctx): Promise<Response> {
  const session = requireSession(ctx.session);
  const token = await accountAccessToken(ctx.env, ctx.params.id, session.userId);
  const state = await pickerSessionState(ctx.env, token, ctx.params.sessionId);
  return json(state);
}

export async function googleRuns(ctx: Ctx): Promise<Response> {
  const session = requireSession(ctx.session);
  const rows = await ctx.env.DB.prepare(
    `SELECT id, account_id, status, started_at, finished_at, items_seen, items_imported, items_duplicate, items_failed, last_error
     FROM google_import_runs WHERE user_id = ? AND account_id = ? ORDER BY started_at DESC LIMIT 20`,
  )
    .bind(session.userId, ctx.params.id)
    .all<Record<string, unknown>>();
  return json({ runs: rows.results ?? [] });
}

export async function googleRun(ctx: Ctx): Promise<Response> {
  const session = requireSession(ctx.session);
  const row = await ctx.env.DB.prepare(
    `SELECT id, account_id, status, started_at, finished_at, items_seen, items_imported, items_duplicate, items_failed, last_error
     FROM google_import_runs WHERE user_id = ? AND id = ?`,
  )
    .bind(session.userId, ctx.params.id)
    .first<Record<string, unknown>>();
  if (!row) throw new HttpError(404, 'عملية الاستيراد غير موجودة', 'not_found');
  return json({ run: row });
}

export async function dedupeRebuild(ctx: Ctx): Promise<Response> {
  const session = requireSession(ctx.session);
  const result = await rebuildGroups(ctx.env, session.userId);
  await audit(ctx.env, session.userId, 'dedupe.rebuilt', 'user', session.userId, { ...result });
  return json(result);
}

export async function dedupeReportHandler(ctx: Ctx): Promise<Response> {
  const session = requireSession(ctx.session);
  return json(await dedupeReport(ctx.env, session.userId));
}

export async function dedupeCsvHandler(ctx: Ctx): Promise<Response> {
  const session = requireSession(ctx.session);
  const csv = await groupsCsv(ctx.env, session.userId);
  return new Response(csv, {
    headers: {
      'content-type': 'text/csv; charset=utf-8',
      'content-disposition': "attachment; filename*=UTF-8''duplicate-groups.csv",
      'cache-control': 'no-store',
      'x-content-type-options': 'nosniff',
    },
  });
}
