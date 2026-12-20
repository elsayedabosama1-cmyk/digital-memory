// worker/lib/http.ts
var HttpError = class extends Error {
  status;
  code;
  details;
  constructor(status, message, code = "error", details) {
    super(message);
    this.status = status;
    this.code = code;
    this.details = details;
  }
};
var baseHeaders = {
  "content-type": "application/json; charset=utf-8",
  "cache-control": "no-store",
  "x-content-type-options": "nosniff",
  "referrer-policy": "no-referrer"
};
function json(data, init = {}) {
  const headers = new Headers(baseHeaders);
  if (init.headers) new Headers(init.headers).forEach((v, k) => headers.set(k, v));
  return new Response(JSON.stringify(data), { ...init, headers });
}
function problem(status, message, code = "error", details) {
  return json({ error: { code, message, details } }, { status });
}
function handleError(err) {
  if (err instanceof HttpError) return problem(err.status, err.message, err.code, err.details);
  const message = err instanceof Error ? err.message : String(err);
  console.error("unhandled", message);
  return problem(500, "\u062D\u062F\u062B \u062E\u0637\u0623 \u063A\u064A\u0631 \u0645\u062A\u0648\u0642\u0639 \u0641\u064A \u0627\u0644\u062E\u0627\u062F\u0645", "internal_error");
}
async function readJson(req) {
  const type = req.headers.get("content-type") || "";
  if (!type.includes("application/json")) throw new HttpError(415, "\u0646\u0648\u0639 \u0627\u0644\u0645\u062D\u062A\u0648\u0649 \u064A\u062C\u0628 \u0623\u0646 \u064A\u0643\u0648\u0646 JSON", "unsupported_media_type");
  const text = await req.text();
  if (text.length > 2e6) throw new HttpError(413, "\u062D\u062C\u0645 \u0627\u0644\u0637\u0644\u0628 \u0643\u0628\u064A\u0631 \u062C\u062F\u064B\u0627", "payload_too_large");
  try {
    return JSON.parse(text);
  } catch {
    throw new HttpError(400, "\u0635\u064A\u063A\u0629 JSON \u063A\u064A\u0631 \u0635\u062D\u064A\u062D\u0629", "bad_json");
  }
}
function cookieValue(req, name) {
  const header = req.headers.get("cookie");
  if (!header) return null;
  for (const part of header.split(";")) {
    const [k, ...rest] = part.trim().split("=");
    if (k === name) return decodeURIComponent(rest.join("="));
  }
  return null;
}
function sessionCookie(value, maxAgeSeconds, secure) {
  const parts = [
    `dm_session=${encodeURIComponent(value)}`,
    "Path=/",
    "HttpOnly",
    "SameSite=Lax",
    `Max-Age=${maxAgeSeconds}`
  ];
  if (secure) parts.push("Secure");
  return parts.join("; ");
}
function clearSessionCookie(secure) {
  return sessionCookie("", 0, secure);
}
function clientIp(req) {
  return req.headers.get("cf-connecting-ip") || req.headers.get("x-forwarded-for") || "unknown";
}
function assertSameOriginMutation(req, url) {
  if (req.method === "GET" || req.method === "HEAD" || req.method === "OPTIONS") return;
  const marker = req.headers.get("x-dm-client");
  if (marker !== "1") throw new HttpError(403, "\u0637\u0644\u0628 \u063A\u064A\u0631 \u0645\u0648\u062B\u0648\u0642: \u062A\u0631\u0648\u064A\u0633\u0629 \u0627\u0644\u0639\u0645\u064A\u0644 \u0645\u0641\u0642\u0648\u062F\u0629", "csrf_guard");
  const origin = req.headers.get("origin");
  if (origin) {
    const allowed = new URL(url.origin);
    try {
      if (new URL(origin).host !== allowed.host) throw new HttpError(403, "\u0623\u0635\u0644 \u0627\u0644\u0637\u0644\u0628 \u063A\u064A\u0631 \u0645\u0637\u0627\u0628\u0642", "bad_origin");
    } catch {
      throw new HttpError(403, "\u0623\u0635\u0644 \u0627\u0644\u0637\u0644\u0628 \u063A\u064A\u0631 \u0635\u0627\u0644\u062D", "bad_origin");
    }
  }
}
export {
  HttpError,
  assertSameOriginMutation,
  clearSessionCookie,
  clientIp,
  cookieValue,
  handleError,
  json,
  problem,
  readJson,
  sessionCookie
};
