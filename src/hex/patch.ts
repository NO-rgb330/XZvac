/**
 * Hex patch export/import. A patch is a JSON list of hunks in original-file
 * coordinates: offset, old hex bytes and new hex bytes. Applying verifies every
 * old byte before touching the editor, so a mismatched patch changes nothing.
 */
import type { ByteSource } from './source';
import { pieceLength, type Piece, type PieceTable } from './piece-table';

export const PATCH_FORMAT = 'xzvac-hex-patch';
export const PATCH_VERSION = 1;

export interface PatchHunk {
  offset: number;
  /** Hex bytes expected at offset (empty for a pure insertion). */
  old: string;
  /** Replacement hex bytes (empty for a pure deletion). */
  new: string;
}

export interface HexPatch {
  format: typeof PATCH_FORMAT;
  version: number;
  fileSize: number;
  resultSize: number;
  hunks: PatchHunk[];
}

export type PatchParse = { ok: true; patch: HexPatch } | { ok: false; error: string };

export type PatchVerify =
  | { ok: true; hunks: Array<{ offset: number; oldBytes: Uint8Array; newBytes: Uint8Array }> }
  | { ok: false; error: string; offset?: number };

export function bytesToHex(bytes: Uint8Array): string {
  let s = '';
  for (let i = 0; i < bytes.length; i++) s += bytes[i]!.toString(16).toUpperCase().padStart(2, '0');
  return s;
}

export function hexToBytes(text: string): Uint8Array | undefined {
  if (typeof text !== 'string' || text.length % 2 !== 0) return undefined;
  if (text.length > 0 && !/^[0-9a-fA-F]+$/.test(text)) return undefined;
  const out = new Uint8Array(text.length / 2);
  for (let i = 0; i < out.length; i++) out[i] = parseInt(text.slice(i * 2, i * 2 + 2), 16);
  return out;
}

function concat(parts: readonly Uint8Array[], total: number): Uint8Array {
  if (parts.length === 1) return parts[0]!.slice();
  const out = new Uint8Array(total);
  let at = 0;
  for (const p of parts) {
    out.set(p, at);
    at += p.length;
  }
  return out;
}

function sameBytes(a: Uint8Array, b: Uint8Array): boolean {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return false;
  return true;
}

/**
 * Build the patch from the original ByteSource to the current piece list.
 * Adjacent edits collapse into one hunk and hunks that put the same bytes back
 * are dropped. Offsets are in original-file coordinates.
 */
export async function buildPatchFromPieces(
  original: ByteSource,
  pieces: readonly Piece[],
  originalLength: number,
  resultLength: number,
): Promise<HexPatch> {
  interface Pending {
    offset: number;
    oldLength: number;
    parts: Uint8Array[];
    newLength: number;
  }
  const raw: Pending[] = [];
  let expected = 0;
  let pending: Pending | undefined;
  const startPending = (offset: number): Pending => {
    pending = { offset, oldLength: 0, parts: [], newLength: 0 };
    return pending;
  };
  for (const p of pieces) {
    if (p.from === 'added') {
      if (p.bytes.length === 0) continue;
      if (!pending) startPending(expected);
      pending!.parts.push(p.bytes);
      pending!.newLength += p.bytes.length;
      continue;
    }
    if (p.length <= 0) continue;
    if (p.start < expected) throw new Error('The piece table overlaps itself.');
    if (pending) {
      // An added run followed by the next original piece: the hunk also covers
      // any original bytes skipped between them.
      if (p.start > expected) pending.oldLength += p.start - expected;
      raw.push(pending);
      pending = undefined;
    } else if (p.start > expected) {
      // Pure deletion of an original range.
      startPending(expected).oldLength = p.start - expected;
      raw.push(pending!);
      pending = undefined;
    }
    expected = p.start + p.length;
  }
  if (expected < originalLength || pending) {
    if (!pending) startPending(expected);
    if (expected < originalLength) pending!.oldLength += originalLength - expected;
    expected = originalLength;
    raw.push(pending!);
  }

  const hunks: PatchHunk[] = [];
  for (const h of raw) {
    const oldBytes = h.oldLength > 0 ? await original.read(h.offset, h.offset + h.oldLength) : new Uint8Array(0);
    const actualOld = oldBytes.length === h.oldLength ? oldBytes : oldBytes.slice(0, h.oldLength);
    const newBytes = concat(h.parts, h.newLength);
    if (sameBytes(actualOld, newBytes)) continue;
    hunks.push({ offset: h.offset, old: bytesToHex(actualOld), new: bytesToHex(newBytes) });
  }
  return {
    format: PATCH_FORMAT,
    version: PATCH_VERSION,
    fileSize: originalLength,
    resultSize: resultLength,
    hunks,
  };
}

/** Patch from the live table's edits, always reading original bytes from its source. */
export function patchFromTable(table: PieceTable): Promise<HexPatch> {
  return buildPatchFromPieces(table.original, table.pieceSnapshot(), table.originalLength, table.length);
}

export function formatPatch(patch: HexPatch): string {
  return JSON.stringify(patch, null, 2) + '\n';
}

export function parsePatch(input: unknown): PatchParse {
  let value = input;
  if (typeof input === 'string') {
    if (input.length > 50 * 1024 * 1024) return { ok: false, error: 'The patch file is too large.' };
    try {
      value = JSON.parse(input);
    } catch {
      return { ok: false, error: 'The patch file is not valid JSON.' };
    }
  }
  if (!value || typeof value !== 'object' || Array.isArray(value)) return { ok: false, error: 'A patch must be a JSON object.' };
  const obj = value as Record<string, unknown>;
  if (obj.format !== PATCH_FORMAT) return { ok: false, error: `Not a ${PATCH_FORMAT} file.` };
  if (obj.version !== PATCH_VERSION) return { ok: false, error: `Unsupported patch version (${String(obj.version)}).` };
  const fileSize = obj.fileSize;
  const resultSize = obj.resultSize;
  if (!Number.isSafeInteger(fileSize) || (fileSize as number) < 0) return { ok: false, error: 'Patch fileSize must be a non-negative whole number.' };
  if (!Number.isSafeInteger(resultSize) || (resultSize as number) < 0) return { ok: false, error: 'Patch resultSize must be a non-negative whole number.' };
  if (!Array.isArray(obj.hunks)) return { ok: false, error: 'Patch hunks must be a list.' };
  if (obj.hunks.length > 1_000_000) return { ok: false, error: 'The patch has too many hunks.' };
  const hunks: PatchHunk[] = [];
  let prevOffset = -1;
  let expectedResult = fileSize as number;
  for (let i = 0; i < obj.hunks.length; i++) {
    const raw = obj.hunks[i];
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return { ok: false, error: `Hunk ${i + 1} is not an object.` };
    const h = raw as Record<string, unknown>;
    const offset = h.offset;
    if (!Number.isSafeInteger(offset) || (offset as number) < 0) return { ok: false, error: `Hunk ${i + 1} offset must be a non-negative whole number.` };
    if ((offset as number) <= prevOffset) return { ok: false, error: `Hunk ${i + 1} offset is not strictly increasing.` };
    const oldBytes = hexToBytes(h.old as string);
    if (!oldBytes) return { ok: false, error: `Hunk ${i + 1} old bytes are not valid hex.` };
    const newBytes = hexToBytes(h.new as string);
    if (!newBytes) return { ok: false, error: `Hunk ${i + 1} new bytes are not valid hex.` };
    if ((offset as number) + oldBytes.length > (fileSize as number)) return { ok: false, error: `Hunk ${i + 1} runs past the original file size.` };
    if (sameBytes(oldBytes, newBytes)) continue;
    expectedResult = expectedResult - oldBytes.length + newBytes.length;
    prevOffset = offset as number;
    hunks.push({ offset: offset as number, old: bytesToHex(oldBytes), new: bytesToHex(newBytes) });
  }
  if (expectedResult !== resultSize) return { ok: false, error: 'Patch resultSize does not match its hunks.' };
  return {
    ok: true,
    patch: { format: PATCH_FORMAT, version: PATCH_VERSION, fileSize: fileSize as number, resultSize: resultSize as number, hunks },
  };
}

/** Verify every hunk's old bytes against source (in original coordinates). */
export async function verifyPatch(source: ByteSource, patch: HexPatch): Promise<PatchVerify> {
  const out: Array<{ offset: number; oldBytes: Uint8Array; newBytes: Uint8Array }> = [];
  for (const h of patch.hunks) {
    const oldBytes = hexToBytes(h.old);
    const newBytes = hexToBytes(h.new);
    if (!oldBytes || !newBytes) return { ok: false, error: 'The patch contains invalid hex.' };
    if (h.offset + oldBytes.length > source.length) {
      return { ok: false, error: `Patch mismatch at 0x${h.offset.toString(16).toUpperCase()}: the file is too short.`, offset: h.offset };
    }
    const actual = oldBytes.length ? await source.read(h.offset, h.offset + oldBytes.length) : new Uint8Array(0);
    if (!sameBytes(actual, oldBytes)) {
      return {
        ok: false,
        error: `Patch mismatch at 0x${h.offset.toString(16).toUpperCase()}: old bytes are ${bytesToHex(actual)} but the patch expects ${h.old || '(none)'}. Nothing was changed.`,
        offset: h.offset,
      };
    }
    out.push({ offset: h.offset, oldBytes, newBytes });
  }
  return { ok: true, hunks: out };
}

/** Verify and apply a patch to a live piece table as one undoable edit. */
export async function applyPatchToTable(table: PieceTable, patch: HexPatch): Promise<PatchVerify> {
  const verify = await verifyPatch(table, patch);
  if (!verify.ok) return verify;
  if (verify.hunks.length) {
    table.applyHunks(verify.hunks.map((h) => ({ offset: h.offset, oldLength: h.oldBytes.length, newBytes: h.newBytes })));
  }
  return verify;
}

/** Convenience for tests/tools: parse, verify against a source and return result bytes. */
export async function applyPatchToBytes(
  original: Uint8Array,
  patchText: string,
): Promise<{ ok: true; bytes: Uint8Array } | { ok: false; error: string }> {
  const parsed = parsePatch(patchText);
  if (!parsed.ok) return { ok: false, error: parsed.error };
  const source: ByteSource = {
    length: original.length,
    async read(start, end) {
      const a = Math.max(0, Math.min(start, original.length));
      const b = Math.max(a, Math.min(end, original.length));
      return original.slice(a, b);
    },
  };
  const verify = await verifyPatch(source, parsed.patch);
  if (!verify.ok) return { ok: false, error: verify.error };
  const parts: Uint8Array[] = [];
  let at = 0;
  let total = 0;
  for (const h of parsed.patch.hunks) {
    const oldLen = h.old.length / 2;
    const newBytes = hexToBytes(h.new)!;
    if (h.offset > at) {
      parts.push(original.slice(at, h.offset));
      total += h.offset - at;
    }
    parts.push(newBytes);
    total += newBytes.length;
    at = h.offset + oldLen;
  }
  if (at < original.length) {
    parts.push(original.slice(at));
    total += original.length - at;
  }
  return { ok: true, bytes: concat(parts, total) };
}

export { pieceLength };
