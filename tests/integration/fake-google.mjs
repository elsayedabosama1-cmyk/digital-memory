// A stand-in for Google's OAuth, userinfo and Photos Picker endpoints, used by the
// integration tests so the import path can be exercised without a real Google account.
import http from 'node:http';
import crypto from 'node:crypto';

export const FAKE_GOOGLE_PORT = 8799;
export const FAKE_GOOGLE_BASE = `http://127.0.0.1:${FAKE_GOOGLE_PORT}`;

// One pixel PNG and a tiny fake mp4 payload: the app sniffs bytes, not names.
export const PNG_BYTES = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==',
  'base64',
);
export const PNG_BYTES_TWIN = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==',
  'base64',
);
export const PNG_BYTES_TWELVE_A = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==',
  'base64',
);
export const PNG_BYTES_TWELVE_B = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z1APAAUAiQGAO0l0WQAAAABJRU5ErkJggg==',
  'base64',
);
export const PNG_BYTES_DEDUPE_A = Buffer.from('RE0tREVEVVBFLUEAAQIDBAUGBwgJCgsMDQ4PEBESEw==', 'base64');
export const PNG_BYTES_DEDUPE_B = Buffer.from('RE0tREVEVVBFLUIUFRYXGBkaGxwdHh8gISIjJCUmJw==', 'base64');
export const PNG_BYTES_DEDUPE_C = Buffer.from('RE0tREVEVVBFLUMoKSorLC0uLzAxMjM0NTY3ODk6Ow==', 'base64');
export const PNG_BYTES_DEDUPE_D = Buffer.from('RE0tREVEVVBFLUQ8PT4/QEFCQ0RFRkdISUpLTE1OTw==', 'base64');
export const MP4_BYTES = Buffer.concat([
  Buffer.from([0, 0, 0, 0x18]),
  Buffer.from('ftypisom'),
  Buffer.from([0, 0, 2, 0]),
  Buffer.from('isomiso2'),
  Buffer.alloc(64, 1),
]);

// Signing material for Google ID tokens: the worker verifies them against this JWKS,
// so the tests exercise the real signature check rather than a bypass.
const signingKey = crypto.generateKeyPairSync('rsa', { modulusLength: 2048 });
const wrongKey = crypto.generateKeyPairSync('rsa', { modulusLength: 2048 });
const publicJwk = { ...signingKey.publicKey.export({ format: 'jwk' }), kid: 'test-key-1', alg: 'RS256', use: 'sig' };

function base64Url(input) {
  return Buffer.from(input).toString('base64').replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

function signIdToken(claims, key = signingKey.privateKey) {
  const header = base64Url(JSON.stringify({ alg: 'RS256', kid: 'test-key-1', typ: 'JWT' }));
  const payload = base64Url(JSON.stringify(claims));
  const signature = crypto.sign('RSA-SHA256', Buffer.from(`${header}.${payload}`), key);
  return `${header}.${payload}.${base64Url(signature)}`;
}

export function startFakeGoogle() {
  const state = {
    accounts: {
      'code-alice': { sub: 'sub-alice', email: 'alice@example.com', name: 'Alice', refresh: 'rt-alice' },
      'code-bob': { sub: 'sub-bob', email: 'bob@example.com', name: 'Bob', refresh: 'rt-bob' },
    },
    tokens: new Map(),
    sessions: new Map(),
    idTokenOverrides: null,
    idTokenWrongKey: false,
    items: new Map(),
    failNextDownload: new Set(),
    requests: [],
  };

  const server = http.createServer((req, res) => {
    const url = new URL(req.url, FAKE_GOOGLE_BASE);
    const chunks = [];
    req.on('data', (chunk) => chunks.push(chunk));
    req.on('end', () => {
      const bodyText = Buffer.concat(chunks).toString('utf8');
      state.requests.push({ method: req.method, path: url.pathname, query: url.search, body: bodyText });
      const send = (status, payload) => {
        res.writeHead(status, { 'content-type': 'application/json' });
        res.end(JSON.stringify(payload));
      };
      const bearer = (req.headers.authorization || '').replace('Bearer ', '');
      const who = state.tokens.get(bearer);

      if (url.pathname === '/token') {
        const params = new URLSearchParams(bodyText);
        if (params.get('grant_type') === 'authorization_code') {
          const account = state.accounts[params.get('code')];
          if (!account) return send(400, { error: 'invalid_grant' });
          if (!params.get('code_verifier')) return send(400, { error: 'invalid_request', error_description: 'missing verifier' });
          const access = `at-${account.sub}-${Math.random().toString(36).slice(2, 8)}`;
          state.tokens.set(access, account.sub);
          const issuedAt = Math.floor(Date.now() / 1000);
          const claims = {
            iss: 'https://accounts.google.com',
            aud: 'test-client-id',
            sub: account.sub,
            email: account.email,
            email_verified: true,
            name: account.name,
            iat: issuedAt,
            exp: issuedAt + 3600,
            ...(state.idTokenOverrides || {}),
          };
          return send(200, {
            access_token: access,
            refresh_token: account.refresh,
            expires_in: 3600,
            scope: 'https://www.googleapis.com/auth/photospicker.mediaitems.readonly openid email profile',
            id_token: signIdToken(claims, state.idTokenWrongKey ? wrongKey.privateKey : signingKey.privateKey),
          });
        }
        if (params.get('grant_type') === 'refresh_token') {
          const refresh = params.get('refresh_token');
          const account = Object.values(state.accounts).find((item) => item.refresh === refresh);
          if (!account) return send(400, { error: 'invalid_grant' });
          const access = `at-${account.sub}-${Math.random().toString(36).slice(2, 8)}`;
          state.tokens.set(access, account.sub);
          return send(200, { access_token: access, expires_in: 3600 });
        }
        return send(400, { error: 'unsupported_grant_type' });
      }

      if (url.pathname === '/jwks') {
        return send(200, { keys: [publicJwk] });
      }

      if (url.pathname === '/userinfo') {
        if (!who) return send(401, { error: 'invalid_token' });
        const account = Object.values(state.accounts).find((item) => item.sub === who);
        return send(200, { sub: account.sub, email: account.email, name: account.name });
      }

      if (url.pathname === '/revoke') return send(200, {});

      if (url.pathname === '/v1/sessions' && req.method === 'POST') {
        if (!who) return send(401, { error: 'invalid_token' });
        const id = `sess-${Math.random().toString(36).slice(2, 8)}`;
        state.sessions.set(id, { sub: who, items: [] });
        return send(200, { id, pickerUri: `${FAKE_GOOGLE_BASE}/picker/${id}`, mediaItemsSet: false, expireTime: new Date(Date.now() + 3600_000).toISOString() });
      }

      if (url.pathname.startsWith('/v1/sessions/')) {
        const id = url.pathname.split('/').pop();
        const session = state.sessions.get(id);
        if (!session) return send(404, { error: 'not_found' });
        return send(200, { id, mediaItemsSet: session.items.length > 0, expireTime: new Date(Date.now() + 3600_000).toISOString() });
      }

      if (url.pathname === '/v1/mediaItems') {
        const session = state.sessions.get(url.searchParams.get('sessionId'));
        if (!session) return send(404, { error: 'not_found' });
        return send(200, {
          mediaItems: session.items.map((item) => ({
            id: item.id,
            type: item.type,
            createTime: item.createTime,
            mediaFile: {
              baseUrl: `${FAKE_GOOGLE_BASE}/media/${item.id}`,
              mimeType: item.mimeType,
              filename: item.filename,
              mediaFileMetadata: { width: item.width ?? 1, height: item.height ?? 1 },
            },
          })),
        });
      }

      if (url.pathname.startsWith('/media/')) {
        const id = url.pathname.slice('/media/'.length).replace(/=.*$/, '');
        if (state.failNextDownload.has(id)) {
          state.failNextDownload.delete(id);
          return send(500, { error: 'temporary_download_failure' });
        }
        const item = [...state.items.values()].find((entry) => entry.id === id);
        if (!item) return send(404, { error: 'not_found' });
        res.writeHead(200, { 'content-type': item.mimeType });
        return res.end(item.bytes);
      }

      return send(404, { error: 'not_found' });
    });
  });

  return new Promise((resolve) => {
    server.listen(FAKE_GOOGLE_PORT, '127.0.0.1', () => resolve({ server, state }));
  });
}
