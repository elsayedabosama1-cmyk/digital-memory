import type { Ctx, Env } from './env';
import { HttpError, assertSameOriginMutation, handleError, json, problem } from './lib/http';
import { readSession } from './auth';
import { drainJobs } from './jobs';
import {
  aiHealthHandler,
  createInviteHandler,
  enrollHandler,
  googleSignInCallback,
  googleSignInStart,
  healthHandler,
  listDevicesHandler,
  logoutDeviceHandler,
  logoutHandler,
  revokeDeviceHandler,
  sessionHandler,
} from './routes/auth';
import {
  archiveMemory,
  createMemory,
  createRelation,
  deleteMemory,
  deleteRelation,
  getMemory,
  listMemories,
  restoreMemory,
  updateMemory,
} from './routes/memories';
import {
  attachmentChecksum,
  attachmentTranscript,
  deleteAttachment,
  downloadAttachment,
  listFiles,
  rawAttachment,
  retryExtraction,
  retryTranscription,
  signedLink,
  uploadAttachment,
} from './routes/files';
import { askHandler, searchHandler } from './routes/search';
import { dedupeCsvHandler, dedupeRebuild, dedupeReportHandler, googleAccounts, googleCallback, googleConnect, googleImport, googlePicker, googlePickerState, googleRevoke, googleRun, googleRuns } from './routes/google';
import {
  auditHandler,
  categoriesHandler,
  drainJobsHandler,
  entitiesHandler,
  exportBackup,
  importBackup,
  jobsHandler,
  statsHandler,
  timelineHandler,
  wipeHandler,
} from './routes/meta';

type Handler = (ctx: Ctx) => Promise<Response>;

interface Route {
  method: string;
  pattern: RegExp;
  handler: Handler;
  public?: boolean;
}

const routes: Route[] = [
  { method: 'POST', pattern: /^\/api\/enroll$/, handler: enrollHandler, public: true },
  { method: 'GET', pattern: /^\/api\/auth\/google\/start$/, handler: googleSignInStart, public: true },
  { method: 'GET', pattern: /^\/api\/auth\/google\/callback$/, handler: googleSignInCallback, public: true },
  { method: 'GET', pattern: /^\/api\/session$/, handler: sessionHandler },
  { method: 'GET', pattern: /^\/api\/health$/, handler: healthHandler, public: true },
  { method: 'GET', pattern: /^\/api\/health\/ai$/, handler: aiHealthHandler },
  { method: 'POST', pattern: /^\/api\/logout$/, handler: logoutHandler },
  { method: 'POST', pattern: /^\/api\/logout-device$/, handler: logoutDeviceHandler },
  { method: 'GET', pattern: /^\/api\/devices$/, handler: listDevicesHandler },
  { method: 'GET', pattern: /^\/api\/google\/accounts$/, handler: googleAccounts },
  { method: 'POST', pattern: /^\/api\/google\/connect$/, handler: googleConnect },
  { method: 'GET', pattern: /^\/api\/google\/callback$/, handler: googleCallback, public: true },
  { method: 'DELETE', pattern: /^\/api\/google\/accounts\/(?<id>[^/]+)$/, handler: googleRevoke },
  { method: 'POST', pattern: /^\/api\/google\/accounts\/(?<id>[^/]+)\/picker$/, handler: googlePicker },
  { method: 'GET', pattern: /^\/api\/google\/accounts\/(?<id>[^/]+)\/picker\/(?<sessionId>[^/]+)$/, handler: googlePickerState },
  { method: 'POST', pattern: /^\/api\/google\/accounts\/(?<id>[^/]+)\/import$/, handler: googleImport },
  { method: 'GET', pattern: /^\/api\/google\/accounts\/(?<id>[^/]+)\/runs$/, handler: googleRuns },
  { method: 'GET', pattern: /^\/api\/google\/runs\/(?<id>[^/]+)$/, handler: googleRun },
  { method: 'POST', pattern: /^\/api\/dedupe\/rebuild$/, handler: dedupeRebuild },
  { method: 'GET', pattern: /^\/api\/dedupe\/report$/, handler: dedupeReportHandler },
  { method: 'GET', pattern: /^\/api\/dedupe\/groups\.csv$/, handler: dedupeCsvHandler },
  { method: 'POST', pattern: /^\/api\/devices\/invites$/, handler: createInviteHandler },
  { method: 'DELETE', pattern: /^\/api\/devices\/(?<id>[^/]+)$/, handler: revokeDeviceHandler },
  { method: 'GET', pattern: /^\/api\/memories$/, handler: listMemories },
  { method: 'POST', pattern: /^\/api\/memories$/, handler: createMemory },
  { method: 'GET', pattern: /^\/api\/memories\/(?<id>[^/]+)$/, handler: getMemory },
  { method: 'PATCH', pattern: /^\/api\/memories\/(?<id>[^/]+)$/, handler: updateMemory },
  { method: 'DELETE', pattern: /^\/api\/memories\/(?<id>[^/]+)$/, handler: deleteMemory },
  { method: 'POST', pattern: /^\/api\/memories\/(?<id>[^/]+)\/archive$/, handler: archiveMemory },
  { method: 'POST', pattern: /^\/api\/memories\/(?<id>[^/]+)\/restore$/, handler: restoreMemory },
  { method: 'POST', pattern: /^\/api\/memories\/(?<id>[^/]+)\/relations$/, handler: createRelation },
  { method: 'DELETE', pattern: /^\/api\/memories\/(?<id>[^/]+)\/relations\/(?<relationId>[^/]+)$/, handler: deleteRelation },
  { method: 'POST', pattern: /^\/api\/memories\/(?<id>[^/]+)\/attachments$/, handler: uploadAttachment },
  { method: 'GET', pattern: /^\/api\/files$/, handler: listFiles },
  { method: 'GET', pattern: /^\/api\/attachments\/(?<id>[^/]+)\/download$/, handler: downloadAttachment },
  { method: 'GET', pattern: /^\/api\/attachments\/(?<id>[^/]+)\/raw$/, handler: rawAttachment, public: true },
  { method: 'GET', pattern: /^\/api\/attachments\/(?<id>[^/]+)\/link$/, handler: signedLink },
  { method: 'GET', pattern: /^\/api\/attachments\/(?<id>[^/]+)\/transcript$/, handler: attachmentTranscript },
  { method: 'GET', pattern: /^\/api\/attachments\/(?<id>[^/]+)\/checksum$/, handler: attachmentChecksum },
  { method: 'POST', pattern: /^\/api\/attachments\/(?<id>[^/]+)\/transcribe$/, handler: retryTranscription },
  { method: 'POST', pattern: /^\/api\/attachments\/(?<id>[^/]+)\/extract$/, handler: retryExtraction },
  { method: 'DELETE', pattern: /^\/api\/attachments\/(?<id>[^/]+)$/, handler: deleteAttachment },
  { method: 'GET', pattern: /^\/api\/search$/, handler: searchHandler },
  { method: 'POST', pattern: /^\/api\/ask$/, handler: askHandler },
  { method: 'GET', pattern: /^\/api\/stats$/, handler: statsHandler },
  { method: 'GET', pattern: /^\/api\/timeline$/, handler: timelineHandler },
  { method: 'GET', pattern: /^\/api\/entities$/, handler: entitiesHandler },
  { method: 'GET', pattern: /^\/api\/jobs$/, handler: jobsHandler },
  { method: 'POST', pattern: /^\/api\/jobs\/drain$/, handler: drainJobsHandler },
  { method: 'GET', pattern: /^\/api\/audit$/, handler: auditHandler },
  { method: 'GET', pattern: /^\/api\/categories$/, handler: categoriesHandler },
  { method: 'GET', pattern: /^\/api\/backup\/export$/, handler: exportBackup },
  { method: 'POST', pattern: /^\/api\/backup\/import$/, handler: importBackup },
  { method: 'POST', pattern: /^\/api\/account\/wipe$/, handler: wipeHandler },
];

const APP_CSP = [
  "default-src 'self'",
  "base-uri 'none'",
  "object-src 'none'",
  "frame-ancestors 'none'",
  "form-action 'self'",
  "script-src 'self'",
  "style-src 'self' 'unsafe-inline'",
  "img-src 'self' data: blob:",
  "media-src 'self' blob:",
  "font-src 'self'",
  "connect-src 'self'",
  "worker-src 'self'",
].join('; ');

const API_CSP = "default-src 'none'; frame-ancestors 'none'; sandbox";

function securityHeaders(response: Response, url: URL): Response {
  const headers = new Headers(response.headers);
  headers.set('x-content-type-options', 'nosniff');
  headers.set('x-frame-options', 'DENY');
  headers.set('referrer-policy', 'no-referrer');
  headers.set('permissions-policy', 'geolocation=(), camera=(), microphone=(), payment=()');
  headers.set('strict-transport-security', 'max-age=31536000; includeSubDomains');
  headers.set('cross-origin-opener-policy', 'same-origin');
  headers.set('cross-origin-resource-policy', 'same-origin');
  if (!headers.has('content-security-policy')) {
    headers.set('content-security-policy', url.pathname.startsWith('/api/') ? API_CSP : APP_CSP);
  }
  if (!headers.has('cache-control')) headers.set('cache-control', 'no-store');
  return new Response(response.body, { status: response.status, statusText: response.statusText, headers });
}

async function handleApi(env: Env, req: Request, url: URL): Promise<Response> {
  if (req.method === 'OPTIONS') return new Response(null, { status: 204 });
  for (const route of routes) {
    if (route.method !== req.method) continue;
    const match = route.pattern.exec(url.pathname);
    if (!match) continue;
    const params: Record<string, string> = {};
    for (const [key, value] of Object.entries(match.groups ?? {})) params[key] = decodeURIComponent(value);
    try {
      assertSameOriginMutation(req, url);
      const session = route.public ? null : await readSession(env, req);
      const response = await route.handler({ env, req, url, session, params });
      return securityHeaders(response, url);
    } catch (err) {
      return securityHeaders(handleError(err), url);
    }
  }
  return securityHeaders(problem(404, 'المسار غير موجود', 'route_not_found'), url);
}

export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    const url = new URL(request.url);
    if (url.pathname.startsWith('/api/')) {
      if (request.method === 'OPTIONS') return new Response(null, { status: 204 });
      return handleApi(env, request, url);
    }
    const assetResponse = await env.ASSETS.fetch(request);
    if (assetResponse.status === 404 && !url.pathname.includes('.')) {
      const indexRequest = new Request(new URL('/index.html', url), request);
      return securityHeaders(await env.ASSETS.fetch(indexRequest), url);
    }
    return securityHeaders(assetResponse, url);
  },

  async scheduled(_event: ScheduledController, env: Env, ctx: ExecutionContext): Promise<void> {
    ctx.waitUntil(
      drainJobs(env, 5).then((result) => {
        if (result.processed || result.failed) console.log('cron_jobs', JSON.stringify(result));
      }),
    );
  },
} satisfies ExportedHandler<Env>;

export { HttpError, json };
