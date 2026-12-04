/**
 * Symmetric encryption for locked Velvet post bodies.
 *
 * Each locked post is encrypted with its own random 256-bit key (AES-256-GCM).
 * The key is shared with paying fans as a NIP-44 encrypted grant, and kept by
 * the creator as a NIP-44 self-encrypted record. This lets many fans read one
 * post without the creator re-encrypting it per fan.
 */

const encoder = new TextEncoder();
const decoder = new TextDecoder();

/** Version prefix on locked content, so future formats can be told apart. */
const CONTENT_PREFIX = 'v1:';

/** Generate a fresh random 32-byte content key. */
export function generateContentKey(): Uint8Array<ArrayBuffer> {
  return crypto.getRandomValues(new Uint8Array(32));
}

/** Base64-encode a key for transport inside NIP-44 ciphertext. */
export function keyToBase64(key: Uint8Array): string {
  let binary = '';
  for (const byte of key) binary += String.fromCharCode(byte);
  return btoa(binary);
}

/** Decode a base64 key. Returns undefined unless it is exactly 32 bytes. */
export function keyFromBase64(value: string): Uint8Array<ArrayBuffer> | undefined {
  try {
    const binary = atob(value);
    if (binary.length !== 32) return undefined;
    const out = new Uint8Array(32);
    for (let i = 0; i < binary.length; i++) out[i] = binary.charCodeAt(i);
    return out;
  } catch {
    return undefined;
  }
}

/** Whether a locked post's content uses the symmetric format. */
export function isEncryptedContent(content: string): boolean {
  return content.startsWith(CONTENT_PREFIX);
}

/** Encrypt plaintext with a content key. Output is `v1:` + base64(iv || ciphertext). */
export async function encryptContent(key: Uint8Array<ArrayBuffer>, plaintext: string): Promise<string> {
  const cryptoKey = await crypto.subtle.importKey('raw', key, 'AES-GCM', false, ['encrypt']);
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const cipher = new Uint8Array(await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, cryptoKey, encoder.encode(plaintext)));
  const combined = new Uint8Array(iv.length + cipher.length);
  combined.set(iv);
  combined.set(cipher, iv.length);
  return CONTENT_PREFIX + keyToBase64(combined);
}

/** Decrypt locked content with a base64 key. Returns undefined on any failure. */
export async function decryptContent(keyBase64: string, content: string): Promise<string | undefined> {
  if (!isEncryptedContent(content)) return undefined;
  const key = keyFromBase64(keyBase64);
  if (!key) return undefined;
  try {
    const binary = atob(content.slice(CONTENT_PREFIX.length));
    const bytes = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
    const iv = bytes.slice(0, 12);
    const cipher = bytes.slice(12);
    const cryptoKey = await crypto.subtle.importKey('raw', key, 'AES-GCM', false, ['decrypt']);
    const plain = await crypto.subtle.decrypt({ name: 'AES-GCM', iv }, cryptoKey, cipher);
    return decoder.decode(plain);
  } catch {
    return undefined;
  }
}
