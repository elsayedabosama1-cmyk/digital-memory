export interface AiBinding {
  run(model: string, input: unknown, options?: unknown): Promise<unknown>;
}

export interface Env {
  DB: D1Database;
  FILES?: R2Bucket;
  AI: AiBinding;
  ASSETS: { fetch(request: Request): Promise<Response> };
  SESSION_SECRET: string;
  ENROLL_CODE: string;
  /** Comma separated list of Google accounts allowed to sign in. Only these get a session. */
  OWNER_EMAIL?: string;
  GOOGLE_JWKS_URL?: string;
  GOOGLE_SIGNIN_REDIRECT_URI?: string;
  ENVIRONMENT?: string;
  GOOGLE_CLIENT_ID?: string;
  GOOGLE_CLIENT_SECRET?: string;
  GOOGLE_API_BASE?: string;
  GOOGLE_AUTH_BASE?: string;
  GOOGLE_REDIRECT_URI?: string;
  GOOGLE_PHOTOS_BASE?: string;
  GOOGLE_USERINFO_URL?: string;
}

export interface Session {
  sessionId: string;
  userId: string;
  deviceId: string;
  userName: string;
  deviceLabel: string;
}

export interface Ctx {
  env: Env;
  req: Request;
  url: URL;
  session: Session | null;
  params: Record<string, string>;
}
