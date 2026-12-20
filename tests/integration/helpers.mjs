import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import crypto from 'node:crypto';

export const BASE = process.env.BASE_URL || 'http://127.0.0.1:8787';
export const ENROLL_CODE = 'local-dev-enroll-code';

export function sha256(value) {
  return crypto.createHash('sha256').update(value).digest('hex');
}

export function d1(sql) {
  const file = '/tmp/dm-test.sql';
  fs.writeFileSync(file, sql);
  const out = execFileSync('npx', ['wrangler', 'd1', 'execute', 'digital-memory-db', '--local', '--file', file, '--json'], {
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  const start = out.indexOf('[');
  if (start < 0) {
    if (/error|Error/.test(out)) throw new Error(`d1 error: ${out.slice(0, 300)}`);
    return [];
  }
  const parsed = JSON.parse(out.slice(start));
  const failed = parsed.find((item) => item && (item.success === false || item.error));
  if (failed) throw new Error(`d1 error: ${JSON.stringify(failed).slice(0, 300)}`);
  return parsed;
}

export class Client {
  constructor() {
    this.cookies = new Map();
  }

  cookieHeader() {
    return [...this.cookies.entries()].map(([key, value]) => `${key}=${value}`).join('; ');
  }

  storeCookies(response) {
    const raw = response.headers.getSetCookie ? response.headers.getSetCookie() : [];
    for (const item of raw) {
      const [pair] = item.split(';');
      const index = pair.indexOf('=');
      const name = pair.slice(0, index).trim();
      const value = pair.slice(index + 1).trim();
      if (value === '' ) this.cookies.delete(name);
      else this.cookies.set(name, value);
    }
  }

  async request(method, path, { body, form, headers = {}, client = true } = {}) {
    const init = { method, headers: { ...headers } };
    if (client) init.headers['x-dm-client'] = '1';
    if (this.cookies.size > 0) init.headers.cookie = this.cookieHeader();
    if (form) {
      init.body = form;
    } else if (body !== undefined) {
      init.headers['content-type'] = 'application/json';
      init.body = JSON.stringify(body);
    }
    const response = await fetch(`${BASE}${path}`, init);
    this.storeCookies(response);
    const type = response.headers.get('content-type') ?? '';
    const payload = type.includes('application/json') ? await response.json() : new Uint8Array(await response.arrayBuffer());
    return { status: response.status, headers: response.headers, body: payload };
  }

  get(path, options) { return this.request('GET', path, options); }
  post(path, body, options) { return this.request('POST', path, { ...options, body }); }
  patch(path, body, options) { return this.request('PATCH', path, { ...options, body }); }
  del(path, options) { return this.request('DELETE', path, options); }

  upload(path, bytes, filename, mime) {
    const form = new FormData();
    form.append('file', new Blob([bytes], { type: mime }), filename);
    return this.request('POST', path, { form });
  }
}

export function makePdf(text) {
  const objects = [];
  const header = '%PDF-1.4\n';
  const content = `BT /F1 14 Tf 72 700 Td (${text}) Tj ET`;
  objects.push('1 0 obj\n<< /Type /Catalog /Pages 2 0 R >>\nendobj\n');
  objects.push('2 0 obj\n<< /Type /Pages /Kids [3 0 R] /Count 1 >>\nendobj\n');
  objects.push('3 0 obj\n<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Contents 4 0 R /Resources << /Font << /F1 5 0 R >> >> >>\nendobj\n');
  objects.push(`4 0 obj\n<< /Length ${content.length} >>\nstream\n${content}\nendstream\nendobj\n`);
  objects.push('5 0 obj\n<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>\nendobj\n');
  let body = header;
  const offsets = [];
  for (const object of objects) {
    offsets.push(body.length);
    body += object;
  }
  const xrefStart = body.length;
  let xref = `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n`;
  for (const offset of offsets) xref += `${String(offset).padStart(10, '0')} 00000 n \n`;
  const trailer = `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${xrefStart}\n%%EOF\n`;
  return new TextEncoder().encode(body + xref + trailer);
}

export function makePng() {
  // 1x1 transparent PNG
  const base64 = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==';
  return Uint8Array.from(Buffer.from(base64, 'base64'));
}
