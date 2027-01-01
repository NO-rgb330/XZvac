/** Editable user signature file (`hex-signatures.json`): strict JSON, magic + size bounds. */
import type { Confidence, FieldRange, Signature } from './types';
import { makeFinding } from './types';

export const CUSTOM_SIGNATURE_FORMAT = 'xzvac-hex-signatures';
export const CUSTOM_SIGNATURES_FILE = 'hex-signatures.json';
export const MAX_CUSTOM_SIGNATURES = 100;

export interface CustomSignatureSpec {
  name: string;
  /** Hex magic bytes, for example "DE AD BE EF" or "deadbeef". */
  magic: string;
  /** Offset of the magic from the start of the structure; default 0. */
  magicOffset?: number;
  /** Bytes of header to shade; default magicOffset + magic length. */
  headerBytes?: number;
  /** Default low. */
  confidence?: Confidence;
  /** Optional minimum bytes from the structure start to the end of the file. */
  minFileSize?: number;
  /** Optional maximum bytes from the structure start to the end of the file. */
  maxFileSize?: number;
}

export interface CustomSignatureFile {
  format: typeof CUSTOM_SIGNATURE_FORMAT;
  version: 1;
  signatures: CustomSignatureSpec[];
}

export type CustomParseResult =
  | { ok: true; specs: CustomSignatureSpec[]; signatures: Signature[] }
  | { ok: false; error: string };

export const CUSTOM_SIGNATURE_TEMPLATE = `${JSON.stringify(
  {
    format: CUSTOM_SIGNATURE_FORMAT,
    version: 1,
    signatures: [
      {
        name: 'My format',
        magic: 'DE AD BE EF',
        magicOffset: 0,
        confidence: 'medium',
        minFileSize: 8,
      },
    ],
  },
  null,
  2,
)}\n`;

function parseHexBytes(text: string, label: string): Uint8Array | string {
  const clean = text.replace(/[\s,:_-]+/g, '');
  if (!clean) return `${label} must not be empty.`;
  if (clean.length % 2 !== 0) return `${label} must have an even number of hex digits.`;
  if (!/^[0-9a-fA-F]+$/.test(clean)) return `${label} must contain only hex digits.`;
  const out = new Uint8Array(clean.length / 2);
  for (let i = 0; i < out.length; i++) out[i] = parseInt(clean.slice(i * 2, i * 2 + 2), 16);
  return out;
}

function fail(error: string): CustomParseResult {
  return { ok: false, error };
}

/** Validate and compile custom signatures; all keys are checked strictly. */
export function parseCustomSignatureText(text: string): CustomParseResult {
  if (text.length > 256 * 1024) return fail('Signature file is too large (limit 256 KB).');
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch (e) {
    return fail(`Signature file is not valid JSON (${(e as Error)?.message ?? 'parse error'}).`);
  }
  if (!value || typeof value !== 'object' || Array.isArray(value)) return fail('Signature file must be a JSON object.');
  const root = value as Record<string, unknown>;
  const rootKeys = Object.keys(root);
  if (rootKeys.some((k) => k !== 'format' && k !== 'version' && k !== 'signatures')) {
    return fail('Signature file has an unknown top-level key.');
  }
  if (root.format !== CUSTOM_SIGNATURE_FORMAT) return fail(`format must be "${CUSTOM_SIGNATURE_FORMAT}".`);
  if (root.version !== 1) return fail('version must be 1.');
  if (!Array.isArray(root.signatures)) return fail('signatures must be an array.');
  if (root.signatures.length > MAX_CUSTOM_SIGNATURES) return fail(`Too many signatures (limit ${MAX_CUSTOM_SIGNATURES}).`);
  const specs: CustomSignatureSpec[] = [];
  const signatures: Signature[] = [];
  const names = new Set<string>();
  for (let index = 0; index < root.signatures.length; index++) {
    const raw = root.signatures[index];
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return fail(`signature #${index + 1} must be an object.`);
    const o = raw as Record<string, unknown>;
    const allowed = new Set(['name', 'magic', 'magicOffset', 'headerBytes', 'confidence', 'minFileSize', 'maxFileSize']);
    for (const k of Object.keys(o)) if (!allowed.has(k)) return fail(`signature #${index + 1}: unknown key "${k}".`);
    if (typeof o.name !== 'string' || !o.name.trim() || o.name.length > 60 || /[\u0000-\u001f\u007f]/.test(o.name)) {
      return fail(`signature #${index + 1}: name must be 1-60 printable characters.`);
    }
    const name = o.name.trim();
    if (names.has(name)) return fail(`Duplicate signature name "${name}".`);
    names.add(name);
    if (typeof o.magic !== 'string') return fail(`signature "${name}": magic must be a hex string.`);
    const magic = parseHexBytes(o.magic, `signature "${name}": magic`);
    if (typeof magic === 'string') return fail(magic);
    if (magic.length < 1 || magic.length > 64) return fail(`signature "${name}": magic must be 1-64 bytes.`);
    let magicOffset = 0;
    if (o.magicOffset !== undefined) {
      if (typeof o.magicOffset !== 'number' || !Number.isSafeInteger(o.magicOffset) || o.magicOffset < 0 || o.magicOffset > 65535) {
        return fail(`signature "${name}": magicOffset must be a whole number 0-65535.`);
      }
      magicOffset = o.magicOffset;
    }
    const defaultHeader = Math.min(4096, magicOffset + magic.length);
    let headerBytes = Math.max(defaultHeader, 1);
    if (o.headerBytes !== undefined) {
      if (typeof o.headerBytes !== 'number' || !Number.isSafeInteger(o.headerBytes) || o.headerBytes < 1 || o.headerBytes > 4096) {
        return fail(`signature "${name}": headerBytes must be a whole number 1-4096.`);
      }
      headerBytes = Math.max(o.headerBytes, magicOffset + magic.length);
      if (headerBytes > 4096) return fail(`signature "${name}": headerBytes plus magicOffset exceed 4096.`);
    }
    let confidence: Confidence = 'low';
    if (o.confidence !== undefined) {
      if (o.confidence !== 'low' && o.confidence !== 'medium' && o.confidence !== 'high') {
        return fail(`signature "${name}": confidence must be low, medium or high.`);
      }
      confidence = o.confidence;
    }
    let minFileSize: number | undefined;
    let maxFileSize: number | undefined;
    for (const [key, set] of [
      ['minFileSize', (v: number) => (minFileSize = v)],
      ['maxFileSize', (v: number) => (maxFileSize = v)],
    ] as const) {
      const val = o[key];
      if (val === undefined) continue;
      if (typeof val !== 'number' || !Number.isSafeInteger(val) || val < 0) {
        return fail(`signature "${name}": ${key} must be a non-negative whole number.`);
      }
      set(val);
    }
    if (minFileSize !== undefined && maxFileSize !== undefined && minFileSize > maxFileSize) {
      return fail(`signature "${name}": minFileSize cannot be larger than maxFileSize.`);
    }
    const spec: CustomSignatureSpec = { name, magic: Array.from(magic, (b) => b.toString(16).padStart(2, '0').toUpperCase()).join(' '), magicOffset, headerBytes, confidence };
    if (minFileSize !== undefined) spec.minFileSize = minFileSize;
    if (maxFileSize !== undefined) spec.maxFileSize = maxFileSize;
    specs.push(spec);
    const fields: FieldRange[] = [{ name: 'magic', offset: magicOffset, size: magic.length }];
    const sig: Signature = {
      id: `custom-${index}`,
      magic,
      magicOffset,
      headerBytes,
      fields: () => fields,
      validate(header, offset, fileLength) {
        for (let i = 0; i < magic.length; i++) if (header[magicOffset + i] !== magic[i]) return null;
        const remain = fileLength - offset;
        if (minFileSize !== undefined && remain < minFileSize) return null;
        if (maxFileSize !== undefined && remain > maxFileSize) return null;
        return makeFinding(offset, name, confidence, ['custom signature: magic bytes matched'], {
          source: 'custom',
          magicOffset,
          magicBytes: magic.length,
        });
      },
    };
    signatures.push(sig);
  }
  return { ok: true, specs, signatures };
}

/** Build only the scanner signatures from already validated specs (used by the worker). */
export function buildCustomSignatures(specs: readonly CustomSignatureSpec[]): Signature[] {
  const file: CustomSignatureFile = { format: CUSTOM_SIGNATURE_FORMAT, version: 1, signatures: [...specs] };
  const parsed = parseCustomSignatureText(JSON.stringify(file));
  return parsed.ok ? parsed.signatures : [];
}
