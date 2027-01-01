import { makeFinding, u16le, u32le, type FieldRange, type Signature } from './types';

const MAGIC = Uint8Array.of(0x1f, 0x8b, 0x08);
const FIELDS: FieldRange[] = [
  { name: 'magic', offset: 0, size: 2 },
  { name: 'compression method', offset: 2, size: 1 },
  { name: 'flags', offset: 3, size: 1 },
  { name: 'mtime', offset: 4, size: 4 },
  { name: 'extra flags', offset: 8, size: 1 },
  { name: 'os', offset: 9, size: 1 },
];

const FLAG_FHCRC = 0x02;
const FLAG_FEXTRA = 0x04;
const FLAG_FNAME = 0x08;
const FLAG_FCOMMENT = 0x10;
const MAX_HEADER_FIELD = 4096;

function cstringEnd(header: Uint8Array, at: number): number {
  for (let i = at; i < header.length; i++) if (header[i] === 0) return i + 1;
  return -1;
}

export const gzipSignature: Signature = {
  id: 'gzip',
  magic: MAGIC,
  magicOffset: 0,
  headerBytes: 4096,
  fields: () => FIELDS,
  validate(header, offset, fileLength) {
    if (header.length < 3 || header[0] !== 0x1f || header[1] !== 0x8b || header[2] !== 0x08) return null;
    if (header.length < 10) {
      return makeFinding(offset, 'gzip stream', 'low', ['gzip magic matched', 'truncated: gzip header is incomplete'], {});
    }
    const flags = header[3]!;
    const meta: Record<string, string | number> = {
      flags: `0x${flags.toString(16).toUpperCase().padStart(2, '0')}`,
      mtime: u32le(header, 4),
      extraFlags: header[8]!,
      os: header[9]!,
    };
    if ((flags & 0xe0) !== 0) {
      return makeFinding(offset, 'gzip stream', 'low', ['gzip magic matched', 'reserved flag bits are not zero'], meta);
    }
    let at = 10;
    if (flags & FLAG_FEXTRA) {
      if (at + 2 > header.length) {
        return makeFinding(offset, 'gzip stream', 'low', ['gzip magic matched', 'truncated: extra-field length is missing'], meta);
      }
      const xlen = u16le(header, at);
      if (xlen > MAX_HEADER_FIELD) {
        return makeFinding(offset, 'gzip stream', 'low', ['gzip magic matched', 'extra field length is implausible'], meta);
      }
      at += 2;
      if (at + xlen > header.length) {
        return makeFinding(offset, 'gzip stream', 'low', ['gzip magic matched', 'truncated: extra field is incomplete'], meta);
      }
      at += xlen;
    }
    if (flags & FLAG_FNAME) {
      const end = cstringEnd(header, at);
      if (end < 0) return makeFinding(offset, 'gzip stream', 'low', ['gzip magic matched', 'truncated: file name is unterminated'], meta);
      at = end;
    }
    if (flags & FLAG_FCOMMENT) {
      const end = cstringEnd(header, at);
      if (end < 0) return makeFinding(offset, 'gzip stream', 'low', ['gzip magic matched', 'truncated: comment is unterminated'], meta);
      at = end;
    }
    if (flags & FLAG_FHCRC) {
      if (at + 2 > header.length) {
        return makeFinding(offset, 'gzip stream', 'low', ['gzip magic matched', 'truncated: header CRC16 is missing'], meta);
      }
      at += 2;
    }
    if (offset + at + 1 > fileLength || at >= header.length) {
      return makeFinding(offset, 'gzip stream', 'low', ['gzip magic matched', 'truncated before the deflate stream'], meta);
    }
    const first = header[at]!;
    if ((first & 0x06) === 0x06) {
      return makeFinding(offset, 'gzip stream', 'low', ['gzip magic and header fields matched', 'deflate block type is invalid'], meta);
    }
    return makeFinding(offset, 'gzip stream', 'high', [
      'gzip magic and deflate method matched',
      'reserved flag bits are zero and optional header fields are consistent',
      'deflate stream starts with a valid block type',
    ], meta);
  },
};
