// worker/lib/crypto.ts
var enc = new TextEncoder();
function arrayBufferToBase64(buffer) {
  const bytes = new Uint8Array(buffer);
  let binary = "";
  const chunk = 32768;
  for (let i = 0; i < bytes.length; i += chunk) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunk));
  }
  return btoa(binary);
}

// worker/ai.ts
var EMBED_MODEL = "@cf/baai/bge-m3";
var EMBED_FALLBACK = "@cf/baai/bge-large-en-v1.5";
var TRANSCRIBE_MODELS = ["@cf/openai/whisper-large-v3-turbo", "@cf/openai/whisper"];
var CHAT_MODELS = ["@cf/meta/llama-3.1-8b-instruct", "@cf/meta/llama-3.2-3b-instruct"];
function chunkText(text, size = 900, overlap = 120) {
  const clean = text.replace(/\r\n/g, "\n").trim();
  if (!clean) return [];
  const chunks = [];
  let cursor = 0;
  while (cursor < clean.length) {
    let end = Math.min(cursor + size, clean.length);
    if (end < clean.length) {
      const window = clean.slice(cursor, end);
      const breakAt = Math.max(window.lastIndexOf("\n\n"), window.lastIndexOf(". "), window.lastIndexOf("\u061F "), window.lastIndexOf("! "));
      if (breakAt > size * 0.5) end = cursor + breakAt + 1;
    }
    const slice = clean.slice(cursor, end).trim();
    if (slice) chunks.push({ text: slice, start: cursor, end });
    if (end >= clean.length) break;
    cursor = Math.max(end - overlap, cursor + 1);
  }
  return chunks;
}
function asNumberArray(value) {
  if (Array.isArray(value) && value.every((n) => typeof n === "number")) return value;
  return null;
}
async function embedTexts(env, texts) {
  if (texts.length === 0) return { vectors: [], model: EMBED_MODEL };
  for (const model of [EMBED_MODEL, EMBED_FALLBACK]) {
    try {
      const result = await env.AI.run(model, { text: texts });
      const data = result?.data;
      if (Array.isArray(data)) {
        const vectors = data.map((item) => asNumberArray(item)).filter((v) => Boolean(v));
        if (vectors.length === texts.length) return { vectors, model };
      }
    } catch (err) {
      console.error("embed_failed", model, err instanceof Error ? err.message : String(err));
    }
  }
  return null;
}
function cosine(a, b) {
  const len = Math.min(a.length, b.length);
  let dot = 0;
  let na = 0;
  let nb = 0;
  for (let i = 0; i < len; i++) {
    dot += a[i] * b[i];
    na += a[i] * a[i];
    nb += b[i] * b[i];
  }
  if (na === 0 || nb === 0) return 0;
  return dot / (Math.sqrt(na) * Math.sqrt(nb));
}
function normalizeSegments(raw) {
  if (!Array.isArray(raw)) return [];
  const out = [];
  for (const item of raw) {
    if (!item || typeof item !== "object") continue;
    const seg = item;
    const text = typeof seg.text === "string" ? seg.text.trim() : "";
    if (!text) continue;
    const start = typeof seg.start === "number" ? seg.start : null;
    const end = typeof seg.end === "number" ? seg.end : null;
    out.push({ start, end, text });
  }
  return out;
}
async function transcribeAudio(env, bytes, mime) {
  const errors = [];
  for (const model of TRANSCRIBE_MODELS) {
    try {
      const result = await env.AI.run(model, {
        audio: arrayBufferToBase64(bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength)),
        mime_type: mime
      });
      const text = typeof result?.text === "string" ? result.text.trim() : "";
      if (text) {
        const segments = normalizeSegments(result.segments);
        return { text, segments, model, language: typeof result.language === "string" ? result.language : null };
      }
      errors.push(`${model}: empty transcript`);
    } catch (err) {
      errors.push(`${model}: ${err instanceof Error ? err.message : String(err)}`);
    }
  }
  throw new Error(`transcription_failed ${errors.join(" | ")}`);
}
function paragraphsFromSegments(segments, targetSeconds = 45) {
  if (segments.length === 0) return [];
  const paragraphs = [];
  let current = null;
  for (const seg of segments) {
    if (!current) {
      current = { ...seg };
      continue;
    }
    const span = seg.start !== null && current.start !== null ? seg.end !== null ? seg.end - current.start : seg.start - current.start : 0;
    if (span > targetSeconds) {
      paragraphs.push(current);
      current = { ...seg };
    } else {
      current.text = `${current.text} ${seg.text}`.trim();
      current.end = seg.end ?? current.end;
    }
  }
  if (current) paragraphs.push(current);
  return paragraphs;
}
function extractJsonBlock(raw) {
  const fenced = raw.match(/```(?:json)?\s*([\s\S]*?)```/i);
  const candidate = fenced ? fenced[1] : raw;
  const start = candidate.indexOf("{");
  const end = candidate.lastIndexOf("}");
  if (start >= 0 && end > start) return candidate.slice(start, end + 1);
  return candidate.trim();
}
async function chatText(env, system, user, maxTokens = 900) {
  const errors = [];
  for (const model of CHAT_MODELS) {
    try {
      const result = await env.AI.run(model, {
        messages: [
          { role: "system", content: system },
          { role: "user", content: user }
        ],
        max_tokens: maxTokens,
        temperature: 0.2
      });
      const text = typeof result?.response === "string" ? result.response : "";
      if (text.trim()) return { text: text.trim(), model };
      errors.push(`${model}: empty`);
    } catch (err) {
      errors.push(`${model}: ${err instanceof Error ? err.message : String(err)}`);
    }
  }
  throw new Error(`chat_failed ${errors.join(" | ")}`);
}
var ENTITY_TYPES = /* @__PURE__ */ new Set(["person", "place", "org", "date", "number", "decision", "promise", "topic"]);
function regexEntities(text) {
  const out = [];
  const datePattern = /\b(\d{1,2}[/-]\d{1,2}[/-]\d{2,4}|\d{4}-\d{2}-\d{2})\b/g;
  const numberPattern = /\b\d+(?:[.,]\d+)?\s?(?:%|جنيه|دولار|ريال|ألف|مليون|مليار)?\b/g;
  for (const match of text.matchAll(datePattern)) out.push({ type: "date", value: match[0] });
  for (const match of text.matchAll(numberPattern)) {
    if (match[0].trim().length > 1) out.push({ type: "number", value: match[0].trim() });
  }
  const seen = /* @__PURE__ */ new Set();
  return out.filter((item) => {
    const key = `${item.type}:${item.value}`;
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  }).slice(0, 40);
}
async function extractEntities(env, text) {
  const deterministic = regexEntities(text);
  const system = '\u0623\u0646\u062A \u0645\u062D\u0631\u0643 \u0627\u0633\u062A\u062E\u0631\u0627\u062C \u0645\u0639\u0644\u0648\u0645\u0627\u062A. \u0623\u0639\u062F JSON \u0641\u0642\u0637 \u0628\u062F\u0648\u0646 \u0623\u064A \u0634\u0631\u062D. \u0627\u0644\u0634\u0643\u0644: {"entities":[{"type":"person|place|org|date|number|decision|promise|topic","value":"\u0627\u0644\u0646\u0635 \u0643\u0645\u0627 \u0648\u0631\u062F"}],"summary":"\u0645\u0644\u062E\u0635 \u0645\u0646 \u0633\u0637\u0631\u064A\u0646"}. \u0644\u0627 \u062A\u062E\u062A\u0631\u0639 \u0645\u0639\u0644\u0648\u0645\u0627\u062A \u063A\u064A\u0631 \u0645\u0648\u062C\u0648\u062F\u0629 \u0641\u064A \u0627\u0644\u0646\u0635.';
  const user = `\u0627\u0644\u0646\u0635:
${text.slice(0, 6e3)}`;
  try {
    const { text: raw, model } = await chatText(env, system, user, 700);
    const parsed = JSON.parse(extractJsonBlock(raw));
    const entities = [];
    if (Array.isArray(parsed.entities)) {
      for (const item of parsed.entities) {
        if (!item || typeof item !== "object") continue;
        const rec = item;
        const type = typeof rec.type === "string" ? rec.type.toLowerCase() : "";
        const value = typeof rec.value === "string" ? rec.value.trim() : "";
        if (!value || !ENTITY_TYPES.has(type)) continue;
        entities.push({ type, value: value.slice(0, 200) });
      }
    }
    const merged = [...entities, ...deterministic];
    const unique = /* @__PURE__ */ new Map();
    for (const item of merged) unique.set(`${item.type}:${item.value}`, item);
    return {
      entities: [...unique.values()].slice(0, 60),
      summary: typeof parsed.summary === "string" ? parsed.summary.slice(0, 1e3) : "",
      model
    };
  } catch (err) {
    console.error("extract_failed", err instanceof Error ? err.message : String(err));
    return { entities: deterministic, summary: "", model: "regex-only" };
  }
}
export {
  CHAT_MODELS,
  EMBED_FALLBACK,
  EMBED_MODEL,
  TRANSCRIBE_MODELS,
  chatText,
  chunkText,
  cosine,
  embedTexts,
  extractEntities,
  paragraphsFromSegments,
  regexEntities,
  transcribeAudio
};
