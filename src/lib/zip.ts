import { crc32 } from './crc32';
import { validName } from '../vfs/names';

/** ZIP writer (store + deflate-raw, data descriptors, ZIP64) and a strict reader. */

export interface ZipInput {
  name: string;
  file: Blob;
  method?: 0 | 8;
  date?: Date;
}

export type ZipSink = (chunk: Uint8Array) => void | Promise<void>;

export interface ZipEntryInfo {
  name: string;
  method: 0 | 8;
  crc: number;
  compressedSize: number;
  uncompressedSize: number;
  offset: number;
  zip64: boolean;
}

const enc = new TextEncoder();
const U32_MAX = 0xffffffff;
const U16_MAX = 0xffff;
const SIG_LOCAL = 0x04034b50;
const SIG_DESC = 0x08074b50;
const SIG_CENTRAL = 0x02014b50;
const SIG_EOCD = 0x06054b50;
const SIG_Z64_EOCD = 0x06064b50;
const SIG_Z64_LOC = 0x07064b50;
const FLAGS = 0x0808; // UTF-8 names + data descriptor

function dosDateTime(d: Date): { time: number; date: number } {
  const year = Math.max(1980, d.getFullYear());
  const time = (d.getHours() << 11) | (d.getMinutes() << 5) | Math.floor(d.getSeconds() / 2);
  const date = ((year - 1980) << 9) | ((d.getMonth() + 1) << 5) | d.getDate();
  return { time, date };
}

function needsZip64(n: number): boolean {
  return n >= U32_MAX;
}

/** Write a ZIP archive, streaming to `sink` in order. Peak memory stays at one chunk. */
export async function writeZip(
  entries: ZipInput[],
  sink: ZipSink,
  opts: { onProgress?: (done: number, total: number) => void; signal?: AbortSignal } = {},
): Promise<ZipEntryInfo[]> {
  let offset = 0;
  const emit = async (b: Uint8Array): Promise<void> => {
    opts.signal?.throwIfAborted();
    await sink(b);
    offset += b.length;
  };
  const totalBytes = entries.reduce((n, e) => n + e.file.size, 0);
  let doneBytes = 0;
  const infos: ZipEntryInfo[] = [];

  for (const entry of entries) {
    const nameBytes = enc.encode(entry.name);
    const method = entry.method ?? 0;
    const d = entry.date ?? new Date();
    const dt = dosDateTime(d);
    const localZip64 = needsZip64(entry.file.size) || needsZip64(offset);
    const extraLen = localZip64 ? 20 : 0;

    const lh = new Uint8Array(30 + nameBytes.length + extraLen);
    const lv = new DataView(lh.buffer);
    lv.setUint32(0, SIG_LOCAL, true);
    lv.setUint16(4, localZip64 ? 45 : 20, true);
    lv.setUint16(6, FLAGS, true);
    lv.setUint16(8, method, true);
    lv.setUint16(10, dt.time, true);
    lv.setUint16(12, dt.date, true);
    lv.setUint32(14, 0, true); // crc follows in the data descriptor
    lv.setUint32(18, localZip64 ? U32_MAX : 0, true);
    lv.setUint32(22, localZip64 ? U32_MAX : 0, true);
    lv.setUint16(26, nameBytes.length, true);
    lv.setUint16(28, extraLen, true);
    lh.set(nameBytes, 30);
    if (localZip64) {
      const ex = 30 + nameBytes.length;
      lv.setUint16(ex, 0x0001, true);
      lv.setUint16(ex + 2, 16, true);
      lv.setBigUint64(ex + 4, 0n, true); // uncompressed placeholder
      lv.setBigUint64(ex + 12, 0n, true); // compressed placeholder
    }
    const startOffset = offset;
    await emit(lh);

    let crc = 0;
    let usize = 0;
    let csize = 0;
    const src = entry.file.stream().getReader();
    if (method === 8) {
      const cs = new CompressionStream('deflate-raw');
      const cw = cs.writable.getWriter();
      const cr = cs.readable.getReader();
      const pump = (async () => {
        for (;;) {
          const { done, value } = await src.read();
          if (done) break;
          if (!value) continue;
          crc = crc32(value, crc);
          usize += value.length;
          doneBytes += value.length;
          await cw.write(value);
        }
        await cw.close();
      })();
      const drain = (async () => {
        for (;;) {
          const { done, value } = await cr.read();
          if (done) break;
          if (!value) continue;
          csize += value.length;
          await emit(value);
        }
      })();
      await Promise.all([pump, drain]);
    } else {
      for (;;) {
        const { done, value } = await src.read();
        if (done) break;
        if (!value) continue;
        crc = crc32(value, crc);
        usize += value.length;
        csize += value.length;
        doneBytes += value.length;
        await emit(value);
      }
    }
    opts.signal?.throwIfAborted();

    const big = localZip64 || needsZip64(csize) || needsZip64(usize);
    const descSize = big ? 24 : 16;
    const desc = new Uint8Array(descSize);
    const dv = new DataView(desc.buffer);
    dv.setUint32(0, SIG_DESC, true);
    dv.setUint32(4, crc >>> 0, true);
    if (big) {
      dv.setBigUint64(8, BigInt(csize), true);
      dv.setBigUint64(16, BigInt(usize), true);
    } else {
      dv.setUint32(8, csize, true);
      dv.setUint32(12, usize, true);
    }
    await emit(desc);
    infos.push({ name: entry.name, method, crc: crc >>> 0, compressedSize: csize, uncompressedSize: usize, offset: startOffset, zip64: big });
    opts.onProgress?.(doneBytes, totalBytes);
  }

  // Central directory
  const cdStart = offset;
  for (let i = 0; i < entries.length; i++) {
    const entry = entries[i]!;
    const info = infos[i]!;
    const nameBytes = enc.encode(entry.name);
    const dt = dosDateTime(entry.date ?? new Date());
    const zip64 =
      info.zip64 || needsZip64(info.uncompressedSize) || needsZip64(info.compressedSize) || needsZip64(info.offset);
    const extra: number[] = [];
    const push64 = (v: number) => {
      const b = new Uint8Array(8);
      new DataView(b.buffer).setBigUint64(0, BigInt(v), true);
      extra.push(...b);
    };
    if (zip64) {
      if (needsZip64(info.uncompressedSize)) push64(info.uncompressedSize);
      if (needsZip64(info.compressedSize)) push64(info.compressedSize);
      if (needsZip64(info.offset)) push64(info.offset);
    }
    const extraLenCd = zip64 ? 4 + extra.length : 0;
    const c = new Uint8Array(46 + nameBytes.length + extraLenCd);
    const v = new DataView(c.buffer);
    v.setUint32(0, SIG_CENTRAL, true);
    v.setUint16(4, zip64 ? 45 : 20, true); // version made by
    v.setUint16(6, zip64 ? 45 : 20, true); // version needed
    v.setUint16(8, FLAGS, true);
    v.setUint16(10, info.method, true);
    v.setUint16(12, dt.time, true);
    v.setUint16(14, dt.date, true);
    v.setUint32(16, info.crc >>> 0, true);
    v.setUint32(20, needsZip64(info.compressedSize) ? U32_MAX : info.compressedSize, true);
    v.setUint32(24, needsZip64(info.uncompressedSize) ? U32_MAX : info.uncompressedSize, true);
    v.setUint16(28, nameBytes.length, true);
    v.setUint16(30, extraLenCd, true);
    v.setUint16(32, 0, true);
    v.setUint16(34, 0, true);
    v.setUint16(36, 0, true);
    v.setUint32(38, 0, true);
    v.setUint32(42, needsZip64(info.offset) ? U32_MAX : info.offset, true);
    c.set(nameBytes, 46);
    if (zip64) {
      v.setUint16(46 + nameBytes.length, 0x0001, true);
      v.setUint16(46 + nameBytes.length + 2, extra.length, true);
      c.set(extra, 46 + nameBytes.length + 4);
    }
    await emit(c);
  }
  const cdSize = offset - cdStart;
  const count = entries.length;
  const needZ64 = count >= U16_MAX || needsZip64(cdSize) || needsZip64(cdStart);
  if (needZ64) {
    const z = new Uint8Array(56);
    const v = new DataView(z.buffer);
    v.setUint32(0, SIG_Z64_EOCD, true);
    v.setBigUint64(4, 44n, true);
    v.setUint16(12, 45, true);
    v.setUint16(14, 45, true);
    v.setUint32(16, 0, true);
    v.setUint32(20, 0, true);
    v.setBigUint64(24, BigInt(count), true);
    v.setBigUint64(32, BigInt(count), true);
    v.setBigUint64(40, BigInt(cdSize), true);
    v.setBigUint64(48, BigInt(cdStart), true);
    const z64Offset = offset;
    await emit(z);
    const loc = new Uint8Array(20);
    const lv = new DataView(loc.buffer);
    lv.setUint32(0, SIG_Z64_LOC, true);
    lv.setUint32(4, 0, true);
    lv.setBigUint64(8, BigInt(z64Offset), true);
    lv.setUint32(16, 1, true);
    await emit(loc);
  }
  const eocd = new Uint8Array(22);
  const ev = new DataView(eocd.buffer);
  ev.setUint32(0, SIG_EOCD, true);
  ev.setUint16(4, 0, true);
  ev.setUint16(6, 0, true);
  ev.setUint16(8, count >= U16_MAX ? U16_MAX : count, true);
  ev.setUint16(10, count >= U16_MAX ? U16_MAX : count, true);
  ev.setUint32(12, needsZip64(cdSize) ? U32_MAX : cdSize, true);
  ev.setUint32(16, needsZip64(cdStart) ? U32_MAX : cdStart, true);
  ev.setUint16(20, 0, true);
  await emit(eocd);
  return infos;
}

/** Pick store for already-compressed media, deflate for text-like files. */
export function methodFor(name: string, mime = ''): 0 | 8 {
  const ext = name.slice(name.lastIndexOf('.') + 1).toLowerCase();
  if (/^(png|jpe?g|gif|webp|avif|heic|mp4|m4v|webm|mkv|mov|avi|mp3|wav|ogg|flac|m4a|aac|zip|gz|xz|7z|br|pdf|woff2?|sqlite)$/.test(ext)) return 0;
  if (mime.startsWith('video/') || mime.startsWith('audio/') || mime.startsWith('image/')) return 0;
  return 8;
}

/** Unsafe entry names are rejected: no absolute paths, no drive letters, no "..", no control chars. */
export function safeEntry(name: string): string[] | null {
  if (name.includes('\0')) return null;
  const parts = name.replaceAll('\\', '/').split('/').filter(Boolean);
  return parts.length > 0 && parts.every(validName) ? parts : null;
}

// ------------------------------------------------------------------------- reader

export interface ZipEntry {
  name: string;
  method: number;
  flags: number;
  crc: number;
  compressedSize: number;
  uncompressedSize: number;
  localOffset: number;
  isDir: boolean;
}

export class ZipError extends Error {
  override readonly name = 'ZipError';
}

async function sliceView(file: Blob, offset: number, length: number): Promise<DataView> {
  if (offset < 0 || length < 0 || offset + length > file.size) throw new ZipError('The archive is truncated or damaged.');
  const buf = await file.slice(offset, offset + length).arrayBuffer();
  return new DataView(buf);
}

export async function readZipDirectory(file: Blob): Promise<ZipEntry[]> {
  if (file.size < 22) throw new ZipError("That doesn't look like a ZIP file.");
  const tailLen = Math.min(file.size, 65557);
  const tail = new Uint8Array(await file.slice(file.size - tailLen).arrayBuffer());
  const tv = new DataView(tail.buffer);
  let eocdAt = -1;
  for (let i = tail.length - 22; i >= 0; i--) {
    if (tv.getUint32(i, true) === SIG_EOCD) {
      eocdAt = i;
      break;
    }
  }
  if (eocdAt < 0) throw new ZipError("That doesn't look like a ZIP file (no end record found).");
  let count = tv.getUint16(eocdAt + 10, true);
  let cdSize = tv.getUint32(eocdAt + 12, true);
  let cdOffset = tv.getUint32(eocdAt + 16, true);
  const eocdAbs = file.size - tailLen + eocdAt;

  if (count === U16_MAX || cdSize === U32_MAX || cdOffset === U32_MAX) {
    const locAt = eocdAbs - 20;
    if (locAt < 0) throw new ZipError('The ZIP64 locator is missing.');
    const loc = await sliceView(file, locAt, 20);
    if (loc.getUint32(0, true) !== SIG_Z64_LOC) throw new ZipError('The ZIP64 locator is damaged.');
    const z64At = Number(loc.getBigUint64(8, true));
    const z = await sliceView(file, z64At, 56);
    if (z.getUint32(0, true) !== SIG_Z64_EOCD) throw new ZipError('The ZIP64 end record is damaged.');
    count = Number(z.getBigUint64(32, true));
    cdSize = Number(z.getBigUint64(40, true));
    cdOffset = Number(z.getBigUint64(48, true));
  }
  if (count > 1_000_000) throw new ZipError('The archive claims too many entries.');
  if (cdOffset + cdSize > file.size) throw new ZipError('The central directory is outside the file.');
  const cd = new Uint8Array(await file.slice(cdOffset, cdOffset + cdSize).arrayBuffer());
  const v = new DataView(cd.buffer);
  const entries: ZipEntry[] = [];
  let p = 0;
  for (let i = 0; i < count; i++) {
    if (p + 46 > cd.length || v.getUint32(p, true) !== SIG_CENTRAL) throw new ZipError('The central directory is damaged.');
    const flags = v.getUint16(p + 8, true);
    const method = v.getUint16(p + 10, true);
    const crc = v.getUint32(p + 16, true);
    let csize = v.getUint32(p + 20, true);
    let usize = v.getUint32(p + 24, true);
    const nameLen = v.getUint16(p + 28, true);
    const extraLen = v.getUint16(p + 30, true);
    const commentLen = v.getUint16(p + 32, true);
    let localOffset = v.getUint32(p + 42, true);
    if (p + 46 + nameLen + extraLen + commentLen > cd.length) throw new ZipError('The central directory is damaged.');
    const name = new TextDecoder('utf-8').decode(cd.subarray(p + 46, p + 46 + nameLen));
    // ZIP64 extra field
    let ep = p + 46 + nameLen;
    const eEnd = ep + extraLen;
    while (ep + 4 <= eEnd) {
      const id = v.getUint16(ep, true);
      const sz = v.getUint16(ep + 2, true);
      ep += 4;
      if (ep + sz > eEnd) break;
      if (id === 0x0001) {
        let q = ep;
        const next64 = (): number | undefined => {
          if (q + 8 > ep + sz) return undefined;
          const val = Number(v.getBigUint64(q, true));
          q += 8;
          return val;
        };
        if (usize === U32_MAX) usize = next64() ?? usize;
        if (csize === U32_MAX) csize = next64() ?? csize;
        if (localOffset === U32_MAX) localOffset = next64() ?? localOffset;
      }
      ep += sz;
    }
    if ((flags & 1) === 1) throw new ZipError(`'${name}' is encrypted; XZvac cannot open encrypted ZIP files.`);
    entries.push({ name, method, flags, crc, compressedSize: csize, uncompressedSize: usize, localOffset, isDir: name.endsWith('/') || name.endsWith('\\') });
    p += 46 + nameLen + extraLen + commentLen;
  }
  return entries;
}

async function entryDataStart(file: Blob, entry: ZipEntry): Promise<number> {
  const lv = await sliceView(file, entry.localOffset, 30);
  if (lv.getUint32(0, true) !== SIG_LOCAL) throw new ZipError(`The header for '${entry.name}' is damaged.`);
  const nameLen = lv.getUint16(26, true);
  const extraLen = lv.getUint16(28, true);
  const start = entry.localOffset + 30 + nameLen + extraLen;
  if (start + entry.compressedSize > file.size) throw new ZipError(`'${entry.name}' is truncated.`);
  return start;
}

/** Read one entry fully. Refuses to inflate past `limit` bytes or past the declared size. */
export async function readZipEntry(file: Blob, entry: ZipEntry, limit = 256 * 1024 * 1024): Promise<Uint8Array> {
  if (entry.method !== 0 && entry.method !== 8) throw new ZipError(`'${entry.name}' uses an unsupported compression method (${entry.method}).`);
  if (entry.uncompressedSize > limit) throw new ZipError(`'${entry.name}' is too large to unpack (${entry.uncompressedSize} bytes declared).`);
  const start = await entryDataStart(file, entry);
  const data = file.slice(start, start + entry.compressedSize);
  const chunks: Uint8Array[] = [];
  let total = 0;
  const consume = async (stream: ReadableStream<Uint8Array>): Promise<void> => {
    const reader = stream.getReader();
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      if (!value) continue;
      total += value.length;
      if (total > entry.uncompressedSize) {
        try {
          await reader.cancel();
        } catch {
          /* ignore */
        }
        throw new ZipError(`'${entry.name}' is larger than its header says. The archive may be a zip bomb.`);
      }
      chunks.push(value);
    }
  };
  if (entry.method === 8) {
    await consume(data.stream().pipeThrough(new DecompressionStream('deflate-raw')));
  } else {
    await consume(data.stream());
  }
  if (total !== entry.uncompressedSize) throw new ZipError(`'${entry.name}' is truncated.`);
  const out = new Uint8Array(total);
  let o = 0;
  for (const c of chunks) {
    out.set(c, o);
    o += c.length;
  }
  if ((crc32(out) >>> 0) !== (entry.crc >>> 0)) throw new ZipError(`'${entry.name}' failed its checksum. The backup may be damaged.`);
  return out;
}
