import { crc32 } from '../lib/crc32';
import type { JournalRecord, Op } from './types';

const enc = new TextEncoder();
const dec = new TextDecoder();

export type Record_ = JournalRecord;
export type { Op };

export function encode(rec: JournalRecord): Uint8Array {
  const json = JSON.stringify(rec);
  const sum = crc32(enc.encode(json)).toString(16).padStart(8, '0');
  return enc.encode(`${sum} ${json}\n`);
}

/** Decode all valid records; a torn or corrupt tail stops decoding. */
export function decode(bytes: Uint8Array): JournalRecord[] {
  const out: JournalRecord[] = [];
  for (const line of dec.decode(bytes).split('\n')) {
    if (line.length < 10) continue;
    const json = line.slice(9);
    if (crc32(enc.encode(json)).toString(16).padStart(8, '0') !== line.slice(0, 8)) break; // torn tail
    try {
      const rec = JSON.parse(json) as JournalRecord;
      if (typeof rec.seq !== 'number' || !Array.isArray(rec.ops)) break;
      out.push(rec);
    } catch {
      break;
    }
  }
  return out;
}

/** Serialise several records back into journal bytes. */
export function encodeAll(records: Uint8Array[]): Uint8Array {
  let total = 0;
  for (const r of records) total += r.length;
  const out = new Uint8Array(total);
  let off = 0;
  for (const r of records) {
    out.set(r, off);
    off += r.length;
  }
  return out;
}
