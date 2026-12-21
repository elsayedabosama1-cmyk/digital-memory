import { chromium } from 'playwright';
const BASE = process.env.BASE_URL;
const CODE = process.env.ENROLL_CODE;
const PHASE = process.env.PHASE;
const STATE = '/tmp/dm-state-ui.json';
const browser = await chromium.launch();
const ctx = await browser.newContext({ locale: 'ar-EG', viewport: { width: 390, height: 844 }, ...(PHASE === 'shot' ? { storageState: STATE } : {}) });
const page = await ctx.newPage();
await page.goto(BASE, { waitUntil: 'domcontentloaded' });
await page.waitForFunction(() => document.querySelector('.app') || document.querySelector('.locked'), null, { timeout: 30000 });
if (PHASE === 'enroll') {
  if (await page.locator('.locked').count()) {
    await page.getByLabel('كود التسجيل').fill(CODE);
    await page.getByRole('button', { name: 'تسجيل هذا الجهاز' }).click();
    await page.waitForSelector('.app', { timeout: 15000 }).catch(async () => {
      console.log('LOCKED TEXT:', (await page.locator('body').innerText()).replace(/\s+/g, ' ').slice(0, 500));
      await page.screenshot({ path: '/downloads/locked-debug.png' });
      throw new Error('enroll failed');
    });
  }
  await ctx.storageState({ path: STATE });
  console.log('enrolled');
} else {
  await page.goto(`${BASE}/#/settings`, { waitUntil: 'domcontentloaded' });
  await page.waitForSelector('.app', { timeout: 20000 });
  await page.waitForTimeout(1500);
  const rebuild = page.getByRole('button', { name: 'تحديث الفحص' });
  await rebuild.scrollIntoViewIfNeeded();
  await rebuild.click();
  await page.waitForTimeout(2500);
  const panel = page.locator('.panel', { hasText: 'فحص التكرار' });
  await panel.scrollIntoViewIfNeeded();
  await page.screenshot({ path: '/downloads/dedupe-panel.png', fullPage: false });
  const box = await panel.boundingBox();
  if (box) await page.screenshot({ path: '/downloads/dedupe-panel-full.png', clip: { x: 0, y: box.y, width: 390, height: Math.min(box.height, 1600) }, fullPage: true });
  console.log(JSON.stringify({ text: (await panel.innerText()).replace(/\s+/g, ' ').slice(0, 600) }, null, 2));
}
await browser.close();
