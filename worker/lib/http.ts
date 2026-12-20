export class HttpError extends Error {
  status: number;
  code: string;
  details?: unknown;
  constructor(status: number, message: string, code = 'error', details?: unknown) {
    super(message);
    this.status = status;
    this.code = code;
    this.details = details;
  }
}

const baseHeaders: Record<string, string> = {
  'content-type': 'application/json; charset=utf-8',
  'cache-control': 'no-store',
  'x-content-type-options': 'nosniff',
  'referrer-policy': 'no-referrer',
};

export function json(data: unknown, init: ResponseInit = {}): Response {
  const headers = new Headers(baseHeaders);
  if (init.headers) new Headers(init.headers).forEach((v, k) => headers.set(k, v));
  return new Response(JSON.stringify(data), { ...init, headers });
}

export function problem(status: number, message: string, code = 'error', details?: unknown): Response {
  return json({ error: { code, message, details } }, { status });
}

export function handleError(err: unknown): Response {
  if (err instanceof HttpError) return problem(err.status, err.message, err.code, err.details);
  const message = err instanceof Error ? err.message : String(err);
  console.error('unhandled', message);
  return problem(500, 'حدث خطأ غير متوقع في الخادم', 'internal_error');
}

export async function readJson<T>(req: Request): Promise<T> {
  const type = req.headers.get('content-type') || '';
  if (!type.includes('application/json')) throw new HttpError(415, 'نوع المحتوى يجب أن يكون JSON', 'unsupported_media_type');
  const text = await req.text();
  if (text.length > 2_000_000) throw new HttpError(413, 'حجم الطلب كبير جدًا', 'payload_too_large');
  try {
    return JSON.parse(text) as T;
  } catch {
    throw new HttpError(400, 'صيغة JSON غير صحيحة', 'bad_json');
  }
}

export function cookieValue(req: Request, name: string): string | null {
  const header = req.headers.get('cookie');
  if (!header) return null;
  for (const part of header.split(';')) {
    const [k, ...rest] = part.trim().split('=');
    if (k === name) return decodeURIComponent(rest.join('='));
  }
  return null;
}

export function sessionCookie(value: string, maxAgeSeconds: number, secure: boolean): string {
  const parts = [
    `dm_session=${encodeURIComponent(value)}`,
    'Path=/',
    'HttpOnly',
    'SameSite=Lax',
    `Max-Age=${maxAgeSeconds}`,
  ];
  if (secure) parts.push('Secure');
  return parts.join('; ');
}

export function clearSessionCookie(secure: boolean): string {
  return sessionCookie('', 0, secure);
}

export function clientIp(req: Request): string {
  return req.headers.get('cf-connecting-ip') || req.headers.get('x-forwarded-for') || 'unknown';
}

export function assertSameOriginMutation(req: Request, url: URL): void {
  if (req.method === 'GET' || req.method === 'HEAD' || req.method === 'OPTIONS') return;
  const marker = req.headers.get('x-dm-client');
  if (marker !== '1') throw new HttpError(403, 'طلب غير موثوق: ترويسة العميل مفقودة', 'csrf_guard');
  const origin = req.headers.get('origin');
  if (origin) {
    const allowed = new URL(url.origin);
    try {
      if (new URL(origin).host !== allowed.host) throw new HttpError(403, 'أصل الطلب غير مطابق', 'bad_origin');
    } catch {
      throw new HttpError(403, 'أصل الطلب غير صالح', 'bad_origin');
    }
  }
}
