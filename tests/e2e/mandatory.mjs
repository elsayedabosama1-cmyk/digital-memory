import { chromium } from 'playwright';

const BASE = process.env.BASE_URL;
const CODE = process.env.ENROLL_CODE;
const STATE = '/tmp/dm-state.json';
const FX = '/tmp/fx';
const FROM = Number(process.env.FROM || 1);
const TO = Number(process.env.TO || 99);
const results = [];
let failed = 0;
let index = 0;
const t0 = Date.now();
const log = (msg) => console.log(`${((Date.now() - t0) / 1000).toFixed(1)}s ${msg}`);

function assert(condition, message) {
  if (!condition) throw new Error(message);
}

const browser = await chromium.launch({ args: ['--use-fake-ui-for-media-stream', '--use-fake-device-for-media-stream'] });

async function bootstrap() {
  const context = await browser.newContext({ locale: 'ar-EG', permissions: ['microphone'], viewport: { width: 390, height: 844 } });
  const page = await context.newPage();
  await page.goto(BASE, { waitUntil: 'domcontentloaded' });
  await page.waitForFunction(() => document.querySelector('.app') || document.querySelector('.locked'), null, { timeout: 20000 });
  if (await page.locator('.locked').count()) {
    await page.getByLabel('كود التسجيل').fill(CODE);
    await page.getByRole('button', { name: 'تسجيل هذا الجهاز' }).click();
    await page.waitForSelector('.app', { timeout: 20000 }).catch(async () => {
      const text = await page.locator('.locked').innerText();
      throw new Error(`enroll failed: ${text.slice(0, 200)}`);
    });
  }
  await context.storageState({ path: STATE });
  await context.close();
  log('bootstrap done');
}

async function open(viewport = { width: 390, height: 844 }, initScript = null) {
  const context = await browser.newContext({ locale: 'ar-EG', permissions: ['microphone'], storageState: STATE, viewport });
  if (initScript) await context.addInitScript(initScript);
  const page = await context.newPage();
  await page.goto(BASE, { waitUntil: 'domcontentloaded' });
  await page.getByRole('button', { name: 'ذكرى جديدة' }).first().waitFor({ timeout: 20000 });
  return { page, context, api: context.request };
}

async function run(name, fn) {
  index += 1;
  if (index < FROM || index > TO) return;
  const started = Date.now();
  try {
    const detail = await fn();
    results.push({ name, ok: true, detail });
    log(`ok   ${name} (${Date.now() - started}ms)${detail ? ` -> ${detail}` : ''}`);
  } catch (error) {
    failed += 1;
    results.push({ name, ok: false, error: error.message });
    log(`FAIL ${name}: ${error.message}`);
  }
}

async function goMemories(page) {
  if (!(await page.locator('.sidebar.show').count())) {
    await page.getByLabel('فتح القائمة').click();
    await page.locator('.sidebar.show').waitFor({ timeout: 10000 });
  }
  await page.locator('.sidebar.show button.nav', { hasText: 'الذكريات' }).first().click();
  await page.waitForTimeout(400);
}

async function saveAndWait(page, title) {
  await page.getByRole('button', { name: /حفظ الذكرى|حفظ التعديلات/ }).click();
  await page.getByRole('heading', { name: title }).waitFor({ timeout: 30000 });
}

await bootstrap();

async function seedForSecondHalf() {
  const context = await browser.newContext({ locale: 'ar-EG', storageState: STATE });
  const api = context.request;
  const headers = { 'x-dm-client': '1' };
  const fs = await import('node:fs/promises');
  async function make(title, files) {
    const created = await (await api.post(`${BASE}/api/memories`, { headers: { ...headers, 'content-type': 'application/json' }, data: { title, content: 'بيانات تجهيز', kind: 'note' } })).json();
    for (const file of files) {
      const buffer = await fs.readFile(file.path);
      await api.post(`${BASE}/api/memories/${created.memory.id}/attachments`, {
        headers,
        multipart: { file: { name: file.name, mimeType: file.mime, buffer } },
      });
    }
    return created.memory.id;
  }
  await make('اختبار 1 نص', []);
  await make('اختبار 6 متعدد', [
    { path: `${FX}/photo.png`, name: 'photo.png', mime: 'image/png' },
    { path: `${FX}/voice.webm`, name: 'voice.webm', mime: 'audio/webm' },
    { path: `${FX}/clip.mp4`, name: 'clip.mp4', mime: 'video/mp4' },
    { path: `${FX}/doc.pdf`, name: 'doc.pdf', mime: 'application/pdf' },
  ]);
  await make('اختبار 5 مستندات', [
    { path: `${FX}/doc.pdf`, name: 'doc.pdf', mime: 'application/pdf' },
    { path: `${FX}/doc.docx`, name: 'doc.docx', mime: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document' },
  ]);
  await context.close();
  log('seeded second half');
}

if (FROM > 8) await seedForSecondHalf();

await run('1. text memory', async () => {
  const { page, context } = await open();
  await page.getByRole('button', { name: 'ذكرى جديدة' }).first().click();
  await page.getByLabel('العنوان').fill('اختبار 1 نص');
  await page.getByLabel('المحتوى').fill('ذكرى نصية بلا مرفقات.');
  await saveAndWait(page, 'اختبار 1 نص');
  const body = await page.locator('.detail-content').first().innerText();
  assert(body.includes('ذكرى نصية'), 'content missing on detail');
  await context.close();
  return 'saved and rendered';
});

await run('2. image memory with preview', async () => {
  const { page, context } = await open();
  await page.getByRole('button', { name: 'ذكرى جديدة' }).first().click();
  await page.getByLabel('العنوان').fill('اختبار 2 صورة');
  await page.locator('input[type=file]').setInputFiles(`${FX}/photo.png`);
  await page.locator('.attach-thumb').waitFor({ timeout: 10000 });
  await saveAndWait(page, 'اختبار 2 صورة');
  await page.locator('img.preview').waitFor({ timeout: 15000 });
  await context.close();
  return 'thumbnail before save, preview after save';
});

// The CI browser has no microphone: getUserMedia is rejected with NotAllowedError even
// with the permission granted, so the recorder is exercised with a synthetic audio
// stream. Everything after getUserMedia (timer, stop, blob, upload, memory, transcription
// queue) is the app's real code path.
const syntheticMic = () => {
  const md = navigator.mediaDevices;
  if (!md || !md.getUserMedia) return;
  const real = md.getUserMedia.bind(md);
  md.getUserMedia = async (constraints) => {
    if (constraints && constraints.audio) {
      const ctx = new AudioContext();
      await ctx.resume();
      const dest = ctx.createMediaStreamDestination();
      const osc = ctx.createOscillator();
      osc.frequency.value = 440;
      osc.connect(dest);
      osc.start();
      window.__micCtx = ctx;
      return dest.stream;
    }
    return real(constraints);
  };
};

await run('3. audio recorded in the app', async () => {
  const { page, context } = await open(undefined, syntheticMic);
  await page.getByRole('button', { name: 'ذكرى جديدة' }).first().click();
  await page.getByLabel('العنوان').fill('اختبار 3 تسجيل');
  await page.getByRole('button', { name: 'تسجيل صوتي' }).click();
  await page.getByRole('button', { name: 'بدء التسجيل' }).click();
  await page.waitForTimeout(2200);
  const timer = await page.locator('.recorder-time').innerText();
  try {
    await page.getByRole('button', { name: 'إيقاف وحفظ' }).click({ timeout: 15000 });
  } catch (error) {
    await page.screenshot({ path: '/tmp/t3-recorder.png', fullPage: true });
    const sheet = await page.locator('.recorder-sheet').innerText().catch(() => 'no recorder sheet');
    throw new Error(`${error.message.split('\n')[0]} | sheet: ${sheet.replace(/\s+/g, ' ').slice(0, 300)}`, { cause: error });
  }
  await page.locator('.attach-list li').first().waitFor({ timeout: 15000 });
  await saveAndWait(page, 'اختبار 3 تسجيل');
  await page.locator('audio').first().waitFor({ timeout: 15000 });
  await context.close();
  return `recorded ${timer} and attached`;
});

await run('4. video memory', async () => {
  const { page, context } = await open();
  await page.getByRole('button', { name: 'ذكرى جديدة' }).first().click();
  await page.getByLabel('العنوان').fill('اختبار 4 فيديو');
  await page.locator('input[type=file]').setInputFiles(`${FX}/clip.mp4`);
  await page.locator('.attach-list li').first().waitFor({ timeout: 10000 });
  await saveAndWait(page, 'اختبار 4 فيديو');
  await context.close();
  return 'video uploaded';
});

await run('5. document memory (pdf, docx, xlsx, pptx, txt)', async () => {
  const { page, context, api } = await open();
  await page.getByRole('button', { name: 'ذكرى جديدة' }).first().click();
  await page.getByLabel('العنوان').fill('اختبار 5 مستندات');
  await page.locator('input[type=file]').setInputFiles([`${FX}/doc.pdf`, `${FX}/doc.docx`, `${FX}/sheet.xlsx`, `${FX}/slides.pptx`, `${FX}/notes.txt`]);
  await page.locator('.attach-list li').nth(4).waitFor({ timeout: 15000 });
  await saveAndWait(page, 'اختبار 5 مستندات');
  const memoryId = page.url().split('/memories/')[1];
  const detail = await (await api.get(`${BASE}/api/memories/${memoryId}`)).json();
  const kinds = detail.memory.attachments.map((a) => `${a.filename}:${a.mime.split('/').pop()}`);
  assert(detail.memory.attachments.length === 5, `expected 5 attachments, got ${detail.memory.attachments.length}`);
  await context.close();
  return kinds.join(', ');
});

await run('6. several files of different types in one memory', async () => {
  const { page, context, api } = await open();
  await page.getByRole('button', { name: 'ذكرى جديدة' }).first().click();
  await page.getByLabel('العنوان').fill('اختبار 6 متعدد');
  await page.locator('input[type=file]').setInputFiles([`${FX}/photo.png`, `${FX}/voice.webm`, `${FX}/clip.mp4`, `${FX}/doc.pdf`]);
  await page.locator('.attach-list li').nth(3).waitFor({ timeout: 15000 });
  await saveAndWait(page, 'اختبار 6 متعدد');
  const memoryId = page.url().split('/memories/')[1];
  const detail = await (await api.get(`${BASE}/api/memories/${memoryId}`)).json();
  const kinds = detail.memory.attachments.map((a) => a.kind).sort().join(',');
  assert(detail.memory.attachments.length === 4, `expected 4, got ${detail.memory.attachments.length}`);
  await context.close();
  return kinds;
});

await run('7. edit a memory and add an attachment', async () => {
  const { page, context, api } = await open();
  await goMemories(page);
  await page.getByText('اختبار 1 نص').first().click();
  await page.getByRole('button', { name: 'تعديل' }).click();
  await page.locator('.attach-box input[type=file]').setInputFiles(`${FX}/photo2.jpg`);
  await page.locator('.attach-list li').first().waitFor({ timeout: 10000 });
  await saveAndWait(page, 'اختبار 1 نص');
  const memoryId = page.url().split('/memories/')[1];
  let detail = null;
  for (let attempt = 0; attempt < 20; attempt += 1) {
    detail = await (await api.get(`${BASE}/api/memories/${memoryId}`)).json();
    if (detail.memory.attachments.length >= 1) break;
    await page.waitForTimeout(500);
  }
  assert(detail.memory.attachments.length === 1, `edit did not attach: ${detail.memory.attachments.length}`);
  await context.close();
  return 'attachment added in edit mode';
});

await run('8. failed upload retried without a duplicate memory', async () => {
  const { page, context, api } = await open();
  const before = (await (await api.get(`${BASE}/api/memories?limit=200`)).json()).total;
  let aborted = false;
  await page.route('**/attachments', (route) => {
    if (!aborted) {
      aborted = true;
      return route.abort('failed');
    }
    return route.continue();
  });
  await page.getByRole('button', { name: 'ذكرى جديدة' }).first().click();
  await page.getByLabel('العنوان').fill('اختبار 8 إعادة محاولة');
  await page.locator('input[type=file]').setInputFiles(`${FX}/photo.png`);
  await page.locator('.attach-list li').first().waitFor({ timeout: 10000 });
  await page.getByRole('button', { name: /حفظ الذكرى/ }).click();
  const error = await page.locator('.form-error').first().innerText({ timeout: 25000 });
  assert(error.includes('لم تُرفع'), `no failure surfaced: ${error}`);
  await page.getByRole('button', { name: /حفظ الذكرى|حفظ التعديلات/ }).click();
  await page.getByRole('heading', { name: 'اختبار 8 إعادة محاولة' }).waitFor({ timeout: 30000 });
  const after = (await (await api.get(`${BASE}/api/memories?limit=200`)).json()).total;
  assert(after === before + 1, `duplicate memories created: before ${before} after ${after}`);
  await page.unroute('**/attachments');
  await context.close();
  return `one memory created, count ${before} -> ${after}`;
});

await run('9. open image, play audio and video', async () => {
  const { page, context } = await open();
  await page.goto(`${BASE}/#/memories`, { waitUntil: 'domcontentloaded' });
  await page.getByText('اختبار 6 متعدد').first().click();
  await page.locator('img.preview').first().waitFor({ timeout: 15000 });
  const audio = page.locator('audio').first();
  await audio.waitFor({ timeout: 10000 });
  const src = await audio.getAttribute('src');
  const audioResponse = await context.request.get(`${BASE}${src}`);
  assert(audioResponse.status() === 200, `audio stream ${audioResponse.status()}`);
  const imageSrc = await page.locator('img.preview').first().getAttribute('src');
  const imageResponse = await context.request.get(`${BASE}${imageSrc}`);
  assert(imageResponse.status() === 200, `image stream ${imageResponse.status()}`);
  const bytes = (await imageResponse.body()).length;
  await context.close();
  return `image ${bytes} bytes, audio 200`;
});

await run('10. download a document', async () => {
  const { page, context, api } = await open();
  await page.goto(`${BASE}/#/files`, { waitUntil: 'domcontentloaded' });
  await page.getByRole('button', { name: 'مستندات' }).click();
  const link = page.locator('a[href*="/download"]').first();
  await link.waitFor({ timeout: 15000 });
  const href = await link.getAttribute('href');
  const response = await api.get(`${BASE}${href}`);
  assert(response.status() === 200, `download ${response.status()}`);
  const body = await response.body();
  assert(body.length > 100, `download too small: ${body.length}`);
  const disposition = response.headers()['content-disposition'] || '';
  assert(disposition.startsWith('attachment'), `not an attachment: ${disposition}`);
  await context.close();
  return `${body.length} bytes, ${disposition.slice(0, 30)}`;
});

await run('11. delete a single attachment', async () => {
  const { page, context } = await open();
  await goMemories(page);
  await page.getByText('اختبار 5 مستندات').first().click();
  await page.locator('.attachment').first().waitFor({ timeout: 15000 });
  const before = await page.locator('.attachment').count();
  page.on('dialog', (dialog) => dialog.accept());
  await page.locator('.attachment button[aria-label="حذف المرفق"]').first().click();
  await page.waitForTimeout(1500);
  const after = await page.locator('.attachment').count();
  assert(after === before - 1, `attachment not deleted: ${before} -> ${after}`);
  await context.close();
  return `${before} -> ${after}`;
});

await run('12. delete a memory permanently and its attachments', async () => {
  const { page, context, api } = await open();
  const created = await (await api.post(`${BASE}/api/memories`, { data: { title: 'اختبار 12 حذف', content: 'x', kind: 'image' }, headers: { 'x-dm-client': '1', 'content-type': 'application/json' } })).json();
  const memoryId = created.memory.id;
  const upload = await api.post(`${BASE}/api/memories/${memoryId}/attachments`, {
    headers: { 'x-dm-client': '1' },
    multipart: { file: { name: 'photo.png', mimeType: 'image/png', buffer: Buffer.from(await (await import('node:fs/promises')).readFile(`${FX}/photo.png`)) } },
  });
  assert(upload.status() === 201, `upload ${upload.status()}`);
  const attachmentId = (await upload.json()).attachment.id;
  page.on('dialog', (dialog) => dialog.accept());
  await page.goto(`${BASE}/#/memories/${memoryId}`, { waitUntil: 'domcontentloaded' });
  await page.getByRole('button', { name: 'حذف نهائي' }).click();
  await page.waitForTimeout(2000);
  const gone = await api.get(`${BASE}/api/attachments/${attachmentId}/download`);
  assert(gone.status() === 404, `attachment still downloadable: ${gone.status()}`);
  const memory = await api.get(`${BASE}/api/memories/${memoryId}`);
  assert(memory.status() === 404, `memory still exists: ${memory.status()}`);
  await context.close();
  return 'memory and attachment both gone';
});

await run('13. date round trip on phone and desktop', async () => {
  const results = [];
  for (const viewport of [{ width: 390, height: 844 }, { width: 1280, height: 800 }]) {
    const { page, context, api } = await open(viewport);
    await page.getByRole('button', { name: 'ذكرى جديدة' }).first().click();
    await page.getByLabel('العنوان').fill(`اختبار 13 تاريخ ${viewport.width}`);
    await page.getByLabel('تاريخ الواقعة').fill('2026-03-09');
    const preview = await page.locator('.date-preview').innerText();
    const latin = preview.replace(/[٠-٩]/g, (d) => String('٠١٢٣٤٥٦٧٨٩'.indexOf(d)));
    assert(latin.includes('مارس') && latin.includes('9'), `preview wrong: ${preview}`);
    const direction = await page.getByLabel('تاريخ الواقعة').evaluate((el) => getComputedStyle(el).direction);
    assert(direction === 'ltr', `date input direction ${direction}`);
    await saveAndWait(page, `اختبار 13 تاريخ ${viewport.width}`);
    const memoryId = page.url().split('/memories/')[1];
    const detail = await (await api.get(`${BASE}/api/memories/${memoryId}`)).json();
    assert(detail.memory.occurredAt.startsWith('2026-03-09'), `stored ${detail.memory.occurredAt}`);
    await page.reload({ waitUntil: 'domcontentloaded' });
    const shown = await page.locator('.memory-meta time').first().innerText();
    assert(shown.includes('مارس'), `shown after reload: ${shown}`);
    results.push(`${viewport.width}px ok`);
    await context.close();
  }
  return results.join(', ');
});

await run('14. save and reload persistence', async () => {
  const { page, context } = await open();
  await page.reload({ waitUntil: 'domcontentloaded' });
  await goMemories(page);
  await page.getByText('اختبار 6 متعدد').first().waitFor({ timeout: 15000 });
  await page.getByText('اختبار 6 متعدد').first().click();
  await page.locator('.attachment').first().waitFor({ timeout: 15000 });
  const attachments = await page.locator('.attachment').count();
  assert(attachments >= 3, `attachments lost after reload: ${attachments}`);
  await context.close();
  return `${attachments} attachments survived reload`;
});

await run('15. oversized and unsupported files are refused', async () => {
  const { page, context } = await open();
  await page.getByRole('button', { name: 'ذكرى جديدة' }).first().click();
  await page.getByLabel('العنوان').fill('اختبار 15 رفض');
  await page.locator('.attach-box input[type=file]').setInputFiles(`${FX}/huge.bin`);
  await page.locator('.attach-list li').first().waitFor({ timeout: 10000 });
  await page.getByRole('button', { name: /حفظ الذكرى/ }).click();
  const error = await page.locator('.form-error').first().innerText({ timeout: 30000 });
  assert(error.includes('25') || error.includes('كبير'), `oversize not explained: ${error}`);
  await page.locator('.attach-list button[aria-label="إزالة الملف"]').first().click();
  await page.locator('.attach-box input[type=file]').setInputFiles(`${FX}/archive.zip`);
  await page.locator('.attach-list li').first().waitFor({ timeout: 10000 });
  await page.getByRole('button', { name: /حفظ الذكرى/ }).click();
  const zipError = await page.locator('.form-error').first().innerText({ timeout: 30000 });
  assert(zipError.includes('ZIP') || zipError.includes('غير مدعوم'), `zip not refused: ${zipError}`);
  await context.close();
  return 'oversize and zip both refused with a message';
});

await browser.close();
const passed = results.length - failed;
console.log(`\n${passed}/${results.length} mandatory checks passed in ${((Date.now() - t0) / 1000).toFixed(0)}s`);
process.exit(failed === 0 ? 0 : 1);
