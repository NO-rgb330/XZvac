import type { ByteSource } from '../source';
import { hex32, makeFinding, u16le, u32le, type FieldRange, type Finding, type Signature, type VerifyContext } from './types';

const MAGIC = Uint8Array.of(0x50, 0x4b, 0x03, 0x04);
const EOCD = 0x06054b50;
const CENTRAL = 0x02014b50;

function decodeName(bytes: Uint8Array, flags: number): string {
  try {
    return new TextDecoder(flags & 0x800 ? 'utf-8' : 'latin1').decode(bytes);
  } catch {
    return '';
  }
}

function fieldsFor(header: Uint8Array): FieldRange[] {
  const out: FieldRange[] = [
    { name: 'local header signature', offset: 0, size: 4 },
    { name: 'version needed', offset: 4, size: 2 },
    { name: 'flags', offset: 6, size: 2 },
    { name: 'compression method', offset: 8, size: 2 },
    { name: 'mod time', offset: 10, size: 2 },
    { name: 'mod date', offset: 12, size: 2 },
    { name: 'crc32', offset: 14, size: 4 },
    { name: 'compressed size', offset: 18, size: 4 },
    { name: 'uncompressed size', offset: 22, size: 4 },
    { name: 'name length', offset: 26, size: 2 },
    { name: 'extra length', offset: 28, size: 2 },
  ];
  if (header.length >= 30) {
    const n = u16le(header, 26);
    if (n > 0) out.push({ name: 'name', offset: 30, size: n });
  }
  return out;
}

export const zipSignature: Signature = {
  id: 'zip',
  magic: MAGIC,
  magicOffset: 0,
  headerBytes: 128,
  fields: fieldsFor,
  validate(header, offset, fileLength) {
    if (header.length < 4 || !MAGIC.every((b, i) => header[i] === b)) return null;
    if (header.length < 30) {
      return makeFinding(offset, 'ZIP archive', 'low', ['local header magic matched', 'truncated: local file header is incomplete'], {});
    }
    const flags = u16le(header, 6);
    const method = u16le(header, 8);
    const crc = u32le(header, 14);
    const csize = u32le(header, 18);
    const usize = u32le(header, 22);
    const nameLen = u16le(header, 26);
    const extraLen = u16le(header, 28);
    if (nameLen === 0 || nameLen > 4096 || extraLen > 65535) return null;
    const remain = fileLength - offset;
    const meta: Record<string, string | number> = {
      flags: `0x${flags.toString(16)}`,
      method,
      crc32: hex32(crc),
      compressedSize: csize,
      uncompressedSize: usize,
      nameLength: nameLen,
    };
    if (header.length >= 30 + nameLen) meta.name = decodeName(header.subarray(30, 30 + nameLen), flags);
    if (30 + nameLen + extraLen > remain) {
      return makeFinding(offset, 'ZIP archive', 'medium', ['local file header magic matched', 'plausible name length', 'truncated: local header and name extend past end of file'], meta);
    }
    return makeFinding(offset, 'ZIP archive', 'high', ['local file header magic matched', 'plausible name length', 'header fits inside the file'], meta);
  },
  async verifyData(source: ByteSource, finding: Finding, _header, ctx?: VerifyContext): Promise<Finding | null> {
    if (ctx?.cancelled?.()) return null;
    const len = source.length;
    const tailStart = Math.max(0, len - 65557);
    const tail = await source.read(tailStart, len);
    if (tail.length < 22) return lowEnd(finding);
    let eocdRel = -1;
    for (let i = tail.length - 22; i >= 0; i--) {
      if (tail[i] !== 0x50 || tail[i + 1] !== 0x4b || tail[i + 2] !== 0x05 || tail[i + 3] !== 0x06) continue;
      if (u32le(tail, i) !== EOCD) continue;
      const commentLen = u16le(tail, i + 20);
      if (i + 22 + commentLen === tail.length) {
        eocdRel = i;
        break;
      }
    }
    if (eocdRel < 0) return lowEnd(finding);
    const entries = u16le(tail, eocdRel + 10);
    const cdSize = u32le(tail, eocdRel + 12);
    const cdOffset = u32le(tail, eocdRel + 16);
    const commentLen = u16le(tail, eocdRel + 20);
    if (entries < 1 || cdSize < 46 || finding.offset + cdOffset + cdSize > len) return null;
    if (cdSize > 16 * 1024 * 1024) return lowEnd(finding);
    const local = await source.read(finding.offset, Math.min(len, finding.offset + 30));
    if (local.length < 30) return null;
    const localNameLen = u16le(local, 26);
    const localFlags = u16le(local, 6);
    if (localNameLen === 0 || localNameLen > 4096) return null;
    const localName = decodeName(await source.read(finding.offset + 30, finding.offset + 30 + localNameLen), localFlags);
    const cd = await source.read(finding.offset + cdOffset, finding.offset + cdOffset + cdSize);
    let pos = 0;
    let firstLocalName: string | undefined;
    let match: { name: string; flags: number; method: number; crc: number; csize: number; usize: number } | undefined;
    for (let i = 0; i < entries && pos + 46 <= cd.length; i++) {
      if (u32le(cd, pos) !== CENTRAL) return lowEnd(finding);
      const flags = u16le(cd, pos + 8);
      const method = u16le(cd, pos + 10);
      const crc = u32le(cd, pos + 16);
      const csize = u32le(cd, pos + 20);
      const usize = u32le(cd, pos + 24);
      const nlen = u16le(cd, pos + 28);
      const elen = u16le(cd, pos + 30);
      const clen = u16le(cd, pos + 32);
      const localOffset = u32le(cd, pos + 42);
      if (pos + 46 + nlen + elen + clen > cd.length) return lowEnd(finding);
      const name = decodeName(cd.subarray(pos + 46, pos + 46 + nlen), flags);
      if (localOffset === 0 && firstLocalName === undefined) {
        firstLocalName = name;
        match = { name, flags, method, crc, csize, usize };
      }
      pos += 46 + nlen + elen + clen;
    }
    if (!match || firstLocalName !== localName) return null;
    const eocdAbs = tailStart + eocdRel;
    const archiveEnd = eocdAbs + 22 + commentLen;
    if (archiveEnd > len) return null;
    finding.length = archiveEnd - finding.offset;
    finding.confidence = 'high';
    finding.reasons = ['local header, central directory and end record agree', `entries: ${entries}`];
    finding.meta = {
      ...finding.meta,
      entries,
      name: match.name,
      method: match.method,
      crc32: hex32(match.crc),
      compressedSize: match.csize,
      uncompressedSize: match.usize,
    };
    finding.fields = (finding.fields ?? []).concat({
      name: 'end of central directory',
      offset: eocdAbs - finding.offset,
      size: 22 + commentLen,
    });
    return finding;
  },
};

function lowEnd(finding: Finding): Finding {
  finding.confidence = 'low';
  finding.reasons = [...finding.reasons, 'no matching ZIP end record found'];
  return finding;
}
