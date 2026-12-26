// Shared by the sandboxed App and its local stdio server. MCP transports only
// public keys and authenticated ciphertext, never the console data or grant.
const utf8 = new TextEncoder();
const curve = { name: 'ECDH', namedCurve: 'P-256' };
function encode(bytes) {
  const anyBytes = /** @type {any} */ (bytes);
  if (anyBytes.toBase64) return anyBytes.toBase64();
  const NodeBuffer = /** @type {any} */ (globalThis).Buffer;
  if (typeof NodeBuffer !== 'undefined') return NodeBuffer.from(bytes).toString('base64');
  let text = '';
  for (let i = 0; i < bytes.length; i += 16384)
    text += String.fromCharCode(...bytes.subarray(i, i + 16384));
  return btoa(text);
}
function decode(text) {
  const AnyUint8Array = /** @type {any} */ (Uint8Array);
  if (AnyUint8Array.fromBase64) return AnyUint8Array.fromBase64(text);
  const NodeBuffer = /** @type {any} */ (globalThis).Buffer;
  if (typeof NodeBuffer !== 'undefined') return NodeBuffer.from(text, 'base64');
  return Uint8Array.from(atob(text), (c) => c.charCodeAt(0));
}
export async function channel() {
  const { subtle } = crypto;
  const keys = await subtle.generateKey(curve, false, ['deriveKey']);
  return {
    publicKey: encode(new Uint8Array(await subtle.exportKey('raw', keys.publicKey))),
    async connect(peer) {
      const publicKey = await subtle.importKey('raw', decode(peer), curve, false, []);
      const key = await subtle.deriveKey(
        { name: 'ECDH', public: publicKey },
        keys.privateKey,
        { name: 'AES-GCM', length: 256 },
        false,
        ['encrypt', 'decrypt'],
      );
      const params = (iv, tag) => ({ name: 'AES-GCM', iv, additionalData: utf8.encode(tag) });
      return {
        async seal(tag, value) {
          const iv = crypto.getRandomValues(new Uint8Array(12));
          const data = await subtle.encrypt(params(iv, tag), key, utf8.encode(JSON.stringify(value)));
          return encode(iv) + encode(new Uint8Array(data));
        },
        async open(tag, box) {
          const iv = decode(box.slice(0, 16));
          const data = await subtle.decrypt(params(iv, tag), key, decode(box.slice(16)));
          return JSON.parse(new TextDecoder().decode(data));
        },
      };
    },
  };
}
