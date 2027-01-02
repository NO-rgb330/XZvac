/** Build and apply binary patches between two files from a Diff result. */
import type { ByteSource } from './source';
import type { DiffResult } from './diff';
import {
  PATCH_FORMAT,
  PATCH_VERSION,
  bytesToHex,
  parsePatch,
  verifyPatch,
  type HexPatch,
  type PatchHunk,
} from './patch';

export const MAX_PATCH_RESULT_BYTES = 128 * 1024 * 1024;

function sameBytes(a: Uint8Array, b: Uint8Array): boolean {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return false;
  return true;
}

/** Build a hex patch (A -> B) from the changes reported by a byte diff. */
export async function buildPatchFromDiff(a: ByteSource, b: ByteSource, result: DiffResult): Promise<HexPatch> {
  const raw: PatchHunk[] = [];
  for (const change of result.changes) {
    const oldBytes = change.lengthA > 0
      ? await a.read(change.startA, Math.min(a.length, change.startA + change.lengthA))
      : new Uint8Array(0);
    const newBytes = change.lengthB > 0
      ? await b.read(change.startB, Math.min(b.length, change.startB + change.lengthB))
      : new Uint8Array(0);
    if (oldBytes.length !== change.lengthA || newBytes.length !== change.lengthB) {
      throw new Error('The diff refers to bytes outside the compared files.');
    }
    if (sameBytes(oldBytes, newBytes)) continue;
    raw.push({ offset: change.startA, old: bytesToHex(oldBytes), new: bytesToHex(newBytes) });
  }
  raw.sort((x, y) => x.offset - y.offset);
  const hunks: PatchHunk[] = [];
  for (const h of raw) {
    const prev = hunks[hunks.length - 1];
    const prevOldLen = prev ? prev.old.length / 2 : 0;
    if (prev && h.offset === prev.offset && prevOldLen === 0 && h.old.length === 0) {
      // Multiple pure insertions at the same point collapse into one hunk.
      prev.new += h.new;
      continue;
    }
    if (prev && h.offset < prev.offset + prevOldLen) {
      throw new Error('The diff returned overlapping changes; cannot build a patch.');
    }
    hunks.push({ ...h });
  }
  if (hunks.length && hunks[hunks.length - 1]!.offset + hunks[hunks.length - 1]!.old.length / 2 > result.aSize) {
    throw new Error('The diff returned a change past the end of file A.');
  }
  const patch: HexPatch = {
    format: PATCH_FORMAT,
    version: PATCH_VERSION,
    fileSize: result.aSize,
    resultSize: result.bSize,
    hunks,
  };
  const checked = parsePatch(JSON.stringify(patch));
  if (!checked.ok) throw new Error(checked.error);
  return checked.patch;
}

export type ApplyPatchOutcome =
  | { ok: true; bytes: Uint8Array; hunks: number }
  | { ok: false; error: string; offset?: number };

/** Verify every old-byte hunk against source and build the patched bytes in memory (bounded). */
export async function applyPatchToBytes(
  source: ByteSource,
  patch: HexPatch,
  maxBytes = MAX_PATCH_RESULT_BYTES,
): Promise<ApplyPatchOutcome> {
  if (patch.fileSize !== source.length) {
    return { ok: false, error: `Patch expects a ${patch.fileSize}-byte file, but the open file is ${source.length} bytes.` };
  }
  if (patch.resultSize > maxBytes) {
    return { ok: false, error: `Patched result would be ${patch.resultSize.toLocaleString('en-US')} bytes (limit ${maxBytes.toLocaleString('en-US')}).` };
  }
  const verified = await verifyPatch(source, patch);
  if (!verified.ok) return verified;
  if (patch.resultSize < 0 || !Number.isSafeInteger(patch.resultSize)) return { ok: false, error: 'Patch result size is invalid.' };
  const out = new Uint8Array(patch.resultSize);
  let srcAt = 0;
  let dstAt = 0;
  for (const h of verified.hunks) {
    if (h.offset < srcAt) return { ok: false, error: `Patch hunks overlap at 0x${h.offset.toString(16).toUpperCase()}.` };
    const gap = h.offset - srcAt;
    if (gap > 0) {
      if (dstAt + gap > out.length) return { ok: false, error: 'Patch result is larger than resultSize.' };
      const bytes = await source.read(srcAt, h.offset);
      if (bytes.length !== gap) return { ok: false, error: 'Could not read the source gap while applying the patch.' };
      out.set(bytes, dstAt);
      dstAt += gap;
      srcAt = h.offset;
    }
    if (dstAt + h.newBytes.length > out.length) return { ok: false, error: 'Patch result is larger than resultSize.' };
    out.set(h.newBytes, dstAt);
    dstAt += h.newBytes.length;
    srcAt += h.oldBytes.length;
  }
  if (srcAt < source.length) {
    const tail = source.length - srcAt;
    if (dstAt + tail > out.length) return { ok: false, error: 'Patch result is larger than resultSize.' };
    const bytes = await source.read(srcAt, source.length);
    if (bytes.length !== tail) return { ok: false, error: 'Could not read the source tail while applying the patch.' };
    out.set(bytes, dstAt);
    dstAt += tail;
  }
  if (dstAt !== out.length) return { ok: false, error: 'Patch result size does not match the produced bytes.' };
  return { ok: true, bytes: out, hunks: verified.hunks.length };
}
