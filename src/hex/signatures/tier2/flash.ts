/** Tier 2 flash filesystems: JFFS2, CramFS, UBI and UBIFS. */
import { crc32 } from '../../../lib/crc32';
import type { ByteSource } from '../../source';
import {
  ascii,
  hex32,
  makeFinding,
  metaNumber,
  u16be,
  u16le,
  u32be,
  u32le,
  u64be,
  u64le,
  type FieldRange,
  type Finding,
  type Signature,
  type VerifyContext,
} from '../types';

// ------------------------------------------------------------------ JFFS2

const JFFS2_MAGIC = Uint8Array.of(0x19, 0x85);
const JFFS2_TYPES: Record<number, string> = {
  0xe001: 'dirent',
  0xe002: 'inode',
  0xe003: 'cleanmarker',
  0xe004: 'inode?',
  0x2003: 'cleanmarker',
  0x2004: 'checkpoint',
  0xe008: 'xattr',
  0xe009: 'xattr?',
  0xe00a: 'xattr?',
  0xe00b: 'xattr?',
  0xe00c: 'xattr?',
};
const JFFS2_FIELDS: FieldRange[] = [
  { name: 'magic', offset: 0, size: 2 },
  { name: 'node type', offset: 2, size: 2 },
  { name: 'total length', offset: 4, size: 4 },
  { name: 'header CRC', offset: 8, size: 4 },
];

export const jffs2Signature: Signature = {
  id: 'jffs2',
  magic: JFFS2_MAGIC,
  magicOffset: 0,
  headerBytes: 12,
  fields: () => JFFS2_FIELDS,
  validate(header, offset, fileLength) {
    if (header.length < 2 || header[0] !== 0x19 || header[1] !== 0x85) return null;
    if (header.length < 12) {
      return makeFinding(offset, 'JFFS2 node', 'low', ['magic matched', 'truncated: JFFS2 node header is incomplete'], {});
    }
    const nodeType = u16be(header, 2);
    const totalLength = u32be(header, 4);
    const stored = u32be(header, 8);
    if (totalLength < 12) return null;
    const typeName = JFFS2_TYPES[nodeType];
    if (!typeName) return null;
    // Linux JFFS2 hdr_crc covers the first 8 bytes of the node (magic, type, totlen).
    const computed = crc32(header.subarray(0, 8)) >>> 0;
    const meta: Record<string, string | number> = {
      nodeType: `0x${nodeType.toString(16).toUpperCase()}`,
      node: typeName,
      totalLength,
      hdrCrc: hex32(stored),
    };
    const remain = fileLength - offset;
    if (computed !== stored) {
      return makeFinding(offset, 'JFFS2 node', 'low', [
        'JFFS2 magic matched',
        `header CRC32 mismatch (stored ${hex32(stored)}, computed ${hex32(computed)})`,
      ], meta);
    }
    if (totalLength > remain) {
      return makeFinding(offset, 'JFFS2 node', 'medium', [
        'JFFS2 magic and node type matched',
        'header CRC32 ok',
        `truncated: node declares ${totalLength} bytes but only ${remain} remain`,
      ], meta);
    }
    return makeFinding(offset, 'JFFS2 node', 'high', [
      'JFFS2 magic and node type matched',
      'header CRC32 ok',
      'declared node length fits the file',
    ], meta, totalLength);
  },
};

// ------------------------------------------------------------------ CramFS

const CRAMFS_SIGNATURE = Uint8Array.from('Compressed ROMFS', (c) => c.charCodeAt(0));
const CRAMFS_FIELDS: FieldRange[] = [
  { name: 'magic', offset: 0, size: 4 },
  { name: 'size', offset: 4, size: 4 },
  { name: 'flags', offset: 8, size: 4 },
  { name: 'future', offset: 12, size: 8 },
  { name: 'signature', offset: 16, size: 16 },
  { name: 'crc', offset: 32, size: 4 },
  { name: 'edition', offset: 36, size: 4 },
  { name: 'blocks', offset: 40, size: 4 },
  { name: 'files', offset: 44, size: 4 },
  { name: 'name', offset: 48, size: 16 },
  { name: 'root inode', offset: 64, size: 12 },
];

function makeCramfsSignature(id: string, be: boolean): Signature {
  const magic = be ? Uint8Array.of(0x28, 0xcd, 0x3d, 0x45) : Uint8Array.of(0x45, 0x3d, 0xcd, 0x28);
  const read32 = be ? u32be : u32le;
  return {
    id,
    magic,
    magicOffset: 0,
    headerBytes: 76,
    fields: () => CRAMFS_FIELDS,
    validate(header, offset, fileLength) {
      if (header.length < 4) return null;
      if (!magic.every((b, i) => header[i] === b)) return null;
      const label = be ? 'CramFS big-endian' : 'CramFS';
      if (header.length < 76) {
        return makeFinding(offset, label, 'low', ['CramFS magic matched', 'truncated: superblock is incomplete'], {});
      }
      let sigOk = true;
      for (let i = 0; i < 16; i++) {
        if (header[16 + i] !== CRAMFS_SIGNATURE[i]) {
          sigOk = false;
          break;
        }
      }
      const size = read32(header, 4);
      const meta: Record<string, string | number> = {
        size,
        flags: `0x${read32(header, 8).toString(16)}`,
        files: read32(header, 44),
        blocks: read32(header, 40),
        edition: read32(header, 36),
        crc: hex32(read32(header, 32)),
        name: ascii(header, 48, 64).trim(),
      };
      if (!sigOk) {
        return makeFinding(offset, label, 'low', ['CramFS magic matched', 'signature "Compressed ROMFS" missing'], meta);
      }
      const remain = fileLength - offset;
      if (size < 76 || size > remain) {
        return makeFinding(offset, label, 'medium', [
          'CramFS magic and signature matched',
          `truncated: header declares ${size} bytes but only ${remain} remain`,
        ], meta);
      }
      return makeFinding(offset, label, 'high', [
        'CramFS magic and "Compressed ROMFS" signature matched',
        'declared size fits the file',
      ], meta, size);
    },
  };
}

export const cramfsSignature: Signature = makeCramfsSignature('cramfs', false);
export const cramfsBeSignature: Signature = makeCramfsSignature('cramfs-be', true);

// ------------------------------------------------------------------ UBI / UBIFS

const UBI_EC_MAGIC = Uint8Array.from('UBI#', (c) => c.charCodeAt(0));
const UBI_VID_MAGIC = Uint8Array.from('UBI!', (c) => c.charCodeAt(0));
const UBI_MAGIC = Uint8Array.of(0x31, 0x18, 0x10, 0x06);
const UBI_EC_FIELDS: FieldRange[] = [
  { name: 'magic', offset: 0, size: 4 },
  { name: 'version', offset: 4, size: 1 },
  { name: 'erase counter', offset: 8, size: 8 },
  { name: 'VID header offset', offset: 16, size: 4 },
  { name: 'data offset', offset: 20, size: 4 },
  { name: 'image sequence', offset: 24, size: 4 },
  { name: 'header CRC', offset: 60, size: 4 },
];
const UBI_VID_FIELDS: FieldRange[] = [
  { name: 'magic', offset: 0, size: 4 },
  { name: 'version', offset: 4, size: 1 },
  { name: 'volume type', offset: 5, size: 1 },
  { name: 'volume id', offset: 8, size: 4 },
  { name: 'logical eraseblock number', offset: 12, size: 4 },
  { name: 'data size', offset: 20, size: 4 },
  { name: 'data CRC', offset: 32, size: 4 },
  { name: 'sequence number', offset: 40, size: 8 },
  { name: 'header CRC', offset: 60, size: 4 },
];

export const ubiEcSignature: Signature = {
  id: 'ubi-ec',
  magic: UBI_EC_MAGIC,
  magicOffset: 0,
  headerBytes: 64,
  fields: () => UBI_EC_FIELDS,
  validate(header, offset) {
    if (header.length < 4 || !UBI_EC_MAGIC.every((b, i) => header[i] === b)) return null;
    if (header.length < 64) {
      return makeFinding(offset, 'UBI erase counter header', 'low', ['UBI# magic matched', 'truncated: UBI EC header is incomplete'], {});
    }
    const version = header[4]!;
    const ec = u64be(header, 8);
    const vidOff = u32be(header, 16);
    const dataOff = u32be(header, 20);
    const stored = u32be(header, 60);
    const computed = crc32(header.subarray(0, 60)) >>> 0;
    const meta: Record<string, string | number> = {
      version,
      eraseCounter: metaNumber(ec),
      vidHeaderOffset: vidOff,
      dataOffset: u32be(header, 20),
      imageSequence: u32be(header, 24),
      hdrCrc: hex32(stored),
    };
    if (version !== 1) return makeFinding(offset, 'UBI erase counter header', 'low', ['UBI# magic matched', `unexpected UBI version ${version}`], meta);
    if (vidOff < 64 || dataOff < vidOff || (vidOff & 7) !== 0 || (dataOff & 7) !== 0) {
      return makeFinding(offset, 'UBI erase counter header', 'low', ['UBI# magic matched', 'offsets are not plausible'], meta);
    }
    if (computed !== stored) {
      return makeFinding(offset, 'UBI erase counter header', 'low', [
        'UBI# magic and version matched',
        `header CRC32 mismatch (stored ${hex32(stored)}, computed ${hex32(computed)})`,
      ], meta);
    }
    return makeFinding(offset, 'UBI erase counter header', 'high', ['UBI# magic matched', 'version and offsets are plausible', 'header CRC32 ok'], meta);
  },
};

export const ubiVidSignature: Signature = {
  id: 'ubi-vid',
  magic: UBI_VID_MAGIC,
  magicOffset: 0,
  headerBytes: 64,
  fields: () => UBI_VID_FIELDS,
  validate(header, offset) {
    if (header.length < 4 || !UBI_VID_MAGIC.every((b, i) => header[i] === b)) return null;
    if (header.length < 64) {
      return makeFinding(offset, 'UBI volume ID header', 'low', ['UBI! magic matched', 'truncated: UBI VID header is incomplete'], {});
    }
    const version = header[4]!;
    const volType = header[5]!;
    const volId = u32be(header, 8);
    const lnum = u32be(header, 12);
    const dataSize = u32be(header, 20);
    const stored = u32be(header, 60);
    const computed = crc32(header.subarray(0, 60)) >>> 0;
    const meta: Record<string, string | number> = {
      version,
      volumeType: volType === 1 ? 'dynamic' : volType === 2 ? 'static' : `type ${volType}`,
      volumeId: volId,
      lnum,
      dataSize,
      dataCrc: hex32(u32be(header, 32)),
      sequence: metaNumber(u64be(header, 40)),
      hdrCrc: hex32(stored),
    };
    if (version !== 1 || (volType !== 1 && volType !== 2) || volId >= 128) {
      return makeFinding(offset, 'UBI volume ID header', 'low', ['UBI! magic matched', 'volume type or id is not plausible'], meta);
    }
    if (computed !== stored) {
      return makeFinding(offset, 'UBI volume ID header', 'low', [
        'UBI! magic and fields matched',
        `header CRC32 mismatch (stored ${hex32(stored)}, computed ${hex32(computed)})`,
      ], meta);
    }
    return makeFinding(offset, 'UBI volume ID header', 'high', ['UBI! magic matched', 'volume type and id are plausible', 'header CRC32 ok'], meta);
  },
};

const UBIFS_NODE_TYPES = ['inode', 'data', 'dent', 'xent', 'trun', 'pad', 'superblock', 'master', 'ref', 'idx', 'commit start', 'orphan'];
const UBIFS_FIELDS: FieldRange[] = [
  { name: 'magic', offset: 0, size: 4 },
  { name: 'CRC', offset: 4, size: 4 },
  { name: 'sequence number', offset: 8, size: 8 },
  { name: 'length', offset: 16, size: 4 },
  { name: 'node type', offset: 20, size: 1 },
  { name: 'group type', offset: 21, size: 1 },
  { name: 'padding', offset: 22, size: 2 },
];

export const ubifsSignature: Signature = {
  id: 'ubifs',
  magic: UBI_MAGIC,
  magicOffset: 0,
  headerBytes: 128,
  fields: () => UBIFS_FIELDS,
  validate(header, offset, fileLength) {
    if (header.length < 4 || !UBI_MAGIC.every((b, i) => header[i] === b)) return null;
    if (header.length < 24) {
      return makeFinding(offset, 'UBIFS node', 'low', ['UBIFS magic matched', 'truncated: UBIFS common header is incomplete'], {});
    }
    const crc = u32le(header, 4);
    const sqnum = u64le(header, 8);
    const len = u32le(header, 16);
    const nodeType = header[20]!;
    const groupType = header[21]!;
    if (len < 24 || nodeType >= UBIFS_NODE_TYPES.length || groupType > 2) return null;
    const nodeTypeName = UBIFS_NODE_TYPES[nodeType] ?? 'unknown';
    const typeName = nodeType === 6 ? 'UBIFS superblock' : `UBIFS ${nodeTypeName} node`;
    const meta: Record<string, string | number> = {
      nodeType: nodeTypeName,
      groupType,
      length: len,
      sequence: metaNumber(sqnum),
      crc: hex32(crc),
    };
    const remain = fileLength - offset;
    if (len > remain) {
      return makeFinding(offset, typeName, 'medium', [
        'UBIFS magic matched',
        'node type and group look plausible',
        `truncated: node declares ${len} bytes but only ${remain} remain`,
      ], meta);
    }
    if (nodeType === 6 && header.length >= 86) {
      const keyHash = header[24]!;
      const keyFmt = header[25]!;
      const minIo = u32le(header, 30);
      const lebCnt = u32le(header, 34);
      const lebSize = u32le(header, 38);
      Object.assign(meta, { keyHash, keyFormat: keyFmt, minIoSize: minIo, lebCount: lebCnt, lebSize });
      if (keyHash > 2 || keyFmt > 0 || minIo < 8 || (minIo & (minIo - 1)) !== 0 || lebCnt < 1 || lebSize < 4096) {
        return makeFinding(offset, typeName, 'low', ['UBIFS magic matched', 'superblock geometry is not plausible'], meta);
      }
      return makeFinding(offset, typeName, 'high', ['UBIFS magic matched', 'superblock geometry is plausible', 'node length fits the file'], meta, len);
    }
    return makeFinding(offset, typeName, 'high', ['UBIFS magic matched', 'node type and length are plausible', 'node length fits the file'], meta, len);
  },
  async verifyData(source: ByteSource, finding: Finding, _header, ctx?: VerifyContext): Promise<Finding | null> {
    if (finding.confidence === 'low') return finding;
    if (finding.meta.nodeType !== 'superblock') return finding;
    const len = Number(finding.meta.length ?? 0);
    if (len < 24 || len > 16 * 1024 * 1024) return finding;
    const stored = parseInt(String(finding.meta.crc ?? '0'), 16) >>> 0;
    // UBIFS node CRC covers bytes from offset 8 to the end of the node.
    let crc = 0;
    let done = 8;
    const step = 1024 * 1024;
    while (done < len) {
      if (ctx?.cancelled?.()) return null;
      const end = Math.min(len, done + step);
      const chunk = await source.read(finding.offset + done, finding.offset + end);
      if (!chunk.length) return finding;
      crc = crc32(chunk, crc);
      done = end;
    }
    crc = crc >>> 0;
    if (crc !== stored) {
      finding.confidence = 'medium';
      finding.reasons = ['UBIFS magic matched', 'superblock geometry is plausible', `CRC32 mismatch (stored ${hex32(stored)}, computed ${hex32(crc)})`];
      return finding;
    }
    finding.confidence = 'high';
    finding.reasons = ['UBIFS magic matched', 'superblock geometry is plausible', 'node CRC32 ok', 'node length fits the file'];
    return finding;
  },
};
