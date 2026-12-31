/** Chained, non-destructive selection transforms and the single-byte XOR guesser. */
export type TransformOp =
  | 'xor'
  | 'add'
  | 'sub'
  | 'not'
  | 'rol'
  | 'ror'
  | 'nibble'
  | 'swap16'
  | 'swap32'
  | 'rot13'
  | 'rot47'
  | 'b64decode';

export interface TransformStep {
  op: TransformOp;
  arg: string;
}

export const TRANSFORM_OPS: ReadonlyArray<{ op: TransformOp; label: string; needsArg: boolean }> = [
  { op: 'xor', label: 'XOR (byte or repeating key)', needsArg: true },
  { op: 'add', label: 'Add byte value', needsArg: true },
  { op: 'sub', label: 'Subtract byte value', needsArg: true },
  { op: 'not', label: 'NOT (~byte)', needsArg: false },
  { op: 'rol', label: 'Rotate left bits', needsArg: true },
  { op: 'ror', label: 'Rotate right bits', needsArg: true },
  { op: 'nibble', label: 'Swap nibbles', needsArg: false },
  { op: 'swap16', label: 'Swap 16-bit bytes', needsArg: false },
  { op: 'swap32', label: 'Swap 32-bit bytes', needsArg: false },
  { op: 'rot13', label: 'ROT13 letters', needsArg: false },
  { op: 'rot47', label: 'ROT47 printable ASCII', needsArg: false },
  { op: 'b64decode', label: 'Base64 decode', needsArg: false },
];

const OP_INFO = new Map(TRANSFORM_OPS.map((o) => [o.op, o]));
const TEXT = new TextEncoder();
const B64_ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';
const B64_MAP = new Map<string, number>([...B64_ALPHABET].map((c, i) => [c, i]));

/** Parse a 0..255 byte value (decimal or 0x hex). */
export function parseByteArg(text: string): number | undefined {
  const clean = text.trim();
  let n: number;
  if (/^0x[0-9a-f]{1,2}$/i.test(clean)) n = parseInt(clean.slice(2), 16);
  else if (/^\d{1,3}$/.test(clean)) n = Number(clean);
  else return undefined;
  return Number.isInteger(n) && n >= 0 && n <= 255 ? n : undefined;
}

/** XOR key: one byte (0xNN/decimal) or any other text as a repeating UTF-8 key. */
export function parseXorKey(arg: string): Uint8Array | undefined {
  const clean = arg.trim();
  if (!clean) return undefined;
  const byte = parseByteArg(clean);
  if (byte !== undefined) return Uint8Array.of(byte);
  if (/^\d+$/.test(clean)) return undefined; // numeric but out of range
  const bytes = TEXT.encode(clean);
  return bytes.length && bytes.length <= 4096 ? bytes : undefined;
}

function parseShift(arg: string): number | undefined {
  const clean = arg.trim();
  if (!/^\d+$/.test(clean)) return undefined;
  const n = Number(clean);
  return Number.isInteger(n) && n >= 1 && n <= 7 ? n : undefined;
}

/** Returns an error message, or undefined when the step argument is valid. */
export function validateTransformStep(op: TransformOp, arg: string): string | undefined {
  const info = OP_INFO.get(op);
  if (!info) return 'Unknown transform.';
  if (info.needsArg) {
    if (!arg.trim()) return 'This transform needs a value.';
    if (op === 'xor') return parseXorKey(arg) ? undefined : "Use a byte 0-255 (0x42 or 66) or a text key.";
    if (op === 'rol' || op === 'ror') return parseShift(arg) ? undefined : 'Bit count must be 1-7.';
    return parseByteArg(arg) !== undefined ? undefined : 'Value must be 0-255 (decimal or 0x hex).';
  }
  return undefined;
}

function rotl(b: number, n: number): number {
  return ((b << n) | (b >>> (8 - n))) & 0xff;
}

function base64Decode(input: Uint8Array): Uint8Array {
  const out: number[] = [];
  let acc = 0;
  let bits = 0;
  for (const b of input) {
    if (b === 0x20 || b === 0x09 || b === 0x0a || b === 0x0d) continue;
    if (b === 0x3d) break; // '='
    const v = B64_MAP.get(String.fromCharCode(b));
    if (v === undefined) continue;
    acc = (acc << 6) | v;
    bits += 6;
    if (bits >= 8) {
      bits -= 8;
      out.push((acc >>> bits) & 0xff);
    }
  }
  return Uint8Array.from(out);
}

function applyOne(bytes: Uint8Array, step: TransformStep): Uint8Array {
  const { op } = step;
  const out = bytes.slice();
  switch (op) {
    case 'xor': {
      const key = parseXorKey(step.arg);
      if (!key) return bytes.slice();
      for (let i = 0; i < out.length; i++) out[i] = out[i]! ^ key[i % key.length]!;
      return out;
    }
    case 'add':
    case 'sub': {
      const n = parseByteArg(step.arg);
      if (n === undefined) return bytes.slice();
      const delta = op === 'add' ? n : -n;
      for (let i = 0; i < out.length; i++) out[i] = (out[i]! + delta) & 0xff;
      return out;
    }
    case 'not':
      for (let i = 0; i < out.length; i++) out[i] = out[i]! ^ 0xff;
      return out;
    case 'rol':
    case 'ror': {
      const n = parseShift(step.arg);
      if (n === undefined) return bytes.slice();
      const m = op === 'rol' ? n : 8 - n;
      for (let i = 0; i < out.length; i++) out[i] = rotl(out[i]!, m);
      return out;
    }
    case 'nibble':
      for (let i = 0; i < out.length; i++) {
        const b = out[i]!;
        out[i] = ((b & 0x0f) << 4) | (b >>> 4);
      }
      return out;
    case 'swap16':
      for (let i = 0; i + 1 < out.length; i += 2) {
        const t = out[i]!;
        out[i] = out[i + 1]!;
        out[i + 1] = t;
      }
      return out;
    case 'swap32':
      for (let i = 0; i + 3 < out.length; i += 4) {
        const a = out[i]!, b = out[i + 1]!, c = out[i + 2]!, d = out[i + 3]!;
        out[i] = d;
        out[i + 1] = c;
        out[i + 2] = b;
        out[i + 3] = a;
      }
      return out;
    case 'rot13':
      for (let i = 0; i < out.length; i++) {
        const b = out[i]!;
        if (b >= 65 && b <= 90) out[i] = 65 + ((b - 65 + 13) % 26);
        else if (b >= 97 && b <= 122) out[i] = 97 + ((b - 97 + 13) % 26);
      }
      return out;
    case 'rot47':
      for (let i = 0; i < out.length; i++) {
        const b = out[i]!;
        if (b >= 33 && b <= 126) out[i] = 33 + ((b - 33 + 47) % 94);
      }
      return out;
    case 'b64decode':
      return base64Decode(bytes);
  }
}

/** Apply steps in order to the input without changing the input array. */
export function applyTransforms(input: Uint8Array, steps: readonly TransformStep[]): Uint8Array {
  let current = input;
  for (const step of steps) current = applyOne(current, step);
  return current;
}

export interface XorCandidate {
  key: number;
  score: number;
  preview: string;
}

function readableScore(bytes: Uint8Array, key: number, limit: number): number {
  let score = 0;
  const n = Math.min(bytes.length, limit);
  for (let i = 0; i < n; i++) {
    const b = bytes[i]! ^ key;
    if (b === 9 || b === 10 || b === 13) score += 1;
    else if (b >= 32 && b <= 126) {
      score += 2;
      if ((b >= 48 && b <= 57) || (b >= 65 && b <= 90) || (b >= 97 && b <= 122) || b === 32 || b === 46 || b === 44) score += 2;
      else score += 1;
    } else score -= 4;
  }
  return score;
}

function xorPreview(bytes: Uint8Array, key: number): string {
  let out = '';
  const n = Math.min(bytes.length, 64);
  for (let i = 0; i < n; i++) {
    const b = bytes[i]! ^ key;
    out += b >= 32 && b <= 126 ? String.fromCharCode(b) : '.';
  }
  return out;
}

/**
 * Try all 256 single-byte XOR keys and rank them by readable output. This is a
 * heuristic guess, never a claim about the true key or encryption.
 */
export function rankSingleByteXor(input: Uint8Array, top = 5): XorCandidate[] {
  const sample = input.subarray(0, 4096);
  const all: XorCandidate[] = [];
  for (let key = 0; key < 256; key++) {
    all.push({ key, score: readableScore(sample, key, sample.length), preview: xorPreview(sample, key) });
  }
  all.sort((a, b) => b.score - a.score || a.key - b.key);
  return all.slice(0, Math.max(0, top));
}
