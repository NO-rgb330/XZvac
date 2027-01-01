/** Tier 2 files and documents: PNG, JPEG, PDF, SQLite, DER certificates and tar. */
import type { ByteSource } from '../../source';
import {
  ascii,
  makeFinding,
  u16be,
  u32be,
  type FieldRange,
  type Finding,
  type Signature,
  type VerifyContext,
} from '../types';

function startsWith(h: Uint8Array, seq: ArrayLike<number>, at = 0): boolean {
  if (h.length < at + seq.length) return false;
  for (let i = 0; i < seq.length; i++) if (h[at + i] !== seq[i]) return false;
  return true;
}

function findSeq(h: Uint8Array, seq: readonly number[], limit = h.length): number {
  const end = Math.min(h.length, limit) - seq.length;
  outer: for (let i = 0; i <= end; i++) {
    for (let k = 0; k < seq.length; k++) if (h[i + k] !== seq[k]) continue outer;
    return i;
  }
  return -1;
}

// ------------------------------------------------------------------ PNG

const PNG_MAGIC = Uint8Array.of(0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a);
const PNG_FIELDS: FieldRange[] = [
  { name: 'signature', offset: 0, size: 8 },
  { name: 'IHDR length', offset: 8, size: 4 },
  { name: 'IHDR type', offset: 12, size: 4 },
  { name: 'width', offset: 16, size: 4 },
  { name: 'height', offset: 20, size: 4 },
  { name: 'bit depth', offset: 24, size: 1 },
  { name: 'colour type', offset: 25, size: 1 },
  { name: 'compression', offset: 26, size: 1 },
  { name: 'filter', offset: 27, size: 1 },
  { name: 'interlace', offset: 28, size: 1 },
];
const PNG_COLOR_NAMES = ['grayscale', 'indexed', 'RGB', 'grayscale + alpha', 'RGBA'];

function pngColorValid(color: number, depth: number): boolean {
  if (color === 0) return [1, 2, 4, 8, 16].includes(depth);
  if (color === 2 || color === 4 || color === 6) return [8, 16].includes(depth);
  if (color === 3) return [1, 2, 4, 8].includes(depth);
  return false;
}

export const pngSignature: Signature = {
  id: 'png',
  magic: PNG_MAGIC,
  magicOffset: 0,
  headerBytes: 33,
  fields: () => PNG_FIELDS,
  validate(header, offset) {
    if (!startsWith(header, PNG_MAGIC)) return null;
    if (header.length < 33) {
      return makeFinding(offset, 'PNG image', 'low', ['PNG signature matched', 'truncated: IHDR chunk is incomplete'], {});
    }
    if (u32be(header, 8) !== 13 || !startsWith(header, [0x49, 0x48, 0x44, 0x52], 12)) {
      return makeFinding(offset, 'PNG image', 'low', ['PNG signature matched', 'IHDR length or type is invalid'], {});
    }
    const width = u32be(header, 16);
    const height = u32be(header, 20);
    const bitDepth = header[24]!;
    const colorType = header[25]!;
    const compression = header[26]!;
    const filter = header[27]!;
    const interlace = header[28]!;
    const meta: Record<string, string | number> = {
      width,
      height,
      bitDepth,
      colorType: PNG_COLOR_NAMES[colorType] ?? colorType,
      interlace: interlace === 1 ? 'Adam7' : 'none',
    };
    if (width < 1 || height < 1 || width > 0x7fffffff || height > 0x7fffffff) return null;
    if (!pngColorValid(colorType, bitDepth) || compression !== 0 || filter !== 0 || interlace > 1) {
      return makeFinding(offset, 'PNG image', 'low', ['PNG signature matched', 'IHDR fields are not consistent'], meta);
    }
    return makeFinding(offset, 'PNG image', 'high', ['PNG signature and IHDR chunk matched', 'image dimensions and colour fields are consistent'], meta);
  },
};

// ------------------------------------------------------------------ JPEG

const JPEG_MAGIC = Uint8Array.of(0xff, 0xd8, 0xff);
const JPEG_FIELDS: FieldRange[] = [
  { name: 'SOI', offset: 0, size: 2 },
  { name: 'marker', offset: 3, size: 1 },
  { name: 'segment length', offset: 4, size: 2 },
  { name: 'identifier', offset: 6, size: 8 },
];
const JPEG_MARKERS = new Set([0xe0, 0xe1, 0xe2, 0xdb, 0xc0, 0xc2, 0xc4, 0xdd, 0xee, 0xfe]);

export const jpegSignature: Signature = {
  id: 'jpeg',
  magic: JPEG_MAGIC,
  magicOffset: 0,
  headerBytes: 20,
  fields: () => JPEG_FIELDS,
  validate(header, offset) {
    if (!startsWith(header, JPEG_MAGIC)) return null;
    if (header.length < 4) return makeFinding(offset, 'JPEG image', 'low', ['JPEG SOI magic matched', 'truncated: JPEG marker is missing'], {});
    const marker = header[3]!;
    if (!JPEG_MARKERS.has(marker)) return null;
    if (header.length < 6) return makeFinding(offset, 'JPEG image', 'low', ['JPEG SOI magic matched', 'truncated: segment length is incomplete'], {});
    const segLen = u16be(header, 4);
    const meta: Record<string, string | number> = { marker: `0x${marker.toString(16).toUpperCase()}`, segmentLength: segLen };
    if (segLen < 2) return null;
    if (marker === 0xe0 && header.length >= 11 && startsWith(header, [0x4a, 0x46, 0x49, 0x46, 0x00], 6)) {
      meta.format = 'JFIF';
      return makeFinding(offset, 'JPEG image', 'high', ['JPEG SOI and APP0 JFIF marker matched', 'segment length is plausible'], meta);
    }
    if (marker === 0xe1 && header.length >= 12 && startsWith(header, [0x45, 0x78, 0x69, 0x66, 0x00, 0x00], 6)) {
      meta.format = 'Exif';
      return makeFinding(offset, 'JPEG image', 'high', ['JPEG SOI and APP1 Exif marker matched', 'segment length is plausible'], meta);
    }
    return makeFinding(offset, 'JPEG image', 'medium', ['JPEG SOI magic and a valid marker matched', 'segment length is plausible'], meta);
  },
};

// ------------------------------------------------------------------ PDF

const PDF_MAGIC = Uint8Array.from('%PDF-', (c) => c.charCodeAt(0));
const PDF_FIELDS: FieldRange[] = [
  { name: 'header', offset: 0, size: 5 },
  { name: 'version', offset: 5, size: 3 },
];

export const pdfSignature: Signature = {
  id: 'pdf',
  magic: PDF_MAGIC,
  magicOffset: 0,
  headerBytes: 16,
  fields: () => PDF_FIELDS,
  validate(header, offset) {
    if (!startsWith(header, PDF_MAGIC)) return null;
    if (header.length < 8) return makeFinding(offset, 'PDF document', 'low', ['%PDF- magic matched', 'truncated: PDF version is incomplete'], {});
    const major = header[5]!;
    const dot = header[6]!;
    const minor = header[7]!;
    if (dot !== 0x2e || major < 0x31 || major > 0x32 || minor < 0x30 || minor > 0x39) {
      return makeFinding(offset, 'PDF document', 'low', ['%PDF- magic matched', 'version is not d.d'], {});
    }
    const version = `${String.fromCharCode(major)}.${String.fromCharCode(minor)}`;
    return makeFinding(offset, 'PDF document', 'medium', ['%PDF- magic and version matched', 'end marker not checked yet'], { version });
  },
  async verifyData(source: ByteSource, finding: Finding, _header, ctx?: VerifyContext): Promise<Finding | null> {
    if (finding.confidence === 'low') return finding;
    if (ctx?.cancelled?.()) return null;
    const tailStart = Math.max(finding.offset, source.length - 2048);
    const tail = await source.read(tailStart, source.length);
    let eof = -1;
    for (let i = tail.length - 5; i >= 0; i--) {
      if (tail[i] === 0x25 && tail[i + 1] === 0x25 && tail[i + 2] === 0x45 && tail[i + 3] === 0x4f && tail[i + 4] === 0x46) {
        eof = i;
        break;
      }
    }
    if (eof < 0) {
      finding.confidence = 'low';
      finding.reasons = ['%PDF- magic and version matched', 'no %%EOF marker in the last 2048 bytes'];
      return finding;
    }
    finding.confidence = 'high';
    finding.length = tailStart + eof + 5 - finding.offset;
    finding.reasons = ['%PDF- magic and version matched', '%%EOF marker found at the end'];
    return finding;
  },
};

// ------------------------------------------------------------------ SQLite

const SQLITE_MAGIC = Uint8Array.from('SQLite format 3\0', (c) => c.charCodeAt(0));
const SQLITE_FIELDS: FieldRange[] = [
  { name: 'magic', offset: 0, size: 16 },
  { name: 'page size', offset: 16, size: 2 },
  { name: 'write version', offset: 18, size: 1 },
  { name: 'read version', offset: 19, size: 1 },
  { name: 'reserved space', offset: 20, size: 1 },
  { name: 'page count', offset: 28, size: 4 },
  { name: 'schema cookie', offset: 40, size: 4 },
  { name: 'text encoding', offset: 56, size: 4 },
  { name: 'application id', offset: 68, size: 4 },
  { name: 'version valid for', offset: 92, size: 4 },
];

export const sqliteSignature: Signature = {
  id: 'sqlite',
  magic: SQLITE_MAGIC,
  magicOffset: 0,
  headerBytes: 100,
  fields: () => SQLITE_FIELDS,
  validate(header, offset, fileLength) {
    if (!startsWith(header, SQLITE_MAGIC)) return null;
    if (header.length < 100) return makeFinding(offset, 'SQLite database', 'low', ['SQLite magic matched', 'truncated: database header is incomplete'], {});
    const rawPage = u16be(header, 16);
    const pageSize = rawPage === 1 ? 65536 : rawPage;
    const writeVer = header[18]!;
    const readVer = header[19]!;
    const reserved = header[20]!;
    const encoding = u32be(header, 56);
    const pageCount = u32be(header, 28);
    const meta: Record<string, string | number> = {
      pageSize,
      writeVersion: writeVer,
      readVersion: readVer,
      encoding: encoding === 1 ? 'UTF-8' : encoding === 2 ? 'UTF-16 LE' : encoding === 3 ? 'UTF-16 BE' : encoding,
      pageCount,
    };
    if (pageSize < 512 || pageSize > 65536 || (pageSize & (pageSize - 1)) !== 0) return null;
    if (writeVer < 1 || writeVer > 2 || readVer < 1 || readVer > 2 || reserved !== 0) return null;
    if (encoding < 1 || encoding > 3) return null;
    const total = pageCount > 0 ? pageCount * pageSize : 0;
    if (total > 0 && offset + total > fileLength) {
      return makeFinding(offset, 'SQLite database', 'medium', ['SQLite magic matched', 'header fields are consistent', `truncated: ${pageCount} pages of ${pageSize} bytes exceed the file`], meta);
    }
    return makeFinding(offset, 'SQLite database', 'high', ['SQLite magic matched', 'page size and header versions are consistent', 'page count fits the file'], meta, total > 0 ? total : undefined);
  },
};

// ------------------------------------------------------------------ DER certificates

const DER_MAGIC = Uint8Array.of(0x30, 0x82);
const DER_FIELDS: FieldRange[] = [
  { name: 'SEQUENCE tag', offset: 0, size: 1 },
  { name: 'length', offset: 1, size: 3 },
];
const DER_OIDS: Array<{ name: string; seq: number[] }> = [
  { name: 'RSA', seq: [0x06, 0x09, 0x2a, 0x86, 0x48, 0x86, 0xf7, 0x0d, 0x01, 0x01, 0x01] },
  { name: 'ECDSA', seq: [0x06, 0x07, 0x2a, 0x86, 0x48, 0xce, 0x3d, 0x02, 0x01] },
  { name: 'Ed25519', seq: [0x06, 0x03, 0x2b, 0x65, 0x70] },
];

export const derCertificateSignature: Signature = {
  id: 'der-cert',
  magic: DER_MAGIC,
  magicOffset: 0,
  headerBytes: 1024,
  fields: () => DER_FIELDS,
  validate(header, offset, fileLength) {
    if (!startsWith(header, DER_MAGIC)) return null;
    if (header.length < 4) return makeFinding(offset, 'DER certificate', 'low', ['DER SEQUENCE magic matched', 'truncated: length field is incomplete'], {});
    const seqLen = u16be(header, 2);
    const total = 4 + seqLen;
    const meta: Record<string, string | number> = { derLength: seqLen, totalLength: total };
    if (seqLen < 32) return null;
    const oid = DER_OIDS.find((o) => findSeq(header, o.seq, Math.min(header.length, 1024)) >= 0);
    if (!oid) return null;
    meta.algorithm = oid.name;
    if (offset + total > fileLength) {
      return makeFinding(offset, 'DER certificate', 'medium', ['DER SEQUENCE magic matched', `X.509 ${oid.name} algorithm OID found`, 'truncated: sequence extends past end of file'], meta);
    }
    return makeFinding(offset, 'DER certificate', 'high', ['DER SEQUENCE magic matched', `X.509 ${oid.name} algorithm OID found`, 'declared sequence length fits the file'], meta, total);
  },
};

// ------------------------------------------------------------------ tar

const TAR_MAGIC = Uint8Array.from('ustar', (c) => c.charCodeAt(0));
const TAR_FIELDS: FieldRange[] = [
  { name: 'name', offset: 0, size: 100 },
  { name: 'mode', offset: 100, size: 8 },
  { name: 'uid', offset: 108, size: 8 },
  { name: 'gid', offset: 116, size: 8 },
  { name: 'size', offset: 124, size: 12 },
  { name: 'mtime', offset: 136, size: 12 },
  { name: 'checksum', offset: 148, size: 8 },
  { name: 'type flag', offset: 156, size: 1 },
  { name: 'link name', offset: 157, size: 100 },
  { name: 'magic', offset: 257, size: 6 },
  { name: 'version', offset: 263, size: 2 },
  { name: 'user name', offset: 265, size: 32 },
  { name: 'group name', offset: 297, size: 32 },
];

function octal(header: Uint8Array, start: number, len: number): number | undefined {
  let s = '';
  for (let i = 0; i < len; i++) {
    const c = header[start + i]!;
    if (c === 0 || c === 0x20) {
      if (s) break;
      continue;
    }
    if (c < 0x30 || c > 0x37) return undefined;
    s += String.fromCharCode(c);
  }
  if (!s) return undefined;
  if (s.length > 12) return undefined;
  return parseInt(s, 8);
}

export const tarSignature: Signature = {
  id: 'tar',
  magic: TAR_MAGIC,
  magicOffset: 257,
  headerBytes: 512,
  fields: () => TAR_FIELDS,
  validate(header, offset, fileLength) {
    if (header.length < 262 || !startsWith(header, TAR_MAGIC, 257)) return null;
    const name = ascii(header, 0, 100).trim();
    if (header.length < 512) {
      return makeFinding(offset, 'tar archive entry', 'low', ['tar ustar magic matched', 'truncated: 512-byte tar header is incomplete'], { name });
    }
    const size = octal(header, 124, 12);
    const stored = octal(header, 148, 8);
    if (stored === undefined) return null;
    let sum = 0;
    for (let i = 0; i < 512; i++) sum += i >= 148 && i < 156 ? 0x20 : header[i]!;
    const meta: Record<string, string | number> = { name, size: size ?? 0 };
    if (sum !== stored) {
      return makeFinding(offset, 'tar archive entry', 'low', ['tar ustar magic matched', `header checksum mismatch (stored ${stored}, computed ${sum})`], meta);
    }
    const mode = octal(header, 100, 8);
    const uid = octal(header, 108, 8);
    const gid = octal(header, 116, 8);
    const mtime = octal(header, 136, 12);
    Object.assign(meta, {
      mode: mode ?? 0,
      uid: uid ?? 0,
      gid: gid ?? 0,
      mtime: mtime ?? 0,
      typeFlag: String.fromCharCode(header[156] || 0x30),
      version: ascii(header, 263, 265),
    });
    const total = size !== undefined && size >= 0 ? 512 + Math.ceil(size / 512) * 512 : 512;
    if (offset + total > fileLength) {
      return makeFinding(offset, 'tar archive entry', 'medium', ['tar ustar magic and header checksum ok', 'truncated: entry data extends past end of file'], meta);
    }
    return makeFinding(offset, 'tar archive entry', 'high', ['tar ustar magic and header checksum ok', 'entry fits the file'], meta, total);
  },
};
