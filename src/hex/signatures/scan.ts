/**
 * Streaming signature scanner: magic bytes propose candidates across chunk
 * boundaries, validators inspect headers, optional verifyData checks full
 * payloads (uImage CRC, ZIP end record/grouping, PEM END line). Results are
 * sorted and capped at 10,000 findings.
 */
import type { ByteSource } from '../source';
import { ALL_SIGNATURES } from './index';
import type { Finding, Signature } from './types';

export interface ScanOptions {
  /** Only accept structure starts aligned to this byte boundary (default 1 = any). */
  align?: number;
  limit?: number;
  chunkSize?: number;
  signatures?: readonly Signature[];
  /** Extra custom signatures appended to the selected/default list. */
  extraSignatures?: readonly Signature[];
  onProgress?: (done: number, total: number, count: number) => void;
  cancelled?: () => boolean;
}

export interface SignaturesOutcome {
  findings: Finding[];
  truncated: boolean;
  cancelled: boolean;
  scanned: number;
  total: number;
  align: number;
}

export const MAX_FINDINGS = 10_000;
const DEFAULT_CHUNK = 2 * 1024 * 1024;

export async function scanSignatures(source: ByteSource, opts: ScanOptions = {}): Promise<SignaturesOutcome> {
  const signatures = [...(opts.signatures ?? ALL_SIGNATURES), ...(opts.extraSignatures ?? [])].filter((s) => s.magic.length > 0);
  const byFirst = new Map<number, Signature[]>();
  let maxSpan = 1;
  for (const sig of signatures) {
    const first = sig.magic[0]!;
    const list = byFirst.get(first);
    if (list) list.push(sig);
    else byFirst.set(first, [sig]);
    maxSpan = Math.max(maxSpan, sig.magicOffset + sig.magic.length);
  }
  const align = Math.max(1, Math.floor(opts.align ?? 1));
  const limit = Math.max(1, Math.min(MAX_FINDINGS, Math.floor(opts.limit ?? MAX_FINDINGS)));
  const chunkSize = Math.max(1, Math.floor(opts.chunkSize ?? DEFAULT_CHUNK));
  const total = source.length;
  const findings: Finding[] = [];
  let truncated = false;
  let cancelled = false;
  let scanned = 0;
  let offset = 0;
  let carry = new Uint8Array(0);

  scan: while (offset < total) {
    if (opts.cancelled?.()) {
      cancelled = true;
      break;
    }
    const end = Math.min(total, offset + chunkSize);
    const chunk = await source.read(offset, end);
    if (!chunk.length) break;
    const buf = new Uint8Array(carry.length + chunk.length);
    buf.set(carry, 0);
    buf.set(chunk, carry.length);
    const bufStart = offset - carry.length;
    const prevEnd = offset;
    for (let i = 0; i < buf.length; i++) {
      if ((i & 0xfff) === 0 && opts.cancelled?.()) {
        cancelled = true;
        break scan;
      }
      const list = byFirst.get(buf[i]!);
      if (!list) continue;
      const p = bufStart + i;
      for (const sig of list) {
        const mlen = sig.magic.length;
        const magicEnd = p + mlen;
        if (magicEnd <= prevEnd) continue; // fully handled in the previous buffer
        if (i + mlen > buf.length) continue;
        let ok = true;
        for (let k = 0; k < mlen; k++) {
          if (buf[i + k] !== sig.magic[k]) {
            ok = false;
            break;
          }
        }
        if (!ok) continue;
        const start = p - sig.magicOffset;
        if (start < 0 || start >= total) continue;
        if (align > 1 && start % align !== 0) continue;
        // Prefer a view into the current buffer (avoids an async page read per
        // candidate, important for 1-byte weak magics); fall back to the source
        // when the header would cross the chunk end in the middle of the file.
        const relStart = i - sig.magicOffset;
        const bufAtEnd = bufStart + buf.length >= total;
        let header: Uint8Array;
        if (relStart >= 0 && (relStart + sig.headerBytes <= buf.length || bufAtEnd)) {
          const take = Math.min(sig.headerBytes, buf.length - relStart, total - start);
          if (take <= 0) continue;
          header = buf.subarray(relStart, relStart + take);
        } else {
          header = await source.read(start, Math.min(total, start + sig.headerBytes));
          if (!header.length) continue;
        }
        let finding = sig.validate(header, start, total);
        if (!finding) continue;
        if (!finding.fields && sig.fields) {
          const fields = sig.fields(header);
          if (fields.length) finding.fields = fields;
        }
        if (finding.headerLength === undefined) {
          finding.headerLength = Math.min(sig.headerBytes, total - start);
        }
        if (sig.verifyData) {
          const verified = await sig.verifyData(source, finding, header, { cancelled: () => !!opts.cancelled?.() });
          if (opts.cancelled?.()) {
            cancelled = true;
            break scan;
          }
          if (!verified) continue;
          finding = verified;
        }
        findings.push(finding);
        if (findings.length >= limit) {
          truncated = true;
          break scan;
        }
      }
    }
    scanned = end;
    offset = end;
    opts.onProgress?.(scanned, total, findings.length);
    if (opts.cancelled?.()) {
      cancelled = true;
      break;
    }
    const keep = Math.min(maxSpan - 1, buf.length);
    carry = keep > 0 ? buf.slice(buf.length - keep) : new Uint8Array(0);
  }

  findings.sort((a, b) => a.offset - b.offset || (b.length ?? 0) - (a.length ?? 0) || a.type.localeCompare(b.type));
  return { findings, truncated, cancelled, scanned, total, align };
}
