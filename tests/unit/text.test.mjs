import test from 'node:test';
import assert from 'node:assert/strict';
import { chunkText, cosine, paragraphsFromSegments, regexEntities } from '../.build/ai.js';
import { ftsQuery } from '../.build/indexing.js';

test('chunkText splits long Arabic text and keeps order', () => {
  const text = Array.from({ length: 40 }, (_, index) => `الفقرة رقم ${index} تتحدث عن المشروع والقرارات.`).join('\n\n');
  const chunks = chunkText(text, 300, 60);
  assert.ok(chunks.length > 3, `expected several chunks, got ${chunks.length}`);
  for (const chunk of chunks) {
    assert.ok(chunk.text.length > 0);
    assert.ok(chunk.end > chunk.start);
  }
  assert.ok(chunks[0].text.startsWith('الفقرة رقم 0'));
  assert.equal(chunks[chunks.length - 1].end, text.trim().length);
});

test('chunkText returns nothing for empty text', () => {
  assert.deepEqual(chunkText('   \n\n  '), []);
});

test('cosine ranks similar vectors higher', () => {
  assert.ok(cosine([1, 0, 0], [1, 0, 0]) > 0.99);
  assert.ok(cosine([1, 0, 0], [0, 1, 0]) < 0.01);
  assert.equal(cosine([0, 0], [0, 0]), 0);
});

test('paragraphsFromSegments groups by time window', () => {
  const segments = [
    { start: 0, end: 10, text: 'السلام عليكم' },
    { start: 10, end: 20, text: 'نتكلم عن المشروع' },
    { start: 20, end: 30, text: 'القرار النهائي' },
    { start: 90, end: 100, text: 'فقرة جديدة' },
  ];
  const paragraphs = paragraphsFromSegments(segments, 45);
  assert.equal(paragraphs.length, 2);
  assert.ok(paragraphs[0].text.includes('القرار النهائي'));
  assert.equal(paragraphs[0].start, 0);
  assert.equal(paragraphs[1].start, 90);
});

test('regexEntities finds dates and numbers', () => {
  const entities = regexEntities('اتفقنا يوم 2026-12-20 على مبلغ 1500 جنيه وبنسبة 12%');
  const types = entities.map((entity) => entity.type);
  assert.ok(types.includes('date'));
  assert.ok(types.includes('number'));
  assert.ok(entities.some((entity) => entity.value.includes('2026-12-20')));
});

test('ftsQuery quotes tokens and drops operators', () => {
  const query = ftsQuery('مشروع "الذاكرة" OR (قرار*)');
  assert.ok(query.includes('"مشروع"'));
  assert.ok(!query.includes('*'));
  assert.ok(query.includes(' OR '));
  assert.equal(ftsQuery('   '), '');
});
