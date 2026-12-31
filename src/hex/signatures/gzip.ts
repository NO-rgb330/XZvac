import { makeFinding, u32le, type FieldRange, type Signature } from './types';

const MAGIC = Uint8Array.of(0x1f, 0x8b, 0x08);
const FIELDS: FieldRange[] = [
  { name: 'magic', offset: 0, size: 2 },
  { name: 'compression method', offset: 2, size: 1 },
  { name: 'flags', offset: 3, size: 1 },
  { name: 'mtime', offset: 4, size: 4 },
  { name: 'extra flags', offset: 8, size: 1 },
  { name: 'os', offset: 9, size: 1 },
];

export const gzipSignature: Signature = {
  id: 'gzip',
  magic: MAGIC,
  magicOffset: 0,
  headerBytes: 10,
  fields: () => FIELDS,
  validate(header, offset) {
    if (header.length < 3 || header[0] !== 0x1f || header[1] !== 0x8b || header[2] !== 0x08) return null;
    if (header.length < 10) {
      return makeFinding(offset, 'gzip stream', 'low', ['gzip magic matched', 'truncated: gzip header is incomplete'], {});
    }
    const flags = header[3]!;
    const meta = {
      flags: `0x${flags.toString(16).toUpperCase().padStart(2, '0')}`,
      mtime: u32le(header, 4),
      extraFlags: header[8]!,
      os: header[9]!,
    };
    if ((flags & 0xe0) !== 0) {
      return makeFinding(offset, 'gzip stream', 'low', ['gzip magic matched', 'reserved flag bits are not zero'], meta);
    }
    return makeFinding(offset, 'gzip stream', 'high', ['gzip magic and deflate method matched', 'reserved flag bits are zero'], meta);
  },
};
