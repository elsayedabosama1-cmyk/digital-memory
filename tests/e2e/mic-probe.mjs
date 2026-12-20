import { chromium } from 'playwright';
const browser = await chromium.launch({ args: ['--use-fake-ui-for-media-stream', '--use-fake-device-for-media-stream'] });
const ctx = await browser.newContext({ permissions: ['microphone'], locale: 'ar-EG' });
const page = await ctx.newPage();
await page.goto('https://digital-memory-staging.elsayedabosama1.workers.dev', { waitUntil: 'domcontentloaded' });
const out = await page.evaluate(async () => {
  const res = { secure: window.isSecureContext, hasMediaDevices: Boolean(navigator.mediaDevices), hasRecorder: typeof MediaRecorder };
  try {
    const perm = await navigator.permissions.query({ name: 'microphone' });
    res.permission = perm.state;
  } catch (e) { res.permission = 'query failed: ' + e.name; }
  try {
    const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
    res.gum = 'ok tracks=' + stream.getAudioTracks().length;
    const types = ['audio/webm;codecs=opus', 'audio/webm', 'audio/mp4', 'audio/ogg;codecs=opus'];
    res.supported = types.filter((t) => MediaRecorder.isTypeSupported(t));
    const rec = new MediaRecorder(stream, res.supported.length ? { mimeType: res.supported[0] } : undefined);
    rec.start();
    await new Promise((r) => setTimeout(r, 800));
    rec.stop();
    stream.getTracks().forEach((t) => t.stop());
    res.recorder = 'started';
  } catch (e) { res.gum = 'error ' + e.name + ': ' + e.message; }
  return res;
});
console.log(JSON.stringify(out, null, 2));
await browser.close();
