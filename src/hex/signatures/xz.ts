import { crc32 } from '../../lib/crc32';
import { hex32, makeFinding, u32le, type FieldRange, type Signature } from './types';

const MAGIC = Uint8Array.of(0xfd, 0x37, 0x7a, 0x58, 0x5a, 0x00);
const CHECKS: Record<number, string> = { 0x00: 'none', 0x01: 'CRC32', 0x04: 'CRC64', 0x0a: 'SHA-256' };
const FIELDS: FieldRange[] = [
  { name: 'magic', offset: 0, size: 6 },
  { name: 'stream flags', offset: 6, size: 2 },
  { name: 'header CRC32', offset: 8, size: 4 },
];

export const xzSignature: Signature = {
  id: 'xz',
  magic: MAGIC,
  magicOffset: 0,
  headerBytes: 12,
  fields: () => FIELDS,
  validate(header, offset) {
    if (header.length < 6 || !MAGIC.every((b, i) => header[i] === b)) return null;
    if (header.length < 12) {
      return makeFinding(offset, 'XZ stream', 'low', ['XZ magic matched', 'truncated: stream header is incomplete'], {});
    }
    const flags = header.subarray(6, 8);
    const reserved = flags[0]!;
    const checkId = flags[1]!;
    const check = CHECKS[checkId];
    const stored = u32le(header, 8);
    const computed = crc32(flags) >>> 0;
    if (reserved !== 0 || check === undefined) {
      return makeFinding(offset, 'XZ stream', 'low', ['XZ magic matched', 'stream flags are invalid'], {});
    }
    if (stored !== computed) {
      return makeFinding(offset, 'XZ stream', 'low', [
        'XZ magic and stream flags matched',
        `header CRC32 mismatch (stored ${hex32(stored)}, computed ${hex32(computed)})`,
      ], { check });
    }
    return makeFinding(offset, 'XZ stream', 'high', ['XZ magic matched', 'stream flags are valid', 'header CRC32 ok'], {
      check,
    });
  },
};
