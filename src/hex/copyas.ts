/**
 * Copy-as encoders for the Hex Analyser selection. Pure logic (no DOM) so each
 * format and the large-selection Blob writer can be unit tested in Node.
 */
import type { ByteSource } from './source';

export type CopyFormat = 'hex' | 'plain' | 'c' | 'python' | 'base64' | 'text';
export const CLIPBOARD_LIMIT = 1024 * 1024;
export const COPY_FORMATS: ReadonlyArray<{ id: CopyFormat; label: string }> = [
  { id: 'hex', label: 'Hex (DE AD BE EF)' },
  { id: 'plain', label: 'Plain (deadbeef)' },
  { id: 'c', label: 'C array' },
  { id: 'python', label: 'Python bytes' },
  { id: 'base64', label: 'Base64' },
  { id: 'text', label: 'Text' },
];

const B64 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';

export function base64Encode(bytes: Uint8Array): string {
  let out = '';
  for (let i = 0; i < bytes.length; i += 3) {
    const a = bytes[i]!;
    const b = i + 1 < bytes.length ? bytes[i + 1]! : 0;
    const c = i + 2 < bytes.length ? bytes[i + 2]! : 0;
    out += B64[a >>> 2]! + B64[((a & 3) << 4) | (b >>> 4)]!;
    out += i + 1 < bytes.length ? B64[((b & 15) << 2) | (c >>> 6)]! : '=';
    out += i + 2 < bytes.length ? B64[c & 63]! : '=';
  }
  return out;
}

function hexPart(bytes: Uint8Array, upper: boolean, spaced: boolean): string {
  const out: string[] = [];
  for (let i = 0; i < bytes.length; i++) {
    const h = bytes[i]!.toString(16).padStart(2, '0');
    out.push(upper ? h.toUpperCase() : h);
  }
  return out.join(spaced ? ' ' : '');
}

function cPart(bytes: Uint8Array): string {
  const vals = Array.from(bytes, (b) => `0x${b.toString(16).toUpperCase().padStart(2, '0')}`);
  let out = '';
  for (let i = 0; i < vals.length; i += 12) {
    out += '  ' + vals.slice(i, i + 12).join(', ') + ',\n';
  }
  return out;
}

function pythonPart(bytes: Uint8Array): string {
  let out = '';
  for (let i = 0; i < bytes.length; i++) out += `\\x${bytes[i]!.toString(16).padStart(2, '0')}`;
  return out;
}

/** Encode a byte range into the chosen clipboard text format. */
export function copyAsText(bytes: Uint8Array, format: CopyFormat): string {
  switch (format) {
    case 'hex':
      return hexPart(bytes, true, true);
    case 'plain':
      return hexPart(bytes, false, false);
    case 'c': {
      const body = cPart(bytes);
      return `const uint8_t data[${bytes.length}] = {\n${body}};\n`;
    }
    case 'python':
      return `b"${pythonPart(bytes)}"`;
    case 'base64':
      return base64Encode(bytes);
    case 'text':
      return new TextDecoder('utf-8').decode(bytes);
  }
}

export function copyExtension(format: CopyFormat): string {
  switch (format) {
    case 'c':
      return 'c';
    case 'python':
      return 'py';
    case 'base64':
      return 'b64';
    default:
      return 'txt';
  }
}

const BLOB_CHUNK = 48 * 1024; // multiple of 12 (C line grouping) and 3 (base64)

/**
 * Build an export Blob for a selection without loading it all into one string.
 * The bytes are read in 48 KB chunks (64 KB page cache friendly) and encoded
 * incrementally. Chunk boundaries keep C lines and Base64 triplets aligned.
 */
export async function copyAsBlob(
  source: ByteSource,
  start: number,
  end: number,
  format: CopyFormat,
  chunkSize = BLOB_CHUNK,
): Promise<Blob> {
  const size = Math.max(0, Math.min(source.length, end) - Math.max(0, start));
  const parts: string[] = [];
  if (format === 'c') parts.push(`const uint8_t data[${size}] = {\n`);
  else if (format === 'python') parts.push('b"');
  const decoder = format === 'text' ? new TextDecoder('utf-8') : undefined;
  const step = format === 'base64' ? Math.max(3, Math.floor(chunkSize / 3) * 3) : format === 'c' ? Math.max(12, Math.floor(chunkSize / 12) * 12) : chunkSize;
  let at = Math.max(0, start);
  let first = true;
  const stop = Math.min(source.length, end);
  while (at < stop) {
    const to = Math.min(stop, at + step);
    const chunk = await source.read(at, to);
    if (!chunk.length) break;
    at = to;
    if (format === 'hex' || format === 'plain') {
      parts.push((first ? '' : format === 'hex' ? ' ' : '') + hexPart(chunk, format === 'hex', format === 'hex'));
    } else if (format === 'c') {
      parts.push(cPart(chunk));
    } else if (format === 'python') {
      parts.push(pythonPart(chunk));
    } else if (format === 'base64') {
      parts.push(base64Encode(chunk));
    } else if (decoder) {
      parts.push(decoder.decode(chunk, { stream: at < stop }));
    }
    first = false;
  }
  if (format === 'c') parts.push('};\n');
  else if (format === 'python') parts.push('"');
  else if (format === 'text' && decoder) parts.push(decoder.decode());
  return new Blob(parts, { type: 'text/plain' });
}
