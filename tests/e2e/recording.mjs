import { chromium } from 'playwright';

const BASE = process.env.BASE_URL || 'https://digital-memory-staging.elsayedabosama1.workers.dev';
const CODE = process.env.ENROLL_CODE || '';
const results = [];
let failed = 0;

async function step(name, fn) {
  try {
    const detail = await fn();
    results.push({ name, ok: true });
    console.log(`ok   ${name}${detail ? ` -> ${detail}` : ''}`);
  } catch (error) {
    failed += 1;
    results.push({ name, ok: false, error: error.message });
    console.log(`FAIL ${name}: ${error.message}`);
  }
}

function assert(condition, message) {
  if (!condition) throw new Error(message);
}

const browser = await chromium.launch({
  args: ['--use-fake-ui-for-media-stream', '--use-fake-device-for-media-stream', '--autoplay-policy=no-user-gesture-required'],
});

async function newPage({ denyMic = false } = {}) {
  const context = await browser.newContext({ permissions: denyMic ? [] : ['microphone'], locale: 'ar-EG' });
  if (denyMic) {
    await context.addInitScript(() => {
      const mediaDevices = navigator.mediaDevices || {};
      mediaDevices.getUserMedia = () => Promise.reject(new DOMException('denied', 'NotAllowedError'));
      Object.defineProperty(navigator, 'mediaDevices', { value: mediaDevices, configurable: true });
    });
  }
  const page = await context.newPage();
  page.on('pageerror', (error) => console.log('pageerror:', error.message));
  await page.goto(BASE, { waitUntil: 'domcontentloaded' });
  await page.waitForFunction(() => document.querySelector('.app') || document.querySelector('.locked'), null, { timeout: 20000 });
  if (await page.locator('.locked').count()) {
    await page.getByLabel('كود التسجيل').fill(CODE);
    await page.getByRole('button', { name: 'تسجيل هذا الجهاز' }).click();
    await page.waitForSelector('.app', { timeout: 20000 });
  }
  await page.getByRole('button', { name: 'ذكرى جديدة' }).first().waitFor({ timeout: 20000 });
  return { page, context };
}

await step('enroll and open the app', async () => {
  const { context } = await newPage();
  await context.close();
  return 'dashboard visible';
});

await step('record inside the add-memory form and save with the attachment', async () => {
  const { page, context } = await newPage();
  await page.getByRole('button', { name: 'ذكرى جديدة' }).first().click();
  await page.getByLabel('العنوان').fill('تسجيل من الاختبار الآلي');
  await page.getByRole('button', { name: 'تسجيل صوتي' }).click();
  await page.getByRole('button', { name: 'بدء التسجيل' }).click();
  await page.waitForTimeout(2600);
  const timer = await page.locator('.recorder-time').innerText();
  assert(timer !== '00:00', `timer did not advance: ${timer}`);
  await page.getByRole('button', { name: 'إيقاف وحفظ' }).click();
  await page.locator('.attach-list li').first().waitFor({ timeout: 15000 });
  const stagedText = await page.locator('.attach-list').innerText();
  assert(stagedText.includes('سيُرفع عند الحفظ'), `staged file not shown: ${stagedText}`);
  await page.getByRole('button', { name: 'حفظ الذكرى' }).click();
  await page.getByRole('heading', { name: 'تسجيل من الاختبار الآلي' }).waitFor({ timeout: 25000 });
  const attachments = await page.locator('.attachment').count();
  assert(attachments >= 1, 'no attachment on the saved memory');
  const audio = await page.locator('audio').count();
  assert(audio >= 1, 'no audio player for the recording');
  await context.close();
  return `${timer}, ${attachments} attachment(s), audio player present`;
});

await step('stopping a too-short recording is refused with a clear message', async () => {
  const { page, context } = await newPage();
  await page.getByRole('button', { name: 'ذكرى جديدة' }).first().click();
  await page.getByRole('button', { name: 'تسجيل صوتي' }).click();
  await page.getByRole('button', { name: 'بدء التسجيل' }).click();
  await page.getByRole('button', { name: 'إيقاف وحفظ' }).click();
  const message = await page.locator('.recorder-error').innerText({ timeout: 15000 });
  assert(message.includes('قصير جدًا'), `unexpected message: ${message}`);
  await context.close();
  return message.slice(0, 60);
});

await step('denied microphone shows an actionable message, not a dead button', async () => {
  const { page, context } = await newPage({ denyMic: true });
  await page.getByRole('button', { name: 'ذكرى جديدة' }).first().click();
  await page.getByRole('button', { name: 'تسجيل صوتي' }).click();
  await page.getByRole('button', { name: 'بدء التسجيل' }).click();
  const message = await page.locator('.recorder-error').innerText({ timeout: 15000 });
  assert(message.includes('الميكروفون مرفوض'), `unexpected message: ${message}`);
  const retry = await page.getByRole('button', { name: /إعادة المحاولة|تسجيل جديد/ }).count();
  assert(retry > 0, 'no retry control after denial');
  await context.close();
  return message.slice(0, 60);
});

await step('upload failure keeps the recording and offers retry', async () => {
  const { page, context } = await newPage();
  await page.route('**/attachments', (route) => route.abort('failed'));
  await page.getByRole('button', { name: 'ذكرى جديدة' }).first().click();
  await page.getByLabel('العنوان').fill('تسجيل بفشل رفع');
  await page.getByRole('button', { name: 'تسجيل صوتي' }).click();
  await page.getByRole('button', { name: 'بدء التسجيل' }).click();
  await page.waitForTimeout(1600);
  await page.getByRole('button', { name: 'إيقاف وحفظ' }).click();
  await page.locator('.attach-list li').first().waitFor({ timeout: 15000 });
  await page.getByRole('button', { name: 'حفظ الذكرى' }).click();
  const error = await page.locator('.form-error').first().innerText({ timeout: 25000 });
  assert(error.includes('لم تُرفع'), `unexpected error: ${error}`);
  const retryControl = await page.getByRole('button', { name: 'حفظ الذكرى' }).count();
  assert(retryControl > 0, 'form closed after upload failure');
  await page.unroute('**/attachments');
  await page.getByRole('button', { name: 'حفظ الذكرى' }).click();
  await page.locator('.attachment').first().waitFor({ timeout: 25000 });
  await context.close();
  return 'failure surfaced, retry uploaded the file';
});

await step('voice recording type with no attachment warns before saving', async () => {
  const { page, context } = await newPage();
  await page.getByRole('button', { name: 'ذكرى جديدة' }).first().click();
  await page.getByLabel('العنوان').fill('نوع صوتي بدون مرفق');
  await page.getByLabel('النوع').selectOption('audio');
  await page.getByRole('button', { name: 'حفظ الذكرى' }).click();
  const warning = await page.locator('.form-error').first().innerText({ timeout: 10000 });
  assert(warning.includes('بدون أي تسجيل'), `no warning: ${warning}`);
  const stillOpen = await page.getByRole('button', { name: 'حفظ بدون مرفق' }).count();
  assert(stillOpen > 0, 'no explicit override offered');
  await context.close();
  return warning.slice(0, 60);
});

await browser.close();
const passed = results.length - failed;
console.log(`\n${passed}/${results.length} browser checks passed against ${BASE}`);
if (failed > 0) {
  for (const item of results.filter((entry) => !entry.ok)) console.log(` - ${item.name}: ${item.error}`);
  process.exit(1);
}
