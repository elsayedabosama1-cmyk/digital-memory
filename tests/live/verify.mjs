import fs from 'node:fs';

const BASE = process.env.LIVE_BASE || 'https://digital-memory.elsayedabosama1.workers.dev';
process.env.BASE_URL = BASE;
const { Client, makePdf, makePng } = await import('../integration/helpers.mjs');
const CODE = fs.readFileSync(process.env.CODE_FILE || '/tmp/dm-enroll-code.txt', 'utf8').trim();
const results = [];
let failed = 0;

async function step(name, fn) {
  try {
    const detail = await fn();
    results.push({ name, ok: true, detail });
    console.log(`ok   ${name}${detail ? ` -> ${detail}` : ''}`);
  } catch (error) {
    failed += 1;
    results.push({ name, ok: false, error: error.message });
    console.log(`FAIL ${name}: ${error.message}`);
  }
}

function assertEqual(actual, expected, message) {
  if (actual !== expected) throw new Error(`${message} (expected ${expected}, got ${actual})`);
}

function assert(condition, message) {
  if (!condition) throw new Error(message);
}

async function drain(client, rounds = 10) {
  let pending;
  for (let index = 0; index < rounds; index++) {
    const response = await client.post('/api/jobs/drain');
    pending = response.body.pending;
    if (pending === 0) return index + 1;
    await new Promise((resolve) => setTimeout(resolve, 2500));
  }
  return rounds;
}

const client = new Client();
const anon = new Client();

await step('public health is a bare status', async () => {
  const response = await anon.get('/api/health');
  assert(response.status === 200, `status ${response.status}`);
  assertEqual(response.body.ok, true, 'not ok');
  assertEqual(Object.keys(response.body).sort().join(','), 'ok,service', 'health leaks internal detail');
  return Object.keys(response.body).join(',');
});

await step('unauthenticated health cannot spend AI', async () => {
  const response = await anon.get('/api/health/ai');
  assert(response.status === 401, `status ${response.status}`);
  return '401';
});

await step('app page carries a real CSP and no external font source', async () => {
  const page = await anon.get('/');
  const csp = page.headers.get('content-security-policy') || '';
  assert(csp.includes("default-src 'self'"), 'missing default-src');
  assert(csp.includes("object-src 'none'"), 'missing object-src');
  assert(!csp.includes('fonts.googleapis.com'), 'CSP depends on external fonts');
  assert((page.headers.get('strict-transport-security') || '').includes('max-age='), 'missing HSTS');
  return 'csp + hsts present';
});

await step('unauthenticated access denied', async () => {
  const response = await anon.get('/api/memories');
  assert(response.status === 401, `status ${response.status}`);
  return '401';
});

await step('device enrollment with recovery code', async () => {
  const response = await client.post('/api/enroll', { code: CODE, label: 'جهاز التحقق' });
  assert(response.status === 200, `status ${response.status} ${JSON.stringify(response.body)}`);
  const session = await client.get('/api/session');
  assert(session.body.authenticated, 'session not authenticated');
  return `device ${session.body.device.id.slice(0, 8)}`;
});

await step('AI check works for the enrolled device', async () => {
  const response = await client.get('/api/health/ai');
  assert(response.status === 200, `status ${response.status}`);
  assert(response.body.ai === true, 'AI binding not reachable');
  return 'ai true';
});

let memoryId = '';
await step('create a real memory', async () => {
  const response = await client.post('/api/memories', {
    title: 'قرار إطلاق النسخة الأولى',
    content: 'اتفقنا يوم 20 ديسمبر 2026 على إطلاق تطبيق الذاكرة الرقمية، والميزانية المبدئية 1500 جنيه، والمسؤول عن النشر أنا.',
    category: 'قرارات',
    tags: ['إطلاق', 'ميزانية'],
    occurredAt: '2026-12-20T09:00:00.000Z',
  });
  assert(response.status === 201, `status ${response.status}`);
  memoryId = response.body.memory.id;
  return memoryId.slice(0, 8);
});

await step('pdf upload, text extraction and lexical search', async () => {
  const pdf = makePdf('Launch decision evidence document 2026');
  const upload = await client.upload(`/api/memories/${memoryId}/attachments`, pdf, 'evidence.pdf', 'application/pdf');
  assert(upload.status === 201, `upload ${upload.status}`);
  await drain(client);
  const detail = await client.get(`/api/memories/${memoryId}`);
  const attachment = detail.body.memory.attachments.find((item) => item.filename === 'evidence.pdf');
  assert(attachment, 'attachment missing');
  assert(attachment.extractStatus === 'extracted', `extract status ${attachment.extractStatus}`);
  const search = await client.get('/api/search?q=evidence&mode=lexical');
  assert(search.body.results.some((item) => item.memoryId === memoryId), 'not searchable');
  return 'extracted + searchable';
});

await step('semantic search with real embeddings', async () => {
  const response = await client.get(`/api/search?q=${encodeURIComponent('متى قررنا إطلاق التطبيق وما الميزانية')}&mode=semantic`);
  assert(response.status === 200, `status ${response.status}`);
  assert(response.body.semantic.available, 'semantic unavailable');
  assert(response.body.results.length > 0, 'no semantic results');
  const top = response.body.results[0];
  return `${response.body.semantic.model}, top score ${top.semanticScore}, memory ${top.memoryId.slice(0, 8)}`;
});

await step('grounded answer with citations', async () => {
  const response = await client.post('/api/ask', { question: 'ما القرار الذي اتخذناه عن إطلاق التطبيق؟' });
  assert(response.status === 200, `status ${response.status}`);
  assert(response.body.answer.length > 10, 'empty answer');
  assert(response.body.citations.length > 0, 'no citations');
  return `${response.body.model}: ${response.body.answer.slice(0, 90)}`;
});

await step('real speech transcription from a public recording', async () => {
  const audio = fs.readFileSync('/tmp/speech.wav');
  const upload = await client.upload(`/api/memories/${memoryId}/attachments`, audio, 'speech.wav', 'audio/wav');
  assert(upload.status === 201, `upload ${upload.status}`);
  const attachmentId = upload.body.attachment.id;
  await drain(client, 12);
  const transcript = await client.get(`/api/attachments/${attachmentId}/transcript`);
  assert(transcript.body.transcript, 'no transcript row');
  assert(transcript.body.transcript.status === 'done', `status ${transcript.body.transcript.status}`);
  assert((transcript.body.transcript.text || '').trim().length > 5, 'empty transcript text');
  return `${transcript.body.transcript.model}: "${transcript.body.transcript.text.slice(0, 90)}" (${transcript.body.transcript.segments.length} paragraphs)`;
});

await step('arabic speech transcription', async () => {
  const audio = fs.readFileSync('/tmp/arabs.ogg');
  const upload = await client.upload(`/api/memories/${memoryId}/attachments`, audio, 'arabs.ogg', 'audio/ogg');
  assert(upload.status === 201, `upload ${upload.status}`);
  const attachmentId = upload.body.attachment.id;
  await drain(client, 8);
  const transcript = await client.get(`/api/attachments/${attachmentId}/transcript`);
  const text = transcript.body.transcript?.text ?? '';
  assert(transcript.body.transcript?.status === 'done', `status ${transcript.body.transcript?.status}`);
  return `${transcript.body.transcript.model}: "${text.slice(0, 60)}"`;
});

await step('transcript text is searchable', async () => {
  const detail = await client.get(`/api/memories/${memoryId}`);
  const audioAttachment = detail.body.memory.attachments.find((item) => item.filename === 'speech.wav');
  const transcript = await client.get(`/api/attachments/${audioAttachment.id}/transcript`);
  const words = (transcript.body.transcript.text || '').split(/\s+/).filter((word) => word.length > 4).slice(0, 3);
  assert(words.length > 0, 'no words to search');
  const search = await client.get(`/api/search?q=${encodeURIComponent(words.join(' '))}&mode=lexical`);
  assert(search.body.results.some((item) => item.memoryId === memoryId), `not found for ${words.join(' ')}`);
  return words.join(' ');
});

await step('html upload is refused', async () => {
  const html = new TextEncoder().encode('<html><script>alert(1)</script></html>');
  const asHtml = await client.upload(`/api/memories/${memoryId}/attachments`, html, 'x.html', 'text/html');
  assert(asHtml.status === 415, `text/html accepted with ${asHtml.status}`);
  const asTxt = await client.upload(`/api/memories/${memoryId}/attachments`, html, 'x.txt', 'text/html');
  assert(asTxt.status === 415, `html behind .txt accepted with ${asTxt.status}`);
  return '415 for text/html';
});

await step('image upload and signed link', async () => {
  const png = makePng();
  const upload = await client.upload(`/api/memories/${memoryId}/attachments`, png, 'dot.png', 'image/png');
  assert(upload.status === 201, `upload ${upload.status}`);
  const link = await client.get(`/api/attachments/${upload.body.attachment.id}/link`);
  const raw = await anon.get(link.body.url);
  assert(raw.status === 200, `signed link ${raw.status}`);
  const tampered = await anon.get(`${link.body.url.slice(0, -2)}zz`);
  assert(tampered.status === 403, `tampered ${tampered.status}`);
  return `signed ok, tamper rejected`;
});

await step('timeline and stats reflect real data', async () => {
  const timeline = await client.get('/api/timeline');
  assert(timeline.body.events.some((event) => event.id === memoryId), 'memory missing from timeline');
  const stats = await client.get('/api/stats');
  assert(stats.body.counts.attachments >= 3, `attachments ${stats.body.counts.attachments}`);
  assert(stats.body.counts.transcripts >= 1, `transcripts ${stats.body.counts.transcripts}`);
  return `${stats.body.counts.memories} memories, ${stats.body.counts.attachments} files, ${stats.body.counts.transcripts} transcripts, ${stats.body.counts.entities} entities`;
});

await step('backup export and idempotent import', async () => {
  const exported = await client.get('/api/backup/export');
  assert(exported.body.memories.length >= 1, 'empty export');
  const imported = await client.post('/api/backup/import', exported.body);
  assert(imported.body.report.created === 0, `duplicated ${imported.body.report.created}`);
  return `${exported.body.memories.length} memories, ${imported.body.report.updated} updated, ${imported.body.report.errors.length} errors`;
});

await step('invalid session cookie rejected', async () => {
  const bogus = new Client();
  bogus.cookies.set('dm_session', 'not-a-real-session.deadbeef');
  const response = await bogus.get('/api/memories');
  assert(response.status === 401, `status ${response.status}`);
  return '401';
});

const passed = results.length - failed;
console.log(`\n${passed}/${results.length} live checks passed against ${BASE}`);
if (failed > 0) {
  for (const item of results.filter((entry) => !entry.ok)) console.log(` - ${item.name}: ${item.error}`);
  process.exit(1);
}
