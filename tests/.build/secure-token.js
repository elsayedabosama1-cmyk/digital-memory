// worker/lib/secure-token.ts
var enc = new TextEncoder();
var dec = new TextDecoder();
function b64(bytes) {
  let out = "";
  for (const byte of bytes) out += String.fromCharCode(byte);
  return btoa(out);
}
function unb64(value) {
  const raw = atob(value);
  const bytes = new Uint8Array(raw.length);
  for (let i = 0; i < raw.length; i += 1) bytes[i] = raw.charCodeAt(i);
  return bytes;
}
async function keyFrom(secret) {
  const digest = await crypto.subtle.digest("SHA-256", enc.encode(`dm-token-key-v1:${secret}`));
  return crypto.subtle.importKey("raw", digest, { name: "AES-GCM" }, false, ["encrypt", "decrypt"]);
}
async function sealToken(secret, plaintext, keyVersion = 1) {
  const key = await keyFrom(secret);
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const cipher = await crypto.subtle.encrypt({ name: "AES-GCM", iv }, key, enc.encode(plaintext));
  return { cipher: `${b64(iv)}.${b64(new Uint8Array(cipher))}`, keyVersion };
}
async function openToken(secret, sealed) {
  const [ivPart, bodyPart] = sealed.split(".");
  if (!ivPart || !bodyPart) throw new Error("malformed sealed token");
  const key = await keyFrom(secret);
  const plain = await crypto.subtle.decrypt(
    { name: "AES-GCM", iv: unb64(ivPart) },
    key,
    unb64(bodyPart)
  );
  return dec.decode(plain);
}
function tokenHint(sealed) {
  const body = sealed.split(".")[1] ?? "";
  return body.slice(-6);
}
export {
  openToken,
  sealToken,
  tokenHint
};
