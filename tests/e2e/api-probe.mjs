const BASE = 'https://digital-memory-staging.elsayedabosama1.workers.dev';
const code = process.env.CODE;
import { readFileSync } from 'node:fs';
const state = JSON.parse(readFileSync('/tmp/dm-state.json', 'utf8'));
const c = state.cookies.find((x) => x.name === 'dm_session');
const cookie = `dm_session=${c.value}`;
console.log('cookie from state');
const list = await (await fetch(`${BASE}/api/memories?limit=50`, { headers: { cookie } })).json();
const target = (list.memories || []).find((m) => m.title.includes('اختبار 6'));
console.log('memories', list.total, 'target', target?.id);
const detail = await (await fetch(`${BASE}/api/memories/${target.id}`, { headers: { cookie } })).json();
for (const a of detail.memory.attachments) {
  const lr = await fetch(`${BASE}/api/attachments/${a.id}/link`, { headers: { cookie } });
  const body = await lr.text();
  console.log(a.kind, a.mime, a.filename, '->', lr.status, body.slice(0, 120));
}
