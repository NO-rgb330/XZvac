/** Tier 2 compressed containers: Zstandard, LZ4 frame, bzip2 and LZMA alone. */
import { makeFinding, metaNumber, u16le, u32le, u64le, type FieldRange, type Signature } from '../types';

// ------------------------------------------------------------------ Zstandard

const ZSTD_MAGIC = Uint8Array.of(0x28, 0xb5, 0x2f, 0xfd);
const ZSTD_FIELDS: FieldRange[] = [
  { name: 'magic', offset: 0, size: 4 },
  { name: 'frame header descriptor', offset: 4, size: 1 },
];

function zstdHeader(header: Uint8Array): { headerLen: number; contentSize?: number; dictId?: number } | null {
  if (header.length < 5) return null;
  const desc = header[4]!;
  const fcsFlag = desc >> 6;
  const single = (desc >> 5) & 1;
  const fcsSize = fcsFlag === 0 ? (single ? 1 : 0) : fcsFlag === 1 ? 2 : fcsFlag === 2 ? 4 : 8;
  const dictSize = [0, 1, 2, 4][desc & 3]!;
  let at = 5;
  if (!single) at += 1; // window descriptor
  let dictId: number | undefined;
  if (dictSize) {
    if (at + dictSize > header.length) return null;
    dictId = 0;
    for (let i = 0; i < dictSize; i++) dictId = dictId * 256 + header[at + i]!;
    at += dictSize;
  }
  let contentSize: number | undefined;
  if (fcsSize) {
    if (at + fcsSize > header.length || fcsSize > 6) {
      if (at + fcsSize > header.length) return null;
      contentSize = -1;
    } else {
      let v = 0;
      for (let i = 0; i < fcsSize; i++) v += header[at + i]! * 2 ** (8 * i);
      if (fcsSize === 2) v += 256;
      contentSize = v;
    }
    at += fcsSize;
  }
  return {
    headerLen: at,
    ...(contentSize !== undefined ? { contentSize } : {}),
    ...(dictId !== undefined ? { dictId } : {}),
  };
}

export const zstdSignature: Signature = {
  id: 'zstd',
  magic: ZSTD_MAGIC,
  magicOffset: 0,
  headerBytes: 18,
  fields(header) {
    const out = ZSTD_FIELDS.slice();
    const parsed = zstdHeader(header);
    if (parsed) out.push({ name: 'frame header', offset: 5, size: Math.max(0, parsed.headerLen - 5) });
    return out;
  },
  validate(header, offset, fileLength) {
    if (header.length < 4 || !ZSTD_MAGIC.every((b, i) => header[i] === b)) return null;
    if (header.length < 5) return makeFinding(offset, 'Zstandard frame', 'low', ['zstd magic matched', 'truncated: frame header descriptor is missing'], {});
    const desc = header[4]!;
    const meta: Record<string, string | number> = {
      frameHeaderDescriptor: `0x${desc.toString(16).padStart(2, '0')}`,
      contentChecksum: (desc & 4) !== 0 ? 'yes' : 'no',
    };
    if ((desc & 0x08) !== 0 || (desc & 0x10) !== 0) {
      return makeFinding(offset, 'Zstandard frame', 'low', ['zstd magic matched', 'reserved or unused descriptor bits are not zero'], meta);
    }
    const parsed = zstdHeader(header);
    if (!parsed) {
      return makeFinding(offset, 'Zstandard frame', 'low', ['zstd magic matched', 'truncated: frame header fields are incomplete'], meta);
    }
    if (parsed.contentSize !== undefined) meta.contentSize = parsed.contentSize;
    if (parsed.dictId !== undefined) meta.dictionaryId = parsed.dictId;
    if (offset + parsed.headerLen > fileLength) {
      return makeFinding(offset, 'Zstandard frame', 'medium', ['zstd magic matched', 'truncated: frame header extends past end of file'], meta);
    }
    return makeFinding(offset, 'Zstandard frame', 'high', ['zstd magic matched', 'frame header descriptor and fields are valid'], meta);
  },
};

// ------------------------------------------------------------------ LZ4 frame

const LZ4_MAGIC = Uint8Array.of(0x04, 0x22, 0x4d, 0x18);
const LZ4_FIELDS: FieldRange[] = [
  { name: 'magic', offset: 0, size: 4 },
  { name: 'FLG', offset: 4, size: 1 },
  { name: 'BD', offset: 5, size: 1 },
  { name: 'header checksum', offset: 6, size: 1 },
];

export const lz4Signature: Signature = {
  id: 'lz4',
  magic: LZ4_MAGIC,
  magicOffset: 0,
  headerBytes: 19,
  fields: () => LZ4_FIELDS,
  validate(header, offset, fileLength) {
    if (header.length < 4 || !LZ4_MAGIC.every((b, i) => header[i] === b)) return null;
    if (header.length < 7) {
      return makeFinding(offset, 'LZ4 frame', 'low', ['LZ4 frame magic matched', 'truncated: frame header is incomplete'], {});
    }
    const flg = header[4]!;
    const bd = header[5]!;
    const version = flg >> 6;
    const blockMaxId = (bd >> 4) & 7;
    const meta: Record<string, string | number> = {
      flg: `0x${flg.toString(16).padStart(2, '0')}`,
      bd: `0x${bd.toString(16).padStart(2, '0')}`,
      blockChecksum: (flg & 0x10) !== 0 ? 'yes' : 'no',
      contentChecksum: (flg & 0x04) !== 0 ? 'yes' : 'no',
    };
    if (version !== 1 || (flg & 0x02) !== 0 || (bd & 0x8f) !== 0 || blockMaxId < 4 || blockMaxId > 7) {
      return makeFinding(offset, 'LZ4 frame', 'low', ['LZ4 frame magic matched', 'FLG or BD reserved bits are invalid'], meta);
    }
    const blockMax = [0, 0, 0, 0, 65536, 262144, 1048576, 4194304][blockMaxId]!;
    meta.blockMaxSize = blockMax;
    let at = 7;
    if (flg & 0x08) {
      if (at + 8 > header.length) {
        return makeFinding(offset, 'LZ4 frame', 'medium', ['LZ4 frame magic matched', 'truncated: content size field is incomplete'], meta);
      }
      meta.contentSize = metaNumber(u64le(header, at));
      at += 8;
    }
    if (flg & 0x01) {
      if (at + 4 > header.length) {
        return makeFinding(offset, 'LZ4 frame', 'medium', ['LZ4 frame magic matched', 'truncated: dictionary id field is incomplete'], meta);
      }
      meta.dictionaryId = u32le(header, at);
      at += 4;
    }
    if (offset + at > fileLength) {
      return makeFinding(offset, 'LZ4 frame', 'medium', ['LZ4 frame magic matched', 'truncated: frame header extends past end of file'], meta);
    }
    return makeFinding(offset, 'LZ4 frame', 'high', ['LZ4 frame magic matched', 'version, flags and block size field are valid'], meta);
  },
};

// ------------------------------------------------------------------ bzip2

const BZIP2_MAGIC = Uint8Array.from('BZh', (c) => c.charCodeAt(0));
const BZIP2_BLOCK = Uint8Array.of(0x31, 0x41, 0x59, 0x26, 0x53, 0x59);
const BZIP2_FIELDS: FieldRange[] = [
  { name: 'magic', offset: 0, size: 3 },
  { name: 'block size level', offset: 3, size: 1 },
  { name: 'block magic', offset: 4, size: 6 },
];

export const bzip2Signature: Signature = {
  id: 'bzip2',
  magic: BZIP2_MAGIC,
  magicOffset: 0,
  headerBytes: 10,
  fields: () => BZIP2_FIELDS,
  validate(header, offset) {
    if (header.length < 3 || !BZIP2_MAGIC.every((b, i) => header[i] === b)) return null;
    if (header.length < 4) {
      return makeFinding(offset, 'bzip2 stream', 'low', ['bzip2 magic matched', 'truncated: block size level is missing'], {});
    }
    const level = header[3]!;
    if (level < 0x31 || level > 0x39) {
      return makeFinding(offset, 'bzip2 stream', 'low', ['bzip2 magic matched', 'block size level is not 1-9'], { level: String.fromCharCode(level) });
    }
    const meta: Record<string, string | number> = { level: level - 0x30 };
    if (header.length < 10) {
      return makeFinding(offset, 'bzip2 stream', 'low', ['bzip2 magic and level matched', 'truncated: block magic is incomplete'], meta);
    }
    const blockOk = BZIP2_BLOCK.every((b, i) => header[4 + i] === b);
    if (!blockOk) {
      return makeFinding(offset, 'bzip2 stream', 'low', ['bzip2 magic and level matched', 'block magic does not match'], meta);
    }
    return makeFinding(offset, 'bzip2 stream', 'high', ['bzip2 magic, level and block magic matched'], meta);
  },
};

// ------------------------------------------------------------------ LZMA alone

const LZMA_MAGIC = Uint8Array.of(0x5d); // standard properties byte: lc=3, lp=0, pb=2
const LZMA_FIELDS: FieldRange[] = [
  { name: 'properties', offset: 0, size: 1 },
  { name: 'dictionary size', offset: 1, size: 4 },
  { name: 'uncompressed size', offset: 5, size: 8 },
];

export const lzmaAloneSignature: Signature = {
  id: 'lzma-alone',
  magic: LZMA_MAGIC,
  magicOffset: 0,
  headerBytes: 13,
  fields: () => LZMA_FIELDS,
  validate(header, offset, fileLength) {
    if (header.length < 1 || header[0] !== 0x5d) return null;
    // Weak magic: validate the properties byte and dictionary size before
    // trusting a short header, so stray 0x5D bytes near EOF do not become findings.
    if (header.length < 5) return null;
    const props = header[0]!;
    const lc = props % 9;
    const lp = Math.floor(props / 9) % 5;
    const pb = Math.floor(props / 45);
    const dict = u32le(header, 1);
    if (lc > 8 || lp > 4 || pb > 4) return null;
    if (dict < 4096 || dict > 0x40000000 || (dict & (dict - 1)) !== 0) return null;
    if (header.length < 13) {
      return makeFinding(offset, 'LZMA alone stream', 'low', ['LZMA properties byte and dictionary size matched', 'truncated: LZMA alone header is incomplete'], {});
    }
    const size = u64le(header, 5);
    const unknown = size === 0xffffffffffffffffn;
    if (!unknown && (size === 0n || size > 1n << 50n)) return null;
    const meta: Record<string, string | number> = {
      lc,
      lp,
      pb,
      dictionarySize: dict,
      uncompressedSize: unknown ? 'unknown' : metaNumber(size),
    };
    return makeFinding(offset, 'LZMA alone stream', 'low', [
      'weak magic: properties byte matched lc/lp/pb limits',
      'dictionary size is a plausible power of two',
      unknown ? 'uncompressed size is unknown (all ones)' : 'uncompressed size field is plausible',
      `file has ${fileLength - offset} bytes from this offset`,
    ], meta);
  },
};
