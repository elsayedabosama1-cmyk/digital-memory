import test from 'node:test';
import assert from 'node:assert/strict';
import { validateMemoryInput, sniffFile, fileExtension, MAX_FILE_BYTES } from '../.build/validate.js';

const pdf = new Uint8Array([0x25, 0x50, 0x44, 0x46, 0x2d, 0x31, 0x2e, 0x34]);
const png = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 0]);
const mp3 = new Uint8Array([0x49, 0x44, 0x33, 0x03, 0, 0, 0, 0, 0, 0]);
const zip = new Uint8Array([0x50, 0x4b, 0x03, 0x04, 0, 0, 0, 0]);

test('validateMemoryInput normalizes and trims', () => {
  const input = validateMemoryInput({ title: '  عنوان  ', content: 'نص', category: 'عمل', tags: ['أ', 'أ', 'ب'], pinned: true });
  assert.equal(input.title, 'عنوان');
  assert.equal(input.category, 'عمل');
  assert.deepEqual(input.tags, ['أ', 'ب']);
  assert.equal(input.pinned, true);
  assert.equal(input.kind, 'note');
});

test('validateMemoryInput rejects empty memories', () => {
  assert.throws(() => validateMemoryInput({ title: '   ', content: '' }), /اكتب عنوانًا/);
});

test('validateMemoryInput rejects non http urls', () => {
  assert.throws(() => validateMemoryInput({ title: 'x', sourceUrl: 'javascript:alert(1)' }), /http/);
  const ok = validateMemoryInput({ title: 'x', sourceUrl: 'https://example.com/a' });
  assert.equal(ok.sourceUrl, 'https://example.com/a');
});

test('validateMemoryInput clamps unknown kinds to note', () => {
  assert.equal(validateMemoryInput({ title: 'x', kind: 'weird' }).kind, 'note');
  assert.equal(validateMemoryInput({ title: 'x', kind: 'audio' }).kind, 'audio');
});

test('sniffFile detects real signatures regardless of extension', () => {
  assert.equal(sniffFile(pdf, 'text/plain', 'file.txt').mime, 'application/pdf');
  assert.equal(sniffFile(png, 'application/octet-stream', 'x.bin').kind, 'image');
  assert.equal(sniffFile(mp3, '', 'a.mp3').kind, 'audio');
  assert.equal(sniffFile(zip, 'application/vnd.openxmlformats-officedocument.wordprocessingml.document', 'a.docx').kind, 'document');
});

const ebml = [0x1a, 0x45, 0xdf, 0xa3];
const webmAudioBytes = new Uint8Array([...ebml, 0, 0, 0, 0, ...new TextEncoder().encode('A_OPUS')]);
const webmVideoBytes = new Uint8Array([...ebml, 0, 0, 0, 0, ...new TextEncoder().encode('V_VP8'), 0, ...new TextEncoder().encode('A_OPUS')]);
const oggAudioBytes = new Uint8Array([...new TextEncoder().encode('OggS'), 0, 0, 0, ...new TextEncoder().encode('OpusHead')]);
const oggVideoBytes = new Uint8Array([...new TextEncoder().encode('OggS'), 0, 0, 0, ...new TextEncoder().encode('theora')]);

test('sniffFile reads the webm container to separate audio from video', () => {
  const audio = sniffFile(webmAudioBytes, 'video/webm', 'recording.webm');
  assert.equal(audio.kind, 'audio');
  assert.equal(audio.mime, 'audio/webm');
  const video = sniffFile(webmVideoBytes, 'video/webm', 'clip.webm');
  assert.equal(video.kind, 'video');
  assert.equal(sniffFile(oggAudioBytes, 'audio/ogg', 'a.ogg').kind, 'audio');
  assert.equal(sniffFile(oggVideoBytes, 'video/ogg', 'v.ogg').kind, 'video');
});

test('sniffFile rejects unknown and zip bombs', () => {
  assert.throws(() => sniffFile(new Uint8Array([0x00, 0x01, 0x02, 0x03]), 'application/zip', 'a.zip'), /غير مدعوم/);
  assert.throws(() => sniffFile(zip, 'application/zip', 'a.zip'), /ZIP/);
});

test('sniffFile accepts plain text', () => {
  assert.equal(sniffFile(new TextEncoder().encode('مرحبا'), 'text/plain', 'a.txt').kind, 'document');
});

test('fileExtension maps mime types', () => {
  assert.equal(fileExtension('application/pdf'), 'pdf');
  assert.equal(fileExtension('audio/mpeg'), 'mp3');
  assert.equal(fileExtension('unknown/type'), 'bin');
  assert.equal(MAX_FILE_BYTES, 25 * 1024 * 1024);
});
