// worker/lib/http.ts
var HttpError = class extends Error {
  status;
  code;
  details;
  constructor(status, message, code = "error", details) {
    super(message);
    this.status = status;
    this.code = code;
    this.details = details;
  }
};

// worker/lib/validate.ts
var MEMORY_KINDS = ["note", "link", "document", "audio", "image", "video"];
var MAX_FILE_BYTES = 25 * 1024 * 1024;
var OOXML_MARKERS = [
  { marker: "word/", mime: "application/vnd.openxmlformats-officedocument.wordprocessingml.document", ext: "docx" },
  { marker: "xl/", mime: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet", ext: "xlsx" },
  { marker: "ppt/", mime: "application/vnd.openxmlformats-officedocument.presentationml.presentation", ext: "pptx" }
];
var OLE_MIME = {
  doc: "application/msword",
  xls: "application/vnd.ms-excel",
  ppt: "application/vnd.ms-powerpoint"
};
function asciiWindow(bytes, length) {
  return String.fromCharCode(...bytes.subarray(0, Math.min(bytes.length, length)));
}
function str(value, max) {
  if (typeof value !== "string") return "";
  return value.trim().slice(0, max);
}
function isoOrNull(value) {
  if (typeof value !== "string" || !value.trim()) return null;
  const parsed = new Date(value);
  if (Number.isNaN(parsed.getTime())) return null;
  return parsed.toISOString();
}
function validateMemoryInput(body) {
  const title = str(body.title, 300);
  const content = str(body.content, 2e5);
  const kindRaw = str(body.kind, 20) || "note";
  const kind = MEMORY_KINDS.includes(kindRaw) ? kindRaw : "note";
  const sourceRaw = str(body.sourceUrl, 2e3);
  let sourceUrl = null;
  if (sourceRaw) {
    try {
      const parsed = new URL(sourceRaw);
      if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
        throw new HttpError(400, "\u0627\u0644\u0631\u0627\u0628\u0637 \u064A\u062C\u0628 \u0623\u0646 \u064A\u0628\u062F\u0623 \u0628\u0640 http \u0623\u0648 https", "invalid_url");
      }
      sourceUrl = parsed.toString();
    } catch (err) {
      if (err instanceof HttpError) throw err;
      throw new HttpError(400, "\u0627\u0644\u0631\u0627\u0628\u0637 \u063A\u064A\u0631 \u0635\u0627\u0644\u062D", "invalid_url");
    }
  }
  if (!title && !content && !sourceUrl) {
    throw new HttpError(400, "\u0627\u0643\u062A\u0628 \u0639\u0646\u0648\u0627\u0646\u064B\u0627 \u0623\u0648 \u0645\u062D\u062A\u0648\u0649 \u0623\u0648 \u0631\u0627\u0628\u0637\u064B\u0627 \u0642\u0628\u0644 \u0627\u0644\u062D\u0641\u0638", "empty_memory");
  }
  const tagsInput = Array.isArray(body.tags) ? body.tags : [];
  const tags = [...new Set(tagsInput.map((t) => str(t, 40)).filter(Boolean))].slice(0, 20);
  const precisionRaw = str(body.occurredPrecision, 10);
  const occurredPrecision = precisionRaw === "month" || precisionRaw === "year" || precisionRaw === "day" ? precisionRaw : null;
  return {
    title: title || "\u0628\u062F\u0648\u0646 \u0639\u0646\u0648\u0627\u0646",
    content,
    kind,
    category: str(body.category, 60) || "\u0639\u0627\u0645",
    sourceUrl,
    occurredAt: isoOrNull(body.occurredAt),
    occurredPrecision,
    tags,
    pinned: body.pinned === true,
    favorite: body.favorite === true
  };
}
function startsWith(bytes, signature) {
  if (bytes.length < signature.length) return false;
  return signature.every((value, index) => bytes[index] === value);
}
function ascii(bytes, start, length) {
  return String.fromCharCode(...bytes.subarray(start, start + length));
}
function sniffFile(bytes, declaredMime, filename) {
  const declared = (declaredMime || "").toLowerCase();
  const ext = filename.toLowerCase().split(".").pop() || "";
  if (startsWith(bytes, [37, 80, 68, 70])) return { kind: "document", mime: "application/pdf" };
  if (startsWith(bytes, [137, 80, 78, 71])) return { kind: "image", mime: "image/png" };
  if (startsWith(bytes, [255, 216, 255])) return { kind: "image", mime: "image/jpeg" };
  if (startsWith(bytes, [71, 73, 70, 56])) return { kind: "image", mime: "image/gif" };
  if (ascii(bytes, 0, 4) === "RIFF" && ascii(bytes, 8, 4) === "WEBP") return { kind: "image", mime: "image/webp" };
  if (ascii(bytes, 0, 4) === "RIFF" && ascii(bytes, 8, 4) === "WAVE") return { kind: "audio", mime: "audio/wav" };
  if (ascii(bytes, 4, 4) === "ftyp") {
    const brand = ascii(bytes, 8, 4);
    if (brand.startsWith("M4A")) return { kind: "audio", mime: "audio/mp4" };
    if (brand.startsWith("qt")) return { kind: "video", mime: "video/quicktime" };
    return { kind: "video", mime: "video/mp4" };
  }
  if (ascii(bytes, 0, 4) === "OggS") {
    const window = asciiWindow(bytes, 65536);
    if (window.includes("theora") || window.includes("daala")) return { kind: "video", mime: "video/ogg" };
    return { kind: "audio", mime: "audio/ogg" };
  }
  if (ascii(bytes, 0, 4) === "fLaC") return { kind: "audio", mime: "audio/flac" };
  if (startsWith(bytes, [255, 241]) || startsWith(bytes, [255, 249])) return { kind: "audio", mime: "audio/aac" };
  if (ascii(bytes, 0, 4) === "RIFF" && ascii(bytes, 8, 4) === "AVI ") return { kind: "video", mime: "video/x-msvideo" };
  if (ascii(bytes, 0, 2) === "BM") return { kind: "image", mime: "image/bmp" };
  if (startsWith(bytes, [26, 69, 223, 163])) {
    const window = asciiWindow(bytes, 65536);
    const hasVideo = ["V_VP8", "V_VP9", "V_AV1", "V_MPEG4", "V_THEORA"].some((id) => window.includes(id));
    const hasAudio = ["A_OPUS", "A_VORBIS", "A_AAC", "A_PCM", "A_MPEG"].some((id) => window.includes(id));
    if (hasVideo) return { kind: "video", mime: "video/webm" };
    if (hasAudio) return { kind: "audio", mime: "audio/webm" };
    return declared.startsWith("audio/") ? { kind: "audio", mime: "audio/webm" } : { kind: "video", mime: "video/webm" };
  }
  if (startsWith(bytes, [73, 68, 51])) return { kind: "audio", mime: "audio/mpeg" };
  if (bytes.length > 2 && bytes[0] === 255 && (bytes[1] & 224) === 224) return { kind: "audio", mime: "audio/mpeg" };
  if (startsWith(bytes, [80, 75, 3, 4])) {
    const window = asciiWindow(bytes, 65536);
    for (const candidate of OOXML_MARKERS) {
      if (window.includes(candidate.marker) && (declared === "" || declared.includes("officedocument") || ext === candidate.ext)) {
        return { kind: "document", mime: candidate.mime };
      }
    }
    const declaredFamily = OOXML_MARKERS.find((candidate) => candidate.mime === declared && ext === candidate.ext);
    if (declaredFamily) return { kind: "document", mime: declaredFamily.mime };
    throw new HttpError(415, "\u0645\u0644\u0641\u0627\u062A ZIP \u063A\u064A\u0631 \u0645\u062F\u0639\u0648\u0645\u0629", "unsupported_type");
  }
  if (startsWith(bytes, [208, 207, 17, 224, 161, 177, 26, 225])) {
    const mime = OLE_MIME[ext];
    if (mime) return { kind: "document", mime };
    throw new HttpError(415, "\u0645\u0644\u0641\u0627\u062A Office \u0627\u0644\u0642\u062F\u064A\u0645\u0629 \u062A\u062D\u062A\u0627\u062C \u0627\u0645\u062A\u062F\u0627\u062F\u064B\u0627 \u0645\u0639\u0631\u0648\u0641\u064B\u0627 (doc \u0623\u0648 xls \u0623\u0648 ppt)", "unsupported_type");
  }
  if (ascii(bytes, 4, 4) === "ftyp" && /^(heic|heix|hevc|mif1|msf1|avif)/.test(ascii(bytes, 8, 4))) {
    const brand = ascii(bytes, 8, 4);
    return { kind: "image", mime: brand.startsWith("avif") ? "image/avif" : "image/heic" };
  }
  if (ascii(bytes, 4, 4) === "ftyp" && ascii(bytes, 8, 4).startsWith("MKV")) {
    return { kind: "video", mime: "video/x-matroska" };
  }
  const unsafeText = [
    "text/html",
    "application/xhtml+xml",
    "image/svg+xml",
    "text/xml",
    "application/xml",
    "text/javascript",
    "application/javascript",
    "text/css"
  ];
  if (unsafeText.includes(declared)) {
    throw new HttpError(415, "\u0647\u0630\u0627 \u0627\u0644\u0646\u0648\u0639 \u063A\u064A\u0631 \u0645\u0633\u0645\u0648\u062D \u0644\u0623\u0633\u0628\u0627\u0628 \u0623\u0645\u0646\u064A\u0629. \u0627\u0644\u0645\u0633\u0645\u0648\u062D \u0646\u0635 \u0639\u0627\u062F\u064A \u0641\u0642\u0637", "unsafe_type");
  }
  if (declared === "text/plain" || declared === "text/csv" || declared === "" && (ext === "txt" || ext === "md" || ext === "csv")) {
    return { kind: "document", mime: declared === "text/csv" ? "text/csv" : "text/plain" };
  }
  throw new HttpError(415, "\u0646\u0648\u0639 \u0627\u0644\u0645\u0644\u0641 \u063A\u064A\u0631 \u0645\u062F\u0639\u0648\u0645. \u0627\u0644\u0645\u0633\u0645\u0648\u062D: \u0635\u0648\u0631\u060C PDF\u060C DOCX\u060C TXT\u060C \u0635\u0648\u062A\u060C \u0641\u064A\u062F\u064A\u0648", "unsupported_type");
}
function fileExtension(mime) {
  const map = {
    "application/pdf": "pdf",
    "image/png": "png",
    "image/jpeg": "jpg",
    "image/gif": "gif",
    "image/webp": "webp",
    "audio/wav": "wav",
    "audio/mp4": "m4a",
    "audio/ogg": "ogg",
    "video/ogg": "ogg",
    "audio/mpeg": "mp3",
    "video/mp4": "mp4",
    "video/webm": "webm",
    "video/quicktime": "mov",
    "text/plain": "txt",
    "application/vnd.openxmlformats-officedocument.wordprocessingml.document": "docx",
    "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet": "xlsx",
    "application/vnd.openxmlformats-officedocument.presentationml.presentation": "pptx",
    "application/msword": "doc",
    "application/vnd.ms-excel": "xls",
    "application/vnd.ms-powerpoint": "ppt",
    "image/bmp": "bmp",
    "image/avif": "avif",
    "image/heic": "heic",
    "audio/flac": "flac",
    "audio/aac": "aac",
    "audio/webm": "webm",
    "video/x-msvideo": "avi",
    "video/x-matroska": "mkv",
    "text/csv": "csv"
  };
  return map[mime] || "bin";
}
export {
  MAX_FILE_BYTES,
  MEMORY_KINDS,
  fileExtension,
  sniffFile,
  validateMemoryInput
};
