import { HttpError } from './http';

export const MEMORY_KINDS = ['note', 'link', 'document', 'audio', 'image', 'video'] as const;
export type MemoryKind = (typeof MEMORY_KINDS)[number];

export const MAX_FILE_BYTES = 25 * 1024 * 1024;

export interface MemoryInput {
  title: string;
  content: string;
  kind: MemoryKind;
  category: string;
  sourceUrl: string | null;
  occurredAt: string | null;
  occurredPrecision: 'day' | 'month' | 'year' | null;
  tags: string[];
  pinned: boolean;
  favorite: boolean;
}

function str(value: unknown, max: number): string {
  if (typeof value !== 'string') return '';
  return value.trim().slice(0, max);
}

function isoOrNull(value: unknown): string | null {
  if (typeof value !== 'string' || !value.trim()) return null;
  const parsed = new Date(value);
  if (Number.isNaN(parsed.getTime())) return null;
  return parsed.toISOString();
}

export function validateMemoryInput(body: Record<string, unknown>): MemoryInput {
  const title = str(body.title, 300);
  const content = str(body.content, 200_000);
  const kindRaw = str(body.kind, 20) || 'note';
  const kind = (MEMORY_KINDS as readonly string[]).includes(kindRaw) ? (kindRaw as MemoryKind) : 'note';
  const sourceRaw = str(body.sourceUrl, 2000);
  let sourceUrl: string | null = null;
  if (sourceRaw) {
    try {
      const parsed = new URL(sourceRaw);
      if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
        throw new HttpError(400, 'الرابط يجب أن يبدأ بـ http أو https', 'invalid_url');
      }
      sourceUrl = parsed.toString();
    } catch (err) {
      if (err instanceof HttpError) throw err;
      throw new HttpError(400, 'الرابط غير صالح', 'invalid_url');
    }
  }
  if (!title && !content && !sourceUrl) {
    throw new HttpError(400, 'اكتب عنوانًا أو محتوى أو رابطًا قبل الحفظ', 'empty_memory');
  }
  const tagsInput = Array.isArray(body.tags) ? body.tags : [];
  const tags = [...new Set(tagsInput.map((t) => str(t, 40)).filter(Boolean))].slice(0, 20);
  const precisionRaw = str(body.occurredPrecision, 10);
  const occurredPrecision = precisionRaw === 'month' || precisionRaw === 'year' || precisionRaw === 'day' ? precisionRaw : null;
  return {
    title: title || 'بدون عنوان',
    content,
    kind,
    category: str(body.category, 60) || 'عام',
    sourceUrl,
    occurredAt: isoOrNull(body.occurredAt),
    occurredPrecision,
    tags,
    pinned: body.pinned === true,
    favorite: body.favorite === true,
  };
}

export interface SniffResult {
  kind: MemoryKind;
  mime: string;
}

function startsWith(bytes: Uint8Array, signature: number[]): boolean {
  if (bytes.length < signature.length) return false;
  return signature.every((value, index) => bytes[index] === value);
}

function ascii(bytes: Uint8Array, start: number, length: number): string {
  return String.fromCharCode(...bytes.subarray(start, start + length));
}

export function sniffFile(bytes: Uint8Array, declaredMime: string, filename: string): SniffResult {
  const declared = (declaredMime || '').toLowerCase();
  const ext = filename.toLowerCase().split('.').pop() || '';

  if (startsWith(bytes, [0x25, 0x50, 0x44, 0x46])) return { kind: 'document', mime: 'application/pdf' };
  if (startsWith(bytes, [0x89, 0x50, 0x4e, 0x47])) return { kind: 'image', mime: 'image/png' };
  if (startsWith(bytes, [0xff, 0xd8, 0xff])) return { kind: 'image', mime: 'image/jpeg' };
  if (startsWith(bytes, [0x47, 0x49, 0x46, 0x38])) return { kind: 'image', mime: 'image/gif' };
  if (ascii(bytes, 0, 4) === 'RIFF' && ascii(bytes, 8, 4) === 'WEBP') return { kind: 'image', mime: 'image/webp' };
  if (ascii(bytes, 0, 4) === 'RIFF' && ascii(bytes, 8, 4) === 'WAVE') return { kind: 'audio', mime: 'audio/wav' };
  if (ascii(bytes, 4, 4) === 'ftyp') {
    const brand = ascii(bytes, 8, 4);
    if (brand.startsWith('M4A')) return { kind: 'audio', mime: 'audio/mp4' };
    if (brand.startsWith('qt')) return { kind: 'video', mime: 'video/quicktime' };
    return { kind: 'video', mime: 'video/mp4' };
  }
  if (ascii(bytes, 0, 4) === 'OggS') return { kind: 'audio', mime: 'audio/ogg' };
  if (startsWith(bytes, [0x1a, 0x45, 0xdf, 0xa3])) return { kind: 'video', mime: 'video/webm' };
  if (startsWith(bytes, [0x49, 0x44, 0x33])) return { kind: 'audio', mime: 'audio/mpeg' };
  if (bytes.length > 2 && bytes[0] === 0xff && (bytes[1] & 0xe0) === 0xe0) return { kind: 'audio', mime: 'audio/mpeg' };
  if (startsWith(bytes, [0x50, 0x4b, 0x03, 0x04])) {
    if (declared.includes('wordprocessingml') || ext === 'docx') {
      return { kind: 'document', mime: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document' };
    }
    throw new HttpError(415, 'ملفات ZIP غير مدعومة', 'unsupported_type');
  }
  // Only plain text is accepted. Markup, SVG and scripts are refused: they would be
  // served from the application origin and could execute in the user's session.
  const unsafeText = ['text/html', 'application/xhtml+xml', 'image/svg+xml', 'text/xml', 'application/xml',
    'text/javascript', 'application/javascript', 'text/css'];
  if (unsafeText.includes(declared)) {
    throw new HttpError(415, 'هذا النوع غير مسموح لأسباب أمنية. المسموح نص عادي فقط', 'unsafe_type');
  }
  if (declared === 'text/plain' || (declared === '' && (ext === 'txt' || ext === 'md'))) {
    return { kind: 'document', mime: 'text/plain' };
  }
  throw new HttpError(415, 'نوع الملف غير مدعوم. المسموح: صور، PDF، DOCX، TXT، صوت، فيديو', 'unsupported_type');
}

export function fileExtension(mime: string): string {
  const map: Record<string, string> = {
    'application/pdf': 'pdf',
    'image/png': 'png',
    'image/jpeg': 'jpg',
    'image/gif': 'gif',
    'image/webp': 'webp',
    'audio/wav': 'wav',
    'audio/mp4': 'm4a',
    'audio/ogg': 'ogg',
    'audio/mpeg': 'mp3',
    'video/mp4': 'mp4',
    'video/webm': 'webm',
    'video/quicktime': 'mov',
    'text/plain': 'txt',
    'application/vnd.openxmlformats-officedocument.wordprocessingml.document': 'docx',
  };
  return map[mime] || 'bin';
}
