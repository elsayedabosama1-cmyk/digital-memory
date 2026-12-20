import { chromium } from 'playwright';
const sets = {
  base: ['--use-fake-ui-for-media-stream', '--use-fake-device-for-media-stream'],
  withFile: ['--use-fake-ui-for-media-stream', '--use-fake-device-for-media-stream', '--use-file-for-fake-audio-capture=/tmp/fx/fake.wav'],
  headfulFlag: ['--use-fake-ui-for-media-stream', '--use-fake-device-for-media-stream', '--no-sandbox', '--disable-features=AudioServiceOutOfProcess'],
};
for (const [name, args] of Object.entries(sets)) {
  const browser = await chromium.launch({ args });
  const ctx = await browser.newContext({ permissions: ['microphone'] });
  const page = await ctx.newPage();
  await page.goto('about:blank');
  const r = await page.evaluate(async () => {
    try { const s = await navigator.mediaDevices.getUserMedia({ audio: true }); s.getTracks().forEach(t=>t.stop()); return 'ok'; }
    catch (e) { return e.name + ': ' + e.message; }
  });
  console.log(name, '->', r);
  await browser.close();
}
