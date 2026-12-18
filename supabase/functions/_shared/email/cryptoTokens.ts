// Cryptographic helpers for single-use invitation tokens, HMAC/AES-GCM payload sealing, and log redaction

function toBase64Url(bytes: Uint8Array): string {
  let binary = '';
  for (let i = 0; i < bytes.length; i++) {
    binary += String.fromCharCode(bytes[i]);
  }
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

function fromBase64(b64: string): Uint8Array {
  const normalized = b64.replace(/-/g, '+').replace(/_/g, '/');
  const padded = normalized + '='.repeat((4 - (normalized.length % 4)) % 4);
  const bin = atob(padded);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) {
    out[i] = bin.charCodeAt(i);
  }
  return out;
}

export function generateSingleUseToken(byteLength = 32): string {
  const bytes = new Uint8Array(byteLength);
  globalThis.crypto.getRandomValues(bytes);
  return toBase64Url(bytes);
}

export async function sha256Hex(value: string): Promise<string> {
  const encoded = new TextEncoder().encode(value);
  const digest = await globalThis.crypto.subtle.digest('SHA-256', encoded);
  return Array.from(new Uint8Array(digest))
    .map((b) => b.toString(16).padStart(2, '0'))
    .join('');
}

export function timingSafeEqual(a: string, b: string): boolean {
  if (!a || !b || a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) {
    diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  }
  return diff === 0;
}

async function importAesKey(keyBase64: string): Promise<CryptoKey> {
  const raw = fromBase64(keyBase64);
  const hashBuf = raw.length === 32 ? raw : new Uint8Array(await globalThis.crypto.subtle.digest('SHA-256', raw as BufferSource));
  return globalThis.crypto.subtle.importKey('raw', hashBuf as BufferSource, { name: 'AES-GCM' }, false, ['encrypt', 'decrypt']);
}

export async function sealTokenPayload(rawToken: string, encryptionKeyB64?: string): Promise<string> {
  if (!encryptionKeyB64 || encryptionKeyB64.trim().length < 16) {
    throw new Error('MISSING_TOKEN_ENCRYPTION_KEY: Queued token payloads require configured AES-GCM encryption');
  }
  const key = await importAesKey(encryptionKeyB64.trim());
  const iv = new Uint8Array(12);
  globalThis.crypto.getRandomValues(iv);
  const ciphertext = new Uint8Array(
    await globalThis.crypto.subtle.encrypt(
      { name: 'AES-GCM', iv },
      key,
      new TextEncoder().encode(rawToken)
    )
  );
  return `aesgcm:${toBase64Url(iv)}.${toBase64Url(ciphertext)}`;
}

export async function unsealTokenPayload(sealed: string, encryptionKeyB64?: string): Promise<string> {
  if (!sealed) {
    throw new Error('EMPTY_TOKEN_PAYLOAD');
  }
  if (sealed.startsWith('plain_shortlived:')) {
    throw new Error('PLAINTEXT_TOKEN_STORAGE_FORBIDDEN');
  }
  if (!sealed.startsWith('aesgcm:')) {
    throw new Error('UNENCRYPTED_TOKEN_PAYLOAD_REJECTED');
  }
  if (!encryptionKeyB64 || encryptionKeyB64.trim().length < 16) {
    throw new Error('MISSING_TOKEN_ENCRYPTION_KEY');
  }
  const payload = sealed.slice('aesgcm:'.length);
  const [ivPart, ctPart] = payload.split('.');
  if (!ivPart || !ctPart) {
    throw new Error('MALFORMED_SEALED_TOKEN');
  }
  const key = await importAesKey(encryptionKeyB64.trim());
  const iv = fromBase64(ivPart);
  const ct = fromBase64(ctPart);
  const plainBuf = await globalThis.crypto.subtle.decrypt({ name: 'AES-GCM', iv: iv as BufferSource }, key, ct as BufferSource);
  return new TextDecoder().decode(plainBuf);
}

export function maskEmail(email: string): string {
  const parts = String(email || '').trim().split('@');
  if (parts.length !== 2 || !parts[0]) return '***';
  const local = parts[0];
  const visible = local.length <= 2 ? local[0] : local.slice(0, 2);
  return `${visible}***@${parts[1]}`;
}
