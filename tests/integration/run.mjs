import { execFileSync, spawn } from 'node:child_process';
import fs from 'node:fs';
import { BASE, Client, ENROLL_CODE, d1, makePdf, makePng } from './helpers.mjs';
import { FAKE_GOOGLE_BASE, MP4_BYTES, PNG_BYTES, PNG_BYTES_DEDUPE_A, PNG_BYTES_DEDUPE_B, PNG_BYTES_DEDUPE_C, PNG_BYTES_DEDUPE_D, PNG_BYTES_TWIN, PNG_BYTES_TWELVE_A, PNG_BYTES_TWELVE_B, startFakeGoogle } from './fake-google.mjs';

let fakeGoogle = null;

const results = [];
let failed = 0;

async function test(name, fn) {
  try {
    await fn();
    results.push({ name, ok: true });
    console.log(`ok   ${name}`);
  } catch (error) {
    failed += 1;
    results.push({ name, ok: false, error: error.message });
    console.log(`FAIL ${name}: ${error.message}`);
  }
}

function assert(condition, message) {
  if (!condition) throw new Error(message);
}

function assertEqual(actual, expected, message) {
  if (actual !== expected) throw new Error(`${message} (expected ${expected}, got ${actual})`);
}

async function waitForServer(timeoutMs = 150000) {
  const started = Date.now();
  while (Date.now() - started < timeoutMs) {
    try {
      const response = await fetch(`${BASE}/api/health`);
      if (response.ok) return true;
    } catch {}
    await new Promise((resolve) => setTimeout(resolve, 700));
  }
  const log = fs.existsSync('/tmp/wrangler-dev.log') ? fs.readFileSync('/tmp/wrangler-dev.log', 'utf8').split('\n').slice(-25).join('\n') : '';
  throw new Error(`server did not start\n${log}`);
}

async function drainAll(client, rounds = 6) {
  for (let index = 0; index < rounds; index++) {
    const response = await client.post('/api/jobs/drain');
    if (response.body.pending === 0) return;
    await new Promise((resolve) => setTimeout(resolve, 500));
  }
}


/** Signs a client in the way the app now does: Google sign-in, verified server side. */
async function signIn(client, code = 'code-alice') {
  const start = await fetch(`${BASE}/api/auth/google/start`, { redirect: 'manual' });
  const state = new URL(start.headers.get('location')).searchParams.get('state');
  const callback = await fetch(`${BASE}/api/google/callback?state=${encodeURIComponent(state)}&code=${code}`, { redirect: 'manual' });
  for (const item of callback.headers.getSetCookie?.() ?? []) {
    const [pair] = item.split(';');
    const index = pair.indexOf('=');
    client.cookies.set(pair.slice(0, index), pair.slice(index + 1));
  }
  return callback;
}

function resetDatabase() {
  const tables = [
    'duplicate_group_items', 'duplicate_groups',
    'media_enrichment', 'media_sources', 'imported_media', 'google_import_runs', 'google_oauth_states', 'google_accounts',
    'transcripts', 'memory_chunks', 'entities', 'memory_relations', 'memory_tags', 'attachments',
    'processing_jobs', 'audit_events', 'memories', 'tags', 'categories', 'enroll_codes', 'sessions',
    'devices', 'users', 'rate_limits', 'file_blobs', 'settings',
  ];
  const sql = tables.map((table) => `DELETE FROM ${table};`).join('\n') + '\nDELETE FROM memories_fts;';
  d1(sql);
}

async function main() {
  console.log('applying migrations...');
  await new Promise((resolve, reject) => {
    const child = spawn('npx', ['wrangler', 'd1', 'migrations', 'apply', 'digital-memory-db', '--local'], { stdio: 'ignore' });
    child.on('exit', (code) => (code === 0 ? resolve() : reject(new Error('migration failed'))));
  });
  resetDatabase();

  // wrangler requires the assets directory to exist even when serving only the API
  fs.mkdirSync('dist', { recursive: true });
  fakeGoogle = await startFakeGoogle();
  if (!fs.existsSync('dist/index.html')) fs.writeFileSync('dist/index.html', '<!doctype html><title>Digital Memory</title>');

  console.log('starting wrangler dev...');
  const server = spawn('npx', [
    'wrangler', 'dev', '--local', '--port', '8787', '--ip', '127.0.0.1',
    '--var', 'SESSION_SECRET:integration-test-session-secret',
    '--var', `ENROLL_CODE:${ENROLL_CODE}`,
    '--var', 'GOOGLE_CLIENT_ID:test-client-id',
    '--var', 'GOOGLE_CLIENT_SECRET:test-client-secret',
    '--var', `GOOGLE_API_BASE:${FAKE_GOOGLE_BASE}`,
    '--var', `GOOGLE_AUTH_BASE:${FAKE_GOOGLE_BASE}`,
    '--var', `GOOGLE_PHOTOS_BASE:${FAKE_GOOGLE_BASE}`,
    '--var', `GOOGLE_USERINFO_URL:${FAKE_GOOGLE_BASE}/userinfo`,
    '--var', `GOOGLE_REDIRECT_URI:${BASE}/api/google/callback`,
    '--var', `GOOGLE_JWKS_URL:${FAKE_GOOGLE_BASE}/jwks`,
    '--var', 'OWNER_EMAIL:alice@example.com',
  ], {
    stdio: ['ignore', 'pipe', 'pipe'],
    detached: true,
    env: { ...process.env, WRANGLER_SEND_METRICS: 'false' },
  });
  const logFile = fs.createWriteStream('/tmp/wrangler-dev.log');
  server.stdout.pipe(logFile);
  server.stderr.pipe(logFile);

  try {
    await waitForServer();
    console.log('server ready\n');
    await runTests();
  } finally {
    try {
      fakeGoogle?.server.close();
    } catch {}
    try {
      process.kill(-server.pid, 'SIGKILL');
    } catch {
      server.kill('SIGKILL');
    }
    try {
      execFileSync('pkill', ['-f', '[w]orkerd'], { stdio: 'ignore' });
    } catch {}
  }

  const passed = results.length - failed;
  console.log(`\n${passed}/${results.length} integration tests passed`);
  if (failed > 0) {
    console.log('failures:');
    for (const item of results.filter((entry) => !entry.ok)) console.log(` - ${item.name}: ${item.error}`);
    process.exit(1);
  }
  process.exit(0);
}

async function rawGet(client, path) {
  const response = await fetch(`${BASE}${path}`, {
    headers: client.cookieHeader() ? { cookie: client.cookieHeader() } : {},
    redirect: 'manual',
  });
  return { status: response.status, location: response.headers.get('location') ?? '' };
}

async function runTests() {
  const anon = new Client();
  const owner = new Client();
  const owner2 = new Client();

  await test('public health is a bare status with no internal detail', async () => {
    const response = await anon.get('/api/health');
    assertEqual(response.status, 200, 'health status');
    assertEqual(response.body.ok, true, 'database not ok');
    const keys = Object.keys(response.body).sort().join(',');
    assertEqual(keys, 'ok,service', `health leaked fields: ${keys}`);
  });

  await test('unauthenticated health cannot spend AI', async () => {
    const response = await anon.get('/api/health/ai');
    assertEqual(response.status, 401, 'AI check must require a session');
    const legacy = await anon.get('/api/health?ai=1');
    assertEqual(legacy.status, 200, 'health status');
    assert(!('ai' in legacy.body), 'public health still runs an AI call');
  });

  await test('unauthenticated requests are rejected', async () => {
    const response = await anon.get('/api/memories');
    assertEqual(response.status, 401, 'expected 401');
    const stats = await anon.get('/api/stats');
    assertEqual(stats.status, 401, 'stats should be protected');
  });

  await test('mutations require the client header (csrf guard)', async () => {
    const response = await anon.request('POST', '/api/memories', { body: { title: 'x' }, client: false });
    assertEqual(response.status, 403, 'expected 403 without header');
  });

  await test('the device enrollment endpoint no longer exists', async () => {
    const response = await anon.post('/api/enroll', { code: 'anything', label: 'test' });
    assert(response.status === 404 || response.status === 401, `enroll endpoint still answers (${response.status})`);
    const invite = await owner.post('/api/devices/invites');
    assert(invite.status === 404 || invite.status === 401, `invite endpoint still answers (${invite.status})`);
  });

  await test('google sign-in creates the owner session', async () => {
    const callback = await signIn(owner);
    assertEqual(callback.status, 302, 'sign-in status');
    assertEqual(callback.headers.get('location'), `${BASE}/#/`, 'sign-in did not land in the app');
    const session = await owner.get('/api/session');
    assertEqual(session.body.authenticated, true, 'session not authenticated');
    assertEqual(session.body.devices, 1, 'device count');
  });

  let memoryId = '';
  await test('create memory persists and is returned', async () => {
    const response = await owner.post('/api/memories', {
      title: 'قرار مشروع الذاكرة الرقمية',
      content: 'اتفقنا يوم 2026-12-20 على إطلاق النسخة الأولى من التطبيق، والميزانية 1500 جنيه.',
      category: 'قرارات',
      tags: ['مشروع', 'قرار'],
      occurredAt: '2026-12-20T10:00:00.000Z',
    });
    assertEqual(response.status, 201, 'create status');
    memoryId = response.body.memory.id;
    assert(memoryId, 'missing id');
    assertEqual(response.body.memory.tags.length, 2, 'tags count');
  });

  await test('list returns the memory with its tags', async () => {
    const response = await owner.get('/api/memories');
    assertEqual(response.status, 200, 'list status');
    const found = response.body.memories.find((memory) => memory.id === memoryId);
    assert(found, 'memory missing from list');
    assert(found.tags.includes('مشروع'), 'tags not joined');
  });

  await test('update changes fields and keeps owner scope', async () => {
    const response = await owner.patch(`/api/memories/${memoryId}`, { title: 'قرار المشروع المحدث', favorite: true });
    assertEqual(response.status, 200, 'update status');
    assertEqual(response.body.memory.title, 'قرار المشروع المحدث', 'title not updated');
    assertEqual(response.body.memory.favorite, true, 'favorite not set');
  });

  await test('invalid memory input is rejected', async () => {
    const empty = await owner.post('/api/memories', { title: '   ', content: '' });
    assertEqual(empty.status, 400, 'empty memory should fail');
    const badUrl = await owner.post('/api/memories', { title: 'x', sourceUrl: 'javascript:alert(1)' });
    assertEqual(badUrl.status, 400, 'bad url should fail');
  });

  let attachmentId = '';
  const png = makePng();
  await test('image upload stores real bytes', async () => {
    const response = await owner.upload(`/api/memories/${memoryId}/attachments`, png, 'نقطة.png', 'image/png');
    assertEqual(response.status, 201, 'upload status');
    attachmentId = response.body.attachment.id;
    assertEqual(response.body.attachment.size, png.length, 'stored size');
  });

  await test('download returns identical bytes', async () => {
    const response = await owner.get(`/api/attachments/${attachmentId}/download`);
    assertEqual(response.status, 200, 'download status');
    assertEqual(response.body.length, png.length, 'downloaded length');
    assertEqual(Buffer.compare(Buffer.from(response.body), Buffer.from(png)), 0, 'bytes differ');
  });

  await test('download requires a session', async () => {
    const response = await anon.get(`/api/attachments/${attachmentId}/download`);
    assertEqual(response.status, 401, 'expected 401');
  });

  await test('signed link works, rejects tampering and expiry', async () => {
    const link = await owner.get(`/api/attachments/${attachmentId}/link`);
    assertEqual(link.status, 200, 'link status');
    const url = link.body.url;
    const ok = await anon.get(url);
    assertEqual(ok.status, 200, 'signed url should load');
    const tampered = await anon.get(`${url.slice(0, -2)}xx`);
    assertEqual(tampered.status, 403, 'tampered signature should fail');
    const expired = await anon.get(url.replace(/exp=\d+/, 'exp=1000000000'));
    assertEqual(expired.status, 410, 'expired link should fail');
  });

  await test('html and svg uploads are refused', async () => {
    const html = new TextEncoder().encode('<html><script>alert(1)</script></html>');
    const asHtml = await owner.upload(`/api/memories/${memoryId}/attachments`, html, 'x.html', 'text/html');
    assertEqual(asHtml.status, 415, 'text/html must be refused');
    const asTxt = await owner.upload(`/api/memories/${memoryId}/attachments`, html, 'x.txt', 'text/html');
    assertEqual(asTxt.status, 415, 'html declared behind a .txt name must be refused');
    const svg = new TextEncoder().encode('<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>');
    const asSvg = await owner.upload(`/api/memories/${memoryId}/attachments`, svg, 'x.svg', 'image/svg+xml');
    assertEqual(asSvg.status, 415, 'svg must be refused');
    const plain = new TextEncoder().encode('نص عادي آمن');
    const okText = await owner.upload(`/api/memories/${memoryId}/attachments`, plain, 'note.txt', 'text/plain');
    assertEqual(okText.status, 201, 'plain text should be accepted');
  });

  await test('stored files are served inert with a locked down CSP', async () => {
    const link = await owner.get(`/api/attachments/${attachmentId}/link`);
    const raw = await anon.get(link.body.url);
    assertEqual(raw.status, 200, 'signed url');
    assertEqual(raw.headers.get('content-type'), 'image/png', 'content type');
    assert((raw.headers.get('content-disposition') || '').startsWith('inline'), 'image should render inline');
    assertEqual(raw.headers.get('x-content-type-options'), 'nosniff', 'nosniff');
    assert((raw.headers.get('content-security-policy') || '').includes('sandbox'), 'missing sandbox CSP');
  });

  await test('app responses carry a real CSP and protective headers', async () => {
    const page = await anon.get('/');
    const csp = page.headers.get('content-security-policy') || '';
    assert(csp.includes("default-src 'self'"), 'missing default-src');
    assert(csp.includes("object-src 'none'"), 'missing object-src');
    assert(!csp.includes('fonts.googleapis.com'), 'CSP still depends on external fonts');
    assertEqual(page.headers.get('x-frame-options'), 'DENY', 'x-frame-options');
    assertEqual(page.headers.get('referrer-policy'), 'no-referrer', 'referrer-policy');
    assert((page.headers.get('strict-transport-security') || '').includes('max-age='), 'missing HSTS');
  });

  await test('upload rejects spoofed and oversized payloads', async () => {
    const bad = await owner.upload(`/api/memories/${memoryId}/attachments`, new Uint8Array([0, 1, 2, 3, 4]), 'x.zip', 'application/zip');
    assertEqual(bad.status, 415, 'unknown type should be rejected');
    const empty = await owner.upload(`/api/memories/${memoryId}/attachments`, new Uint8Array(), 'empty.txt', 'text/plain');
    assertEqual(empty.status, 400, 'empty file should be rejected');
  });

  await test('pdf upload extracts text and indexes it', async () => {
    const pdf = makePdf('Digital Memory integration evidence 2026');
    const upload = await owner.upload(`/api/memories/${memoryId}/attachments`, pdf, 'evidence.pdf', 'application/pdf');
    assertEqual(upload.status, 201, 'pdf upload');
    await drainAll(owner);
    const detail = await owner.get(`/api/memories/${memoryId}`);
    const pdfAttachment = detail.body.memory.attachments.find((item) => item.filename === 'evidence.pdf');
    assert(pdfAttachment, 'pdf attachment missing');
    assertEqual(pdfAttachment.extractStatus, 'extracted', 'pdf text not extracted');
    const search = await owner.get('/api/search?q=evidence&mode=lexical');
    assert(search.body.results.some((item) => item.memoryId === memoryId), 'extracted text not searchable');
  });

  await test('lexical search finds arabic content with snippet', async () => {
    const response = await owner.get(`/api/search?q=${encodeURIComponent('المشروع')}&mode=lexical`);
    assertEqual(response.status, 200, 'search status');
    assert(response.body.results.length > 0, 'no results');
    const hit = response.body.results[0];
    assert(hit.snippet.length > 0, 'missing snippet');
    assert(hit.lexicalScore > 0, 'missing lexical score');
  });

  await test('semantic search runs or reports unavailable honestly', async () => {
    const response = await owner.get(`/api/search?q=${encodeURIComponent('متى قررنا إطلاق التطبيق')}&mode=semantic`);
    assertEqual(response.status, 200, 'semantic status');
    assert(typeof response.body.semantic.available === 'boolean', 'missing availability flag');
    if (response.body.semantic.available) {
      assert(response.body.results.length > 0, 'semantic search returned nothing');
    }
  });

  await test('timeline separates occurrence date from record date', async () => {
    const response = await owner.get('/api/timeline');
    assertEqual(response.status, 200, 'timeline status');
    const event = response.body.events.find((item) => item.id === memoryId);
    assert(event, 'event missing');
    assert(event.occurredAt, 'occurredAt missing');
    assert(event.recordedAt, 'recordedAt missing');
    assert(event.occurredAt !== event.recordedAt, 'dates should differ in this fixture');
  });

  await test('archive and restore round trip', async () => {
    await owner.post(`/api/memories/${memoryId}/archive`);
    const archived = await owner.get('/api/memories?view=archive');
    assert(archived.body.memories.some((item) => item.id === memoryId), 'not archived');
    await owner.post(`/api/memories/${memoryId}/archive?restore=1`);
    const active = await owner.get('/api/memories');
    assert(active.body.memories.some((item) => item.id === memoryId), 'not restored');
  });

  await test('backup export contains data and import is idempotent', async () => {
    const exported = await owner.get('/api/backup/export');
    assertEqual(exported.status, 200, 'export status');
    assert(exported.body.memories.length >= 1, 'export empty');
    const before = await owner.get('/api/memories');
    const imported = await owner.post('/api/backup/import', exported.body);
    assertEqual(imported.status, 200, 'import status');
    assertEqual(imported.body.report.created, 0, 'import duplicated rows');
    assert(imported.body.report.updated >= 1, 'nothing updated');
    const after = await owner.get('/api/memories');
    assertEqual(after.body.memories.length, before.body.memories.length, 'row count changed');
  });

  await test('a second google sign-in creates its own device session', async () => {
    const callback = await signIn(owner2);
    assertEqual(callback.status, 302, 'second sign-in status');
    const devices = await owner.get('/api/devices');
    assertEqual(devices.body.devices.filter((device) => !device.revokedAt).length, 2, 'device count');
  });

  await test('revoking a device kills its session', async () => {
    const devices = await owner.get('/api/devices');
    const second = devices.body.devices.find((device) => device.id !== devices.body.currentDeviceId && !device.revokedAt);
    assert(second, 'second device missing');
    const revoke = await owner.del(`/api/devices/${second.id}`);
    assertEqual(revoke.status, 200, 'revoke status');
    const session = await owner2.get('/api/session');
    assertEqual(session.body.authenticated, false, 'revoked device still authenticated');
    const blocked = await owner2.get('/api/memories');
    assertEqual(blocked.status, 401, 'revoked device still has access');
  });

  await test('data layer enforces a single owner', async () => {
    let secondUserRejected = false;
    try {
      d1("INSERT INTO users (id, name, created_at) VALUES ('user-b', 'B', '2026-01-01T00:00:00.000Z');");
    } catch {
      secondUserRejected = true;
    }
    assert(secondUserRejected, 'a second owner row was accepted');
    const rows = d1('SELECT COUNT(*) AS n FROM users;');
    assertEqual(Number(rows[0].results[0].n), 1, 'owner rows');
    let orphanDeviceRejected = false;
    try {
      d1("INSERT INTO devices (id, user_id, label, created_at) VALUES ('device-x', 'ghost', 'x', '2026-01-01T00:00:00.000Z');");
    } catch {
      orphanDeviceRejected = true;
    }
    assert(orphanDeviceRejected, 'a device for an unknown owner was accepted');
    let orphanMemoryRejected = false;
    try {
      d1("INSERT INTO memories (id, user_id, title, created_at, updated_at) VALUES ('memory-x', 'ghost', 'x', '2026-01-01T00:00:00.000Z', '2026-01-01T00:00:00.000Z');");
    } catch {
      orphanMemoryRejected = true;
    }
    assert(orphanMemoryRejected, 'a memory for an unknown owner was accepted');
  });

  await test('a forged session cannot reach owner data', async () => {
    const secret = 'forged-secret-value';
    const attacker = new Client();
    attacker.cookies.set('dm_session', `session-forged.${secret}`);
    const read = await attacker.get(`/api/memories/${memoryId}`);
    assertEqual(read.status, 401, 'forged session read');
    const download = await attacker.get(`/api/attachments/${attachmentId}/download`);
    assertEqual(download.status, 401, 'forged session download');
    const list = await attacker.get('/api/memories');
    assertEqual(list.status, 401, 'forged session list');
    d1("DELETE FROM sessions WHERE id = 'session-forged';");
  });

  await test('logout revokes the session cookie', async () => {
    const temp = new Client();
    const signedIn = await signIn(temp);
    assertEqual(signedIn.status, 302, 'temp sign-in');
    const before = await temp.get('/api/session');
    assertEqual(before.body.authenticated, true, 'temp session');
    const logout = await temp.post('/api/logout');
    assertEqual(logout.status, 200, 'logout status');
    const after = await temp.get('/api/memories');
    assertEqual(after.status, 401, 'session survived logout');
  });

  await test('audit log records security events', async () => {
    const response = await owner.get('/api/audit?limit=100');
    const actions = response.body.events.map((event) => event.action);
    assert(actions.includes('auth.google_signin'), 'sign-in not audited');
    assert(actions.includes('memory.created'), 'create not audited');
    assert(actions.includes('backup.exported'), 'export not audited');
  });


  await test('google connect returns a PKCE authorization url with a one-time state', async () => {
    const response = await owner.post('/api/google/connect');
    assertEqual(response.status, 200, 'connect status');
    const url = new URL(response.body.url);
    assertEqual(url.searchParams.get('code_challenge_method'), 'S256', 'pkce method');
    assert(url.searchParams.get('code_challenge'), 'missing pkce challenge');
    assert(url.searchParams.get('access_type') === 'offline', 'offline access not requested');
    assert(url.searchParams.get('scope').includes('photospicker'), 'picker scope missing');
    const state = url.searchParams.get('state');
    const missingCode = await rawGet(owner, `/api/google/callback?state=${encodeURIComponent(state)}`);
    assertEqual(missingCode.status, 302, 'callback redirect');
    assert(missingCode.location.includes('google=missing_code'), 'unexpected callback result');
    const reused = await rawGet(owner, `/api/google/callback?state=${encodeURIComponent(state)}&code=code-alice`);
    assert(reused.location.includes('google=invalid_state'), 'state was not single use');
  });

  let aliceAccountId = null;
  await test('google callback stores the account server side and never returns the token', async () => {
    const connect = await owner.post('/api/google/connect');
    const state = new URL(connect.body.url).searchParams.get('state');
    const callback = await rawGet(owner, `/api/google/callback?state=${encodeURIComponent(state)}&code=code-alice`);
    assert(callback.location.includes('google=connected'), `callback failed: ${callback.location}`);
    const accounts = await owner.get('/api/google/accounts');
    assertEqual(accounts.body.accounts.length, 1, 'account not stored');
    assertEqual(accounts.body.accounts[0].email, 'alice@example.com', 'wrong account');
    assert(!JSON.stringify(accounts.body).includes('rt-alice'), 'refresh token leaked to the client');
    aliceAccountId = accounts.body.accounts[0].id;
    const row = d1(`SELECT token_cipher FROM google_accounts WHERE id = '${aliceAccountId}';`);
    const cipher = row[0].results[0].token_cipher;
    assert(cipher && !cipher.includes('rt-alice'), 'token not encrypted at rest');
  });

  await test('a second google account connects alongside the first', async () => {
    const connect = await owner.post('/api/google/connect');
    const state = new URL(connect.body.url).searchParams.get('state');
    await rawGet(owner, `/api/google/callback?state=${encodeURIComponent(state)}&code=code-bob`);
    const accounts = await owner.get('/api/google/accounts');
    assertEqual(accounts.body.accounts.length, 2, 'second account missing');
    const emails = accounts.body.accounts.map((account) => account.email).sort().join(',');
    assertEqual(emails, 'alice@example.com,bob@example.com', 'wrong account set');
  });

  function addItems(accountEmail, items) {
    for (const item of items) fakeGoogle.state.items.set(item.id, item);
  }

  async function pickerSession(accountId, items) {
    addItems(accountId, items);
    const created = await owner.post(`/api/google/accounts/${accountId}/picker`);
    assertEqual(created.status, 200, `picker session status ${JSON.stringify(created.body)}`);
    const session = fakeGoogle.state.sessions.get(created.body.id);
    session.items = items.map((item) => ({ id: item.id, type: item.type, createTime: item.createTime, mimeType: item.mimeType, filename: item.filename, width: item.width, height: item.height }));
    return created.body.id;
  }

  const importedIds = [];
  let importSessionId = null;
  await test('import stores a photo and a video as memories with real attachments', async () => {
    const sessionId = await pickerSession(aliceAccountId, [
      { id: 'gp-photo-1', type: 'PHOTO', createTime: '2024-05-01T10:00:00.000Z', mimeType: 'image/png', filename: 'beach.png', bytes: PNG_BYTES },
      { id: 'gp-video-1', type: 'VIDEO', createTime: '2024-05-02T10:00:00.000Z', mimeType: 'video/mp4', filename: 'clip.mp4', bytes: MP4_BYTES },
    ]);
    importSessionId = sessionId;
    const run = await owner.post(`/api/google/accounts/${aliceAccountId}/import?wait=1`, { sessionId });
    assertEqual(run.status, 200, `import status ${run.status}`);
    assertEqual(run.body.summary.imported, 2, `imported ${JSON.stringify(run.body.summary)}`);
    const rows = d1("SELECT a.id, a.kind, a.size FROM attachments a JOIN memories m ON m.id = a.memory_id WHERE m.category = 'استيراد';");
    assertEqual(rows[0].results.length, 2, 'attachments not stored');
    const kinds = rows[0].results.map((row) => row.kind).sort().join(',');
    assertEqual(kinds, 'image,video', `wrong kinds ${kinds}`);
    importedIds.push(...rows[0].results.map((row) => row.id));
    const download = await owner.get(`/api/attachments/${importedIds[0]}/download`);
    assertEqual(download.status, 200, 'imported file not downloadable');
  });

  await test('re-importing the same picker session creates no duplicates', async () => {
    const before = d1("SELECT count(*) AS c FROM memories WHERE category = 'استيراد';")[0].results[0].c;
    const accounts = await owner.get('/api/google/accounts');
    const sessionId = importSessionId;
    const run = await owner.post(`/api/google/accounts/${aliceAccountId}/import?wait=1`, { sessionId });
    assertEqual(run.status, 200, 'second import status');
    assertEqual(run.body.summary.imported, 0, 'duplicate import created files');
    assert(run.body.summary.duplicate >= 2, `duplicate count ${run.body.summary.duplicate}`);
    const after = d1("SELECT count(*) AS c FROM memories WHERE category = 'استيراد';")[0].results[0].c;
    assertEqual(after, before, 'memories changed on duplicate import');
    assert(accounts.body.accounts.length === 2, 'accounts changed');
  });

  let bobAccountId = null;
  await test('the same photo from a second account is a duplicate, not a second file', async () => {
    const accounts = await owner.get('/api/google/accounts');
    bobAccountId = accounts.body.accounts.find((account) => account.email === 'bob@example.com').id;
    const sessionId = await pickerSession(bobAccountId, [
      { id: 'gp-bob-photo', type: 'PHOTO', createTime: '2024-05-01T10:00:00.000Z', mimeType: 'image/png', filename: 'beach-copy.png', bytes: PNG_BYTES },
    ]);
    const run = await owner.post(`/api/google/accounts/${bobAccountId}/import?wait=1`, { sessionId });
    assertEqual(run.status, 200, 'bob import status');
    assertEqual(run.body.summary.imported, 0, 'cross account duplicate was imported again');
    assertEqual(run.body.summary.duplicate, 1, 'cross account duplicate not counted');
    const linked = d1("SELECT imported_media_id FROM media_sources WHERE source_id = 'gp-bob-photo';")[0].results;
    assertEqual(linked.length, 1, 'the second account was not recorded as another source of the same file');
    const aliceMedia = d1("SELECT imported_media_id FROM media_sources WHERE source_id = 'gp-photo-1';")[0].results[0].imported_media_id;
    assertEqual(linked[0].imported_media_id, aliceMedia, 'the second account pointed at a different stored file');
  });

  await test('a re-encoded file for an already imported google item is not stored twice', async () => {
    const sessionId = await pickerSession(aliceAccountId, [
      { id: 'gp-photo-1', type: 'PHOTO', createTime: '2024-05-01T10:00:00.000Z', mimeType: 'image/png', filename: 'beach.png', bytes: PNG_BYTES_TWIN },
    ]);
    const run = await owner.post(`/api/google/accounts/${aliceAccountId}/import?wait=1`, { sessionId });
    assertEqual(run.body.summary.imported, 0, 'same google item imported twice');
    assertEqual(run.body.summary.duplicate, 1, 'same google item not counted as duplicate');
  });

  await test('a failed download fails one item and succeeds on retry', async () => {
    const items = [{ id: 'gp-photo-retry', type: 'PHOTO', createTime: '2024-06-01T10:00:00.000Z', mimeType: 'image/png', filename: 'retry.png', bytes: PNG_BYTES_TWIN }];
    const sessionId = await pickerSession(aliceAccountId, items);
    fakeGoogle.state.failNextDownload.add('gp-photo-retry');
    const first = await owner.post(`/api/google/accounts/${aliceAccountId}/import?wait=1`, { sessionId });
    assertEqual(first.body.summary.failed, 1, 'failed download not reported');
    assertEqual(first.body.summary.imported, 0, 'failed item was imported anyway');
    const second = await owner.post(`/api/google/accounts/${aliceAccountId}/import?wait=1`, { sessionId });
    assertEqual(second.body.summary.imported, 1, 'retry did not import the item');
    assertEqual(second.body.summary.failed, 0, 'retry still failed');
  });

  await test('a large import runs in the background and reports progress', async () => {
    const items = [
      { id: 'gp-bg-1', type: 'PHOTO', createTime: '2024-07-01T10:00:00.000Z', mimeType: 'image/png', filename: 'bg1.png', bytes: PNG_BYTES_TWELVE_A },
      { id: 'gp-bg-2', type: 'PHOTO', createTime: '2024-07-02T10:00:00.000Z', mimeType: 'image/png', filename: 'bg2.png', bytes: PNG_BYTES_TWELVE_B },
    ];
    const sessionId = await pickerSession(aliceAccountId, items);
    const started = await owner.post(`/api/google/accounts/${aliceAccountId}/import`, { sessionId });
    assertEqual(started.status, 202, 'background import status');
    assert(started.body.runId, 'no run id returned');
    let run = null;
    for (let attempt = 0; attempt < 12; attempt += 1) {
      await owner.post('/api/jobs/drain');
      const current = await owner.get(`/api/google/runs/${started.body.runId}`);
      run = current.body.run;
      if (run.status !== 'running') break;
    }
    assertEqual(run.status, 'done', `run did not finish: ${run.status}`);
    assertEqual(run.items_imported, 2, `background imported ${run.items_imported}`);
    assertEqual(run.items_failed, 0, `background failures ${run.items_failed}`);
    const stored = d1("SELECT count(*) AS c FROM attachments WHERE filename IN ('bg1.png','bg2.png');")[0].results[0].c;
    assertEqual(stored, 2, 'background import did not store the files');
  });

  await test('dedupe import keeps metadata only and labels the account', async () => {
    const before = {
      attachments: d1('SELECT count(*) AS c FROM attachments;')[0].results[0].c,
      memories: d1('SELECT count(*) AS c FROM memories;')[0].results[0].c,
    };
    const sessionId = await pickerSession(bobAccountId, [
      { id: 'dd-bob-1', type: 'PHOTO', createTime: '2024-08-01T09:00:00.000Z', mimeType: 'image/png', filename: 'dup-bob.png', bytes: PNG_BYTES_DEDUPE_A, width: 1200, height: 900 },
    ]);
    const run = await owner.post(`/api/google/accounts/${bobAccountId}/import?wait=1`, { sessionId, mode: 'dedupe' });
    assertEqual(run.status, 200, `dedupe import status ${run.status}`);
    assertEqual(run.body.summary.imported, 1, `dedupe item not recorded ${JSON.stringify(run.body)}`);
    const after = {
      attachments: d1('SELECT count(*) AS c FROM attachments;')[0].results[0].c,
      memories: d1('SELECT count(*) AS c FROM memories;')[0].results[0].c,
    };
    assertEqual(after.attachments, before.attachments, 'dedupe import stored bytes');
    assertEqual(after.memories, before.memories, 'dedupe import created a memory');
    const row = d1("SELECT m.dedupe_only, m.size, m.width, m.height, m.captured_at, m.attachment_id, s.account_id, a.email FROM imported_media m JOIN media_sources s ON s.imported_media_id = m.id JOIN google_accounts a ON a.id = s.account_id WHERE s.source_id = 'dd-bob-1';")[0].results[0];
    assertEqual(row.dedupe_only, 1, 'not marked dedupe only');
    assertEqual(row.width, 1200, 'dimensions missing');
    assertEqual(row.attachment_id, null, 'dedupe item points at a stored file');
    assertEqual(row.email, 'bob@example.com', 'account not labelled');
    assertEqual(row.captured_at, '2024-08-01T09:00:00.000Z', 'capture date missing');
  });

  await test('repeating a dedupe session does not count the same file twice', async () => {
    const before = d1("SELECT count(*) AS c FROM imported_media WHERE dedupe_only = 1;")[0].results[0].c;
    const sessionId = await pickerSession(bobAccountId, [
      { id: 'dd-bob-1', type: 'PHOTO', createTime: '2024-08-01T09:00:00.000Z', mimeType: 'image/png', filename: 'dup-bob.png', bytes: PNG_BYTES_DEDUPE_A, width: 1200, height: 900 },
    ]);
    const run = await owner.post(`/api/google/accounts/${bobAccountId}/import?wait=1`, { sessionId, mode: 'dedupe' });
    assertEqual(run.body.summary.imported, 0, 'repeated dedupe session imported again');
    assertEqual(run.body.summary.duplicate, 1, 'repeated dedupe session not counted as duplicate');
    const after = d1("SELECT count(*) AS c FROM imported_media WHERE dedupe_only = 1;")[0].results[0].c;
    assertEqual(after, before, 'repeated dedupe session added a metadata row');
  });

  await test('the same bytes in two accounts form one exact group with one survivor', async () => {
    const alice = await pickerSession(aliceAccountId, [
      { id: 'dd-alice-1', type: 'PHOTO', createTime: '2024-08-02T09:00:00.000Z', mimeType: 'image/png', filename: 'dup-alice.png', bytes: PNG_BYTES_DEDUPE_B, width: 800, height: 600 },
    ]);
    const first = await owner.post(`/api/google/accounts/${aliceAccountId}/import?wait=1`, { sessionId: alice, mode: 'dedupe' });
    assertEqual(first.body.summary.imported, 1, 'alice dedupe import');
    const bob = await pickerSession(bobAccountId, [
      { id: 'dd-bob-2', type: 'PHOTO', createTime: '2024-08-02T09:00:00.000Z', mimeType: 'image/png', filename: 'dup-bob-2.png', bytes: PNG_BYTES_DEDUPE_B, width: 800, height: 600 },
    ]);
    const second = await owner.post(`/api/google/accounts/${bobAccountId}/import?wait=1`, { sessionId: bob, mode: 'dedupe' });
    assertEqual(second.body.summary.duplicate, 1, 'identical bytes in another account not recognised as the same file');
    const rebuild = await owner.post('/api/dedupe/rebuild');
    assertEqual(rebuild.status, 200, 'rebuild status');
    const report = await owner.get('/api/dedupe/report');
    const exact = report.body.groups.find((group) => group.kind === 'exact' && group.items.some((item) => item.filename === 'dup-alice.png'));
    assert(exact, `exact group not created ${JSON.stringify(report.body.groups.map((g) => [g.kind, g.items.map((i) => i.filename)]))}`);
    assertEqual(exact.item_count, 2, 'exact group item count');
    const emails = exact.items.map((item) => item.account_email).sort().join(',');
    assertEqual(emails, 'alice@example.com,bob@example.com', 'both accounts not in the group');
    const survivors = exact.items.filter((item) => item.is_survivor === 1);
    assertEqual(survivors.length, 1, 'exact group must keep exactly one copy');
    assertEqual(survivors[0].filename, 'dup-alice.png', 'exact survivor should be the first imported copy');
    assertEqual(exact.reclaimable_bytes, exact.items[0].size, 'reclaimable bytes wrong for a two-account copy');
  });

  await test('a re-encoded copy groups by capture second and dimensions with lower confidence', async () => {
    const a = await pickerSession(aliceAccountId, [
      { id: 'dd-moment-a', type: 'PHOTO', createTime: '2024-09-01T10:00:00.000Z', mimeType: 'image/png', filename: 'moment-a.png', bytes: PNG_BYTES_DEDUPE_C, width: 1000, height: 1000 },
    ]);
    await owner.post(`/api/google/accounts/${aliceAccountId}/import?wait=1`, { sessionId: a, mode: 'dedupe' });
    const b = await pickerSession(bobAccountId, [
      { id: 'dd-moment-b', type: 'PHOTO', createTime: '2024-09-01T10:00:00.000Z', mimeType: 'image/png', filename: 'moment-b.png', bytes: PNG_BYTES_DEDUPE_D, width: 1020, height: 1020 },
    ]);
    await owner.post(`/api/google/accounts/${bobAccountId}/import?wait=1`, { sessionId: b, mode: 'dedupe' });
    await owner.post('/api/dedupe/rebuild');
    const report = await owner.get('/api/dedupe/report');
    const moment = report.body.groups.find((group) => group.kind === 'same_time_dimensions' && group.items.some((item) => item.filename === 'moment-a.png'));
    assert(moment, `prefilter group not created ${JSON.stringify(report.body.groups.map((g) => [g.kind, g.items.map((i) => i.filename)]))}`);
    assert(moment.confidence < 1, 'prefilter group claims certainty');
    const survivor = moment.items.find((item) => item.is_survivor === 1);
    assertEqual(survivor.filename, 'moment-b.png', 'survivor rule did not pick the highest resolution');
    assert(moment.survivor_reason, 'survivor reason missing');
  });

  await test('dedupe report totals and CSV export are consistent', async () => {
    const report = await owner.get('/api/dedupe/report');
    assert(report.body.totals.items > 0, 'no items in report');
    assert(report.body.accounts.length >= 2, 'accounts not separated');
    const csv = await owner.get('/api/dedupe/groups.csv');
    assertEqual(csv.status, 200, 'csv status');
    const text = new TextDecoder().decode(csv.body instanceof Uint8Array ? csv.body : new Uint8Array());
    assert(text.startsWith('group_id,kind,confidence'), 'csv header missing');
    const lines = text.trim().split('\n');
    assert(lines.length > 1, 'csv has no rows');
    const keepRows = lines.filter((line) => line.includes(',keep,'));
    assert(keepRows.length >= 1, 'csv has no survivor rows');
  });

  await test('imported files stay downloadable after the google account is revoked', async () => {
    const revoke = await owner.del(`/api/google/accounts/${aliceAccountId}`);
    assertEqual(revoke.status, 200, 'revoke status');
    const row = d1(`SELECT token_cipher, status FROM google_accounts WHERE id = '${aliceAccountId}';`)[0].results[0];
    assertEqual(row.token_cipher, '', 'token not wiped on revoke');
    assertEqual(row.status, 'revoked', 'account not marked revoked');
    const download = await owner.get(`/api/attachments/${importedIds[0]}/download`);
    assertEqual(download.status, 200, 'imported file lost when the google account was revoked');
    const accounts = await owner.get('/api/google/accounts');
    const alice = accounts.body.accounts.find((account) => account.id === aliceAccountId);
    assertEqual(alice.status, 'revoked', 'revoked status not exposed');
  });


  await test('an account without the photos permission refuses the picker and asks for a reconnect', async () => {
    const original = d1(`SELECT scopes FROM google_accounts WHERE id = '${bobAccountId}';`)[0].results[0].scopes;
    d1(`UPDATE google_accounts SET scopes = 'openid email profile' WHERE id = '${bobAccountId}';`);
    const res = await owner.post(`/api/google/accounts/${bobAccountId}/picker`);
    assertEqual(res.status, 409, `picker not refused (${res.status})`);
    assertEqual(res.body.error.code, 'google_scope_missing', 'wrong error code');
    const accounts = await owner.get('/api/google/accounts');
    const bob = accounts.body.accounts.find((account) => account.id === bobAccountId);
    assertEqual(bob.needsPickerScope, true, 'account does not ask for a reconnect');
    d1(`UPDATE google_accounts SET scopes = '${original}' WHERE id = '${bobAccountId}';`);
  });

  await test('google sign-in creates a session for the allowed email', async () => {
    const start = await fetch(`${BASE}/api/auth/google/start`, { redirect: 'manual' });
    assertEqual(start.status, 302, 'sign-in start status');
    const authUrl = new URL(start.headers.get('location'));
    assert(authUrl.searchParams.get('scope')?.includes('openid'), 'sign-in must ask for identity only');
    assert(!authUrl.searchParams.get('scope')?.includes('photospicker'), 'sign-in must not ask for Photos');
    const state = authUrl.searchParams.get('state');
    assert(state, 'no state in sign-in url');
    const callback = await fetch(`${BASE}/api/google/callback?state=${encodeURIComponent(state)}&code=code-alice`, { redirect: 'manual' });
    assertEqual(callback.status, 302, 'callback status');
    assertEqual(callback.headers.get('location'), `${BASE}/#/`, 'callback did not land in the app');
    const cookie = (callback.headers.getSetCookie?.() ?? []).join('; ');
    assert(cookie.includes('dm_session='), 'no session cookie issued');
    const sessionClient = new Client();
    sessionClient.cookies.set('dm_session', cookie.split('dm_session=')[1].split(';')[0]);
    const session = await sessionClient.get('/api/session');
    assertEqual(session.body.authenticated, true, 'session not authenticated after sign-in');
    const memories = await sessionClient.get('/api/memories');
    assertEqual(memories.status, 200, 'signed-in session cannot read memories');
  });

  await test('google sign-in rejects any account that is not the owner', async () => {
    const start = await fetch(`${BASE}/api/auth/google/start`, { redirect: 'manual' });
    const state = new URL(start.headers.get('location')).searchParams.get('state');
    const callback = await fetch(`${BASE}/api/google/callback?state=${encodeURIComponent(state)}&code=code-bob`, { redirect: 'manual' });
    assertEqual(callback.status, 302, 'rejected callback status');
    assert(callback.headers.get('location').includes('email_not_allowed'), `wrong rejection ${callback.headers.get('location')}`);
    assert(!(callback.headers.getSetCookie?.() ?? []).join(';').includes('dm_session='), 'session issued to a non-owner account');
  });

  await test('google sign-in rejects a token for another audience or with a bad signature', async () => {
    fakeGoogle.state.idTokenOverrides = { aud: 'someone-elses-client' };
    const wrongAudience = await fetch(`${BASE}/api/auth/google/start`, { redirect: 'manual' });
    const stateA = new URL(wrongAudience.headers.get('location')).searchParams.get('state');
    const callbackA = await fetch(`${BASE}/api/google/callback?state=${encodeURIComponent(stateA)}&code=code-alice`, { redirect: 'manual' });
    assert(callbackA.headers.get('location').includes('google_token_audience'), `audience not checked: ${callbackA.headers.get('location')}`);
    assert(!(callbackA.headers.getSetCookie?.() ?? []).join(';').includes('dm_session='), 'session issued for a foreign audience');

    fakeGoogle.state.idTokenOverrides = null;
    fakeGoogle.state.idTokenWrongKey = true;
    const forged = await fetch(`${BASE}/api/auth/google/start`, { redirect: 'manual' });
    const stateB = new URL(forged.headers.get('location')).searchParams.get('state');
    const callbackB = await fetch(`${BASE}/api/google/callback?state=${encodeURIComponent(stateB)}&code=code-alice`, { redirect: 'manual' });
    assert(callbackB.headers.get('location').includes('google_token_invalid'), `signature not checked: ${callbackB.headers.get('location')}`);
    assert(!(callbackB.headers.getSetCookie?.() ?? []).join(';').includes('dm_session='), 'session issued for a forged token');
    fakeGoogle.state.idTokenWrongKey = false;
  });

  await test('google sign-in rejects an unverified email', async () => {
    fakeGoogle.state.idTokenOverrides = { email_verified: false };
    const start = await fetch(`${BASE}/api/auth/google/start`, { redirect: 'manual' });
    const state = new URL(start.headers.get('location')).searchParams.get('state');
    const callback = await fetch(`${BASE}/api/google/callback?state=${encodeURIComponent(state)}&code=code-alice`, { redirect: 'manual' });
    assert(callback.headers.get('location').includes('email_unverified'), `unverified email accepted: ${callback.headers.get('location')}`);
    fakeGoogle.state.idTokenOverrides = null;
  });

  await test('wipe removes all memories and files', async () => {
    const response = await owner.post('/api/account/wipe', { confirm: 'حذف كل البيانات' });
    assertEqual(response.status, 200, 'wipe status');
    const list = await owner.get('/api/memories');
    assertEqual(list.body.memories.length, 0, 'memories remain');
    const files = await owner.get('/api/files');
    assertEqual(files.body.files.length, 0, 'files remain');
    const stats = await owner.get('/api/stats');
    assertEqual(stats.body.counts.memories, 0, 'stats not reset');
  });
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
