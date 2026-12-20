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
  ENVIRONMENT?: string;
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
