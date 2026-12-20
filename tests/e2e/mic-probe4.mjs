import { chromium } from 'playwright';
const URL = 'https://digital-memory-staging.elsayedabosama1.workers.dev';
const attempts = [
  ['chromium-channel', { channel: 'chromium', args: ['--use-fake-ui-for-media-stream', '--use-fake-device-for-media-stream'] }],
  ['chromium-channel-file', { channel: 'chromium', args: ['--use-fake-ui-for-media-stream', '--use-fake-device-for-media-stream', '--use-file-for-fake-audio-capture=/tmp/fx/fake.wav'] }],
];
for (const [name, opts] of attempts) {
  try {
    const browser = await chromium.launch(opts);
    const ctx = await browser.newContext({ permissions: ['microphone'] });
    const page = await ctx.newPage();
    await page.goto(URL, { waitUntil: 'domcontentloaded' });
    const r = await page.evaluate(async () => {
      try {
        const s = await navigator.mediaDevices.getUserMedia({ audio: true });
        const n = s.getAudioTracks().length;
        const types = ['audio/webm;codecs=opus', 'audio/webm', 'audio/mp4'].filter((t) => MediaRecorder.isTypeSupported(t));
        const rec = new MediaRecorder(s, types.length ? { mimeType: types[0] } : undefined);
        const chunks = [];
        rec.ondataavailable = (e) => chunks.push(e.data.size);
        rec.start();
        await new Promise((res) => setTimeout(res, 900));
        rec.stop();
        await new Promise((res) => setTimeout(res, 300));
        s.getTracks().forEach((t) => t.stop());
        return `ok tracks=${n} types=${types.join(',')} chunks=${JSON.stringify(chunks)}`;
      } catch (e) { return e.name + ': ' + e.message; }
    });
    console.log(name, '->', r);
    await browser.close();
  } catch (e) { console.log(name, '-> launch failed: ' + String(e.message).split('\n')[0]); }
}
