import { makeFinding, metaNumber, u16le, u32le, u64le, type FieldRange, type Signature } from './types';

const MAGIC = Uint8Array.of(0x68, 0x73, 0x71, 0x73); // "hsqs"
const MAGIC_BE = Uint8Array.of(0x73, 0x71, 0x73, 0x68); // "sqsh"
const HEADER = 96;
const COMPRESSORS = ['', 'gzip', 'lzma', 'lzo', 'xz', 'lz4', 'zstd'];
const FIELDS: FieldRange[] = [
  { name: 'magic', offset: 0, size: 4 },
  { name: 'inodes', offset: 4, size: 4 },
  { name: 'mkfs time', offset: 8, size: 4 },
  { name: 'block size', offset: 12, size: 4 },
  { name: 'fragments', offset: 16, size: 4 },
  { name: 'compression', offset: 20, size: 2 },
  { name: 'block log', offset: 22, size: 2 },
  { name: 'flags', offset: 24, size: 2 },
  { name: 'no ids', offset: 26, size: 2 },
  { name: 'major', offset: 28, size: 2 },
  { name: 'minor', offset: 30, size: 2 },
  { name: 'root inode', offset: 32, size: 8 },
  { name: 'bytes used', offset: 40, size: 8 },
  { name: 'id table start', offset: 48, size: 8 },
  { name: 'xattr id table start', offset: 56, size: 8 },
  { name: 'inode table start', offset: 64, size: 8 },
  { name: 'directory table start', offset: 72, size: 8 },
  { name: 'fragment table start', offset: 80, size: 8 },
  { name: 'lookup table start', offset: 88, size: 8 },
];

export const squashfsSignature: Signature = {
  id: 'squashfs',
  magic: MAGIC,
  magicOffset: 0,
  headerBytes: HEADER,
  fields: () => FIELDS,
  validate(header, offset, fileLength) {
    if (header.length < 4 || !MAGIC.every((b, i) => header[i] === b)) return null;
    if (header.length < HEADER) {
      return makeFinding(offset, 'SquashFS 4.0', 'low', ['magic matched', 'truncated: SquashFS superblock is incomplete'], {});
    }
    const major = u16le(header, 28);
    const minor = u16le(header, 30);
    if (major !== 4 || minor !== 0) {
      return makeFinding(offset, `SquashFS ${major}.${minor} (version not parsed)`, 'low', [
        'magic matched',
        'version not parsed: only SquashFS 4.0 is parsed',
      ], { major, minor });
    }
    const blockLog = u16le(header, 22);
    const blockSize = u32le(header, 12);
    if (blockLog < 12 || blockLog > 20 || blockSize !== 2 ** blockLog) return null;
    const compressor = u16le(header, 20);
    const compression = COMPRESSORS[compressor];
    if (!compression) return null;
    const used = u64le(header, 40);
    if (used < 96n) return null;
    const remain = BigInt(fileLength - offset);
    const meta = {
      compression,
      blockSize,
      inodes: u32le(header, 4),
      major,
      minor,
      bytesUsed: metaNumber(used),
    };
    if (used > remain) {
      return makeFinding(offset, 'SquashFS 4.0', 'medium', [
        'magic, version, block size and compressor agree',
        'truncated: header declares more bytes than remain',
      ], meta);
    }
    return makeFinding(offset, 'SquashFS 4.0', 'high', [
      'magic, version, block size and compressor agree',
      'declared size fits the file',
    ], meta, Number(used));
  },
};

/** Older/big-endian SquashFS variants: name them without parsing v4 fields. */
export const squashfsBeSignature: Signature = {
  id: 'squashfs-be',
  magic: MAGIC_BE,
  magicOffset: 0,
  headerBytes: 4,
  validate(header, offset) {
    if (header.length < 4 || !MAGIC_BE.every((b, i) => header[i] === b)) return null;
    return makeFinding(offset, 'SquashFS big-endian (version not parsed)', 'low', [
      'big-endian SquashFS magic',
      'version not parsed: only little-endian SquashFS 4.0 is parsed',
    ], {});
  },
};
