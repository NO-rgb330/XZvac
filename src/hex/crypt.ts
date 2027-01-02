/** Password-based encryption for case files (WebCrypto PBKDF2-SHA256 + AES-GCM). */
export const ENCRYPTED_CASE_FORMAT = 'xzvac-hex-case-encrypted';
export const ENCRYPTED_CASE_VERSION = 1;
export const CASE_KDF_ITERATIONS = 60000;

export interface EncryptedCaseEnvelope {
  format: typeof ENCRYPTED_CASE_FORMAT;
  version: typeof ENCRYPTED_CASE_VERSION;
  kdf: 'PBKDF2-SHA256';
  iterations: number;
  salt: string;
  iv: string;
  ciphertext: string;
}

function bytesToB64(bytes: Uint8Array): string {
  let s = '';
  const chunk = 0x8000;
  for (let i = 0; i < bytes.length; i += chunk) {
    s += String.fromCharCode(...bytes.subarray(i, Math.min(bytes.length, i + chunk)));
  }
  return btoa(s);
}

function b64ToBytes(text: string): Uint8Array {
  const s = atob(text);
  const out = new Uint8Array(s.length);
  for (let i = 0; i < s.length; i++) out[i] = s.charCodeAt(i);
  return out;
}

function subtle(): SubtleCrypto {
  if (typeof crypto === 'undefined' || !crypto.subtle) throw new Error('This browser does not expose WebCrypto.');
  return crypto.subtle;
}

async function deriveKey(password: string, salt: Uint8Array, iterations: number): Promise<CryptoKey> {
  if (!password) throw new Error('Type a password first.');
  const material = await subtle().importKey('raw', new TextEncoder().encode(password), 'PBKDF2', false, ['deriveKey']);
  return subtle().deriveKey(
    { name: 'PBKDF2', hash: 'SHA-256', salt: salt as unknown as BufferSource, iterations },
    material,
    { name: 'AES-GCM', length: 256 },
    false,
    ['encrypt', 'decrypt'],
  );
}

export async function encryptCaseText(plainText: string, password: string): Promise<string> {
  const salt = crypto.getRandomValues(new Uint8Array(16));
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const key = await deriveKey(password, salt, CASE_KDF_ITERATIONS);
  const cipher = await subtle().encrypt(
    { name: 'AES-GCM', iv: iv as unknown as BufferSource },
    key,
    new TextEncoder().encode(plainText) as unknown as BufferSource,
  );
  const envelope: EncryptedCaseEnvelope = {
    format: ENCRYPTED_CASE_FORMAT,
    version: ENCRYPTED_CASE_VERSION,
    kdf: 'PBKDF2-SHA256',
    iterations: CASE_KDF_ITERATIONS,
    salt: bytesToB64(salt),
    iv: bytesToB64(iv),
    ciphertext: bytesToB64(new Uint8Array(cipher)),
  };
  return JSON.stringify(envelope, null, 2) + '\n';
}

export function isEncryptedCaseText(text: string): boolean {
  try {
    const raw = JSON.parse(text) as { format?: unknown };
    return !!raw && raw.format === ENCRYPTED_CASE_FORMAT;
  } catch {
    return false;
  }
}

export type DecryptCaseResult = { ok: true; plainText: string } | { ok: false; error: string };

/** Pass plain JSON through unchanged; decrypt encrypted envelopes with the password. */
export async function decodeIfEncrypted(text: string, password: string): Promise<{ ok: true; text: string } | { ok: false; error: string }> {
  if (!isEncryptedCaseText(text)) return { ok: true, text };
  const res = await decryptCaseText(text, password);
  return res.ok ? { ok: true, text: res.plainText } : { ok: false, error: res.error };
}

export async function decryptCaseText(envelopeText: string, password: string): Promise<DecryptCaseResult> {
  if (!password) return { ok: false, error: 'This case is encrypted. Type its password in the password box first.' };
  let raw: unknown;
  try {
    raw = JSON.parse(envelopeText);
  } catch {
    return { ok: false, error: 'Encrypted case is not valid JSON.' };
  }
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return { ok: false, error: 'Encrypted case envelope is not an object.' };
  const env = raw as Partial<EncryptedCaseEnvelope>;
  if (env.format !== ENCRYPTED_CASE_FORMAT || env.version !== ENCRYPTED_CASE_VERSION) return { ok: false, error: 'Unsupported encrypted case format or version.' };
  if (env.kdf !== 'PBKDF2-SHA256') return { ok: false, error: 'Unsupported key derivation function.' };
  const iterations = env.iterations;
  if (typeof iterations !== 'number' || !Number.isSafeInteger(iterations) || iterations < 1000 || iterations > 2000000) return { ok: false, error: 'Encrypted case has invalid KDF iterations.' };
  try {
    if (typeof env.salt !== 'string' || typeof env.iv !== 'string' || typeof env.ciphertext !== 'string') return { ok: false, error: 'Encrypted case fields are missing.' };
    const salt = b64ToBytes(env.salt);
    const iv = b64ToBytes(env.iv);
    const body = b64ToBytes(env.ciphertext);
    if (salt.length < 8 || salt.length > 64 || iv.length < 8 || iv.length > 32 || body.length > 32 * 1024 * 1024) return { ok: false, error: 'Encrypted case envelope is malformed.' };
    const key = await deriveKey(password, salt, iterations);
    const plain = await subtle().decrypt({ name: 'AES-GCM', iv: iv as unknown as BufferSource }, key, body as unknown as BufferSource);
    return { ok: true, plainText: new TextDecoder('utf-8', { fatal: false }).decode(plain) };
  } catch {
    return { ok: false, error: 'Wrong password or corrupted encrypted case.' };
  }
}
