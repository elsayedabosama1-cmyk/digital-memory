import { chromium } from 'playwright';
const URL = 'https://digital-memory-staging.elsayedabosama1.workers.dev';
const sets = {
  withFile: ['--use-fake-ui-for-media-stream', '--use-fake-device-for-media-stream', '--use-file-for-fake-audio-capture=/tmp/fx/fake.wav'],
  noOutOfProcess: ['--use-fake-ui-for-media-stream', '--use-fake-device-for-media-stream', '--use-file-for-fake-audio-capture=/tmp/fx/fake.wav', '--disable-features=AudioServiceOutOfProcess,MediaFoundationVideoCapture'],
};
for (const [name, args] of Object.entries(sets)) {
  const browser = await chromium.launch(args ? { args } : { headless: false, args: ['--use-fake-ui-for-media-stream', '--use-fake-device-for-media-stream'] });
  const ctx = await browser.newContext({ permissions: ['microphone'] });
  const page = await ctx.newPage();
  await page.goto(URL, { waitUntil: 'domcontentloaded' });
  const r = await page.evaluate(async () => {
    try { const s = await navigator.mediaDevices.getUserMedia({ audio: true }); const n = s.getAudioTracks().length; s.getTracks().forEach(t=>t.stop()); return 'ok tracks=' + n; }
    catch (e) { return e.name + ': ' + e.message; }
  });
  console.log(name, '->', r);
  await browser.close();
}
