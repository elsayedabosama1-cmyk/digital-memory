import { chromium } from 'playwright';

const BASE = process.env.BASE_URL;
const CODE = process.env.ENROLL_CODE;
const STATE = '/tmp/dm-e2e-state.json';
const log = (msg) => console.log(`${new Date().toISOString().slice(11, 19)} ${msg}`);
let failed = 0;

function assert(condition, message) {
  if (!condition) throw new Error(message);
}

const browser = await chromium.launch({ args: ['--use-fake-ui-for-media-stream', '--use-fake-device-for-media-stream'] });

async function bootstrap() {
  const context = await browser.newContext({ locale: 'ar-EG', permissions: ['microphone'] });
  const page = await context.newPage();
  await page.goto(BASE, { waitUntil: 'domcontentloaded' });
  await page.waitForFunction(() => document.querySelector('.app') || document.querySelector('.locked'), null, { timeout: 20000 });
  if (await page.locator('.locked').count()) {
    await page.getByLabel('كود التسجيل').fill(CODE);
    await page.getByRole('button', { name: 'تسجيل هذا الجهاز' }).click();
    await page.waitForSelector('.app', { timeout: 20000 });
  }
  await page.getByRole('button', { name: 'ذكرى جديدة' }).first().waitFor({ timeout: 15000 });
  await context.storageState({ path: STATE });
  await context.close();
  log('bootstrap: enrolled');
}

async function openPage() {
  const context = await browser.newContext({ locale: 'ar-EG', permissions: ['microphone'], storageState: STATE });
  const page = await context.newPage();
  await page.goto(BASE, { waitUntil: 'domcontentloaded' });
  await page.getByRole('button', { name: 'ذكرى جديدة' }).first().waitFor({ timeout: 15000 });
  return { page, context };
}

async function run(name, fn) {
  try {
    const detail = await fn();
    log(`ok   ${name}${detail ? ` -> ${detail}` : ''}`);
  } catch (error) {
    failed += 1;
    log(`FAIL ${name}: ${error.message}`);
  }
}

await bootstrap();

await run('image memory from the form', async () => {
  const { page, context } = await openPage();
  await page.getByRole('button', { name: 'ذكرى جديدة' }).first().click();
  await page.getByLabel('العنوان').fill('صورة من الاختبار');
  await page.locator('input[type=file]').setInputFiles('/tmp/test-image.png');
  await page.locator('.attach-list li').first().waitFor({ timeout: 10000 });
  const staged = await page.locator('.attach-list').innerText();
  assert(staged.includes('سيُرفع عند الحفظ'), 'image not staged');
  await page.getByRole('button', { name: 'حفظ الذكرى' }).click();
  await page.getByRole('heading', { name: 'صورة من الاختبار' }).waitFor({ timeout: 20000 });
  await page.locator('.attachment').first().waitFor({ timeout: 10000 });
  const preview = await page.locator('img.preview').count();
  assert(preview >= 1, 'image preview missing on detail');
  await context.close();
  return 'image uploaded and previewed';
});

await run('link memory with validation and preview', async () => {
  const { page, context } = await openPage();
  await page.getByRole('button', { name: 'ذكرى جديدة' }).first().click();
  await page.getByLabel('العنوان').fill('رابط من الاختبار');
  await page.getByLabel('رابط مرفق').fill('not-a-url');
  await page.getByRole('button', { name: 'تحقق' }).click();
  const error = await page.locator('.link-note').innerText({ timeout: 5000 });
  assert(error.includes('غير صالح'), `no validation error: ${error}`);
  await page.getByLabel('رابط مرفق').fill('https://example.com/research/2026');
  await page.getByRole('button', { name: 'تحقق' }).click();
  await page.locator('.link-preview').waitFor({ timeout: 5000 });
  await page.getByRole('button', { name: 'حفظ الذكرى' }).click();
  await page.getByRole('heading', { name: 'رابط من الاختبار' }).waitFor({ timeout: 20000 });
  const link = await page.locator('.source-link').innerText();
  assert(link.includes('example.com'), `link missing on detail: ${link}`);
  await context.close();
  return `rejected bad url, saved ${link}`;
});

await run('in-app recording from the form', async () => {
  const { page, context } = await openPage();
  await page.getByRole('button', { name: 'ذكرى جديدة' }).first().click();
  await page.getByLabel('العنوان').fill('تسجيل داخل النموذج');
  await page.getByRole('button', { name: 'تسجيل صوتي' }).click();
  await page.getByRole('button', { name: 'بدء التسجيل' }).click();
  await page.waitForTimeout(2200);
  const timer = await page.locator('.recorder-time').innerText();
  await page.getByRole('button', { name: 'إيقاف وحفظ' }).click();
  await page.locator('.attach-list li').first().waitFor({ timeout: 15000 });
  await page.getByRole('button', { name: 'حفظ الذكرى' }).click();
  await page.getByRole('heading', { name: 'تسجيل داخل النموذج' }).waitFor({ timeout: 25000 });
  const audio = await page.locator('audio').count();
  assert(audio >= 1, 'no audio player');
  await page.screenshot({ path: '/tmp/dm-recording-detail.png', fullPage: true });
  await context.close();
  return `timer ${timer}, audio player present`;
});

await run('voice type without attachment warns', async () => {
  const { page, context } = await openPage();
  await page.getByRole('button', { name: 'ذكرى جديدة' }).first().click();
  await page.getByLabel('العنوان').fill('صوتي بدون مرفق');
  await page.getByLabel('النوع').selectOption('audio');
  await page.getByRole('button', { name: 'حفظ الذكرى' }).click();
  const warning = await page.locator('.form-error').first().innerText({ timeout: 8000 });
  assert(warning.includes('بدون أي تسجيل'), `no warning: ${warning}`);
  await context.close();
  return 'warned and blocked';
});

await browser.close();
console.log(failed === 0 ? 'ALL BROWSER CHECKS PASSED' : `${failed} BROWSER CHECKS FAILED`);
process.exit(failed === 0 ? 0 : 1);
