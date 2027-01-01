/**
 * Read-only SquashFS 4 listing: superblock, metadata blocks (uncompressed, gzip,
 * LZ4 raw, and DecompressionStream formats where the browser supports them),
 * inode table and directory table. No mounting or unpacking.
 */
import type { ByteSource } from './source';
import { u16le, u32le, u64le, metaNumber } from './signatures/types';

const COMPRESSORS = ['', 'gzip', 'lzma', 'lzo', 'xz', 'lz4', 'zstd'];
const INODE_NAMES = ['', 'dir', 'file', 'symlink', 'block device', 'char device', 'fifo', 'socket'];
const MAX_METADATA = 8192;
const MAX_DIR_BYTES = 4 * 1024 * 1024;
const MAX_TARGET = 4096;
const MAX_DEPTH = 64;

export interface SquashEntry {
  path: string;
  type: 'dir' | 'file' | 'symlink' | 'other';
  typeName: string;
  size: number;
  inode: number;
  mode: number;
  mtime: number;
  target?: string;
  /** Internal inode reference string (block offset << 16 | offset), used by extraction. */
  ref?: string;
}

export interface SquashListing {
  compressor: string;
  version: string;
  blockSize: number;
  inodeCount: number;
  entries: SquashEntry[];
  truncated: boolean;
}

export interface SquashListOptions {
  maxEntries?: number;
  cancelled?: () => boolean;
  onProgress?: (entries: number) => void;
}

function num64(v: bigint, what: string): number {
  if (v > BigInt(Number.MAX_SAFE_INTEGER)) throw new Error(`SquashFS ${what} is too large.`);
  return Number(v);
}

function concatChunks(chunks: Uint8Array[]): Uint8Array {
  let total = 0;
  for (const c of chunks) total += c.length;
  const out = new Uint8Array(total);
  let at = 0;
  for (const c of chunks) {
    out.set(c, at);
    at += c.length;
  }
  return out;
}

async function streamDecompress(data: Uint8Array, format: string): Promise<Uint8Array> {
  const stream = new Blob([data as unknown as BlobPart]).stream().pipeThrough(
    new DecompressionStream(format as unknown as CompressionFormat),
  );
  const reader = stream.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      if (!value) continue;
      total += value.length;
      if (total > MAX_DIR_BYTES) throw new Error('SquashFS metadata expands past the listing limit.');
      chunks.push(value);
    }
  } finally {
    reader.releaseLock();
  }
  return concatChunks(chunks);
}

function lz4Block(data: Uint8Array, maxOut = MAX_DIR_BYTES): Uint8Array {
  const out: number[] = [];
  let i = 0;
  const readLen = (base: number): number => {
    let len = base;
    if (base === 15) {
      for (;;) {
        if (i >= data.length) throw new Error('SquashFS LZ4 block is truncated.');
        const b = data[i++]!;
        len += b;
        if (b !== 255) break;
      }
    }
    return len;
  };
  while (i < data.length) {
    const token = data[i++]!;
    const litLen = readLen(token >> 4);
    if (i + litLen > data.length) throw new Error('SquashFS LZ4 literals are truncated.');
    for (let k = 0; k < litLen; k++) out.push(data[i++]!);
    if (out.length > maxOut) throw new Error('SquashFS metadata block is too large.');
    if (i >= data.length) break;
    if (i + 2 > data.length) throw new Error('SquashFS LZ4 match offset is truncated.');
    const offset = data[i]! | (data[i + 1]! << 8);
    i += 2;
    if (offset === 0 || offset > out.length) throw new Error('SquashFS LZ4 match offset is invalid.');
    const matchLen = readLen((token & 0x0f) + 4);
    for (let k = 0; k < matchLen; k++) {
      if (out.length >= maxOut) throw new Error('SquashFS metadata block is too large.');
      out.push(out[out.length - offset]!);
    }
  }
  return Uint8Array.from(out);
}

async function decompressMetadata(data: Uint8Array, compressor: string): Promise<Uint8Array> {
  if (compressor === 'gzip') {
    try {
      return await streamDecompress(data, 'deflate');
    } catch {
      try {
        return await streamDecompress(data, 'deflate-raw');
      } catch {
        throw new Error('SquashFS gzip metadata block could not be decompressed.');
      }
    }
  }
  if (compressor === 'lz4') return lz4Block(data);
  if (compressor === 'xz' || compressor === 'zstd') {
    try {
      return await streamDecompress(data, compressor);
    } catch {
      throw new Error(`SquashFS metadata uses ${compressor} compression, which this browser cannot decompress for listing.`);
    }
  }
  throw new Error(`SquashFS metadata uses ${compressor} compression, which is not supported for listing.`);
}

interface MetaBlock {
  data: Uint8Array;
  storedSize: number;
}

class MetaReader {
  private readonly cache = new Map<number, MetaBlock>();
  private blockReads = 0;

  constructor(
    private readonly source: ByteSource,
    private readonly sectionStart: number,
    private readonly compressor: string,
  ) {}

  private async block(relOffset: number): Promise<MetaBlock> {
    const hit = this.cache.get(relOffset);
    if (hit) return hit;
    if (++this.blockReads > 128) throw new Error('SquashFS metadata chain is too long.');
    const abs = this.sectionStart + relOffset;
    if (relOffset < 0 || abs + 2 > this.source.length) throw new Error('SquashFS metadata block is outside the file.');
    const header = await this.source.read(abs, abs + 2);
    if (header.length < 2) throw new Error('SquashFS metadata header is truncated.');
    const raw = u16le(header, 0);
    const storedSize = raw & 0x7fff;
    if (storedSize <= 0 || storedSize > MAX_METADATA) throw new Error('SquashFS metadata block size is invalid.');
    if (abs + 2 + storedSize > this.source.length) throw new Error('SquashFS metadata block is truncated.');
    const stored = await this.source.read(abs + 2, abs + 2 + storedSize);
    const data = raw & 0x8000 ? stored : await decompressMetadata(stored, this.compressor);
    if (data.length > MAX_METADATA * 2) throw new Error('SquashFS metadata block expands too large.');
    const result = { data, storedSize };
    this.cache.set(relOffset, result);
    return result;
  }

  async read(relOffset: number, offsetInBlock: number, length: number): Promise<Uint8Array> {
    if (length < 0 || length > MAX_DIR_BYTES) throw new Error('SquashFS metadata read is too large.');
    const out = new Uint8Array(length);
    let blockOff = relOffset;
    let within = offsetInBlock;
    let at = 0;
    let guard = 0;
    while (at < length) {
      if (++guard > 256) throw new Error('SquashFS metadata crosses too many blocks.');
      const blk = await this.block(blockOff);
      if (within > blk.data.length) throw new Error('SquashFS metadata offset is out of range.');
      const take = Math.min(length - at, blk.data.length - within);
      if (take > 0) {
        out.set(blk.data.subarray(within, within + take), at);
        at += take;
      }
      if (at < length) {
        blockOff += 2 + blk.storedSize;
        within = 0;
      }
    }
    return out;
  }
}

interface InodeInfo {
  type: number;
  mode: number;
  mtime: number;
  inode: number;
  fileSize: number;
  dirBlockStart: number;
  dirBlockOffset: number;
  target: string;
  blocksStart: number;
  fragmentIndex: number;
  fragmentOffset: number;
  inodeBaseSize: number;
}

async function readInode(inodes: MetaReader, ref: bigint): Promise<InodeInfo> {
  const blockOff = Number(ref >> 16n);
  const offset = Number(ref & 0xffffn);
  const head = await inodes.read(blockOff, offset, 16);
  const type = u16le(head, 0);
  const mode = u16le(head, 2);
  const mtime = u32le(head, 8);
  const inode = u32le(head, 12);
  const info: InodeInfo = {
    type, mode, mtime, inode, fileSize: 0, dirBlockStart: 0, dirBlockOffset: 0, target: '',
    blocksStart: 0, fragmentIndex: 0xffffffff, fragmentOffset: 0, inodeBaseSize: 16,
  };
  if (type === 1) {
    const b = await inodes.read(blockOff, offset, 32);
    info.dirBlockStart = u32le(b, 16);
    info.fileSize = u16le(b, 24);
    info.dirBlockOffset = u16le(b, 26);
    info.inodeBaseSize = 32;
  } else if (type === 8) {
    const b = await inodes.read(blockOff, offset, 40);
    info.fileSize = u32le(b, 20);
    info.dirBlockStart = u32le(b, 24);
    info.dirBlockOffset = u16le(b, 34);
    info.inodeBaseSize = 40;
  } else if (type === 2) {
    const b = await inodes.read(blockOff, offset, 32);
    info.blocksStart = u32le(b, 16);
    info.fragmentIndex = u32le(b, 20);
    info.fragmentOffset = u32le(b, 24);
    info.fileSize = u32le(b, 28);
    info.inodeBaseSize = 32;
  } else if (type === 9) {
    const b = await inodes.read(blockOff, offset, 56);
    info.blocksStart = num64(u64le(b, 16), 'block start');
    info.fileSize = num64(u64le(b, 24), 'file size');
    info.fragmentIndex = u32le(b, 44);
    info.fragmentOffset = u32le(b, 48);
    info.inodeBaseSize = 56;
  } else if (type === 3 || type === 10) {
    const b = await inodes.read(blockOff, offset, 22);
    const targetSize = u32le(b, 20);
    if (targetSize > MAX_TARGET) throw new Error('SquashFS symlink target is too long.');
    if (targetSize > 0) {
      const target = await inodes.read(blockOff, offset + 22, targetSize);
      info.target = new TextDecoder('utf-8').decode(target);
    }
    info.inodeBaseSize = 22 + u32le(b, 20);
  }
  return info;
}

function typeOf(inodeType: number): SquashEntry['type'] {
  if (inodeType === 1 || inodeType === 8) return 'dir';
  if (inodeType === 2 || inodeType === 9) return 'file';
  if (inodeType === 3 || inodeType === 10) return 'symlink';
  return 'other';
}

/** List files and directories in a SquashFS 4 archive without mounting it. */
export async function listSquashFs(source: ByteSource, opts: SquashListOptions = {}): Promise<SquashListing> {
  const sb = await source.read(0, Math.min(96, source.length));
  if (sb.length < 96) throw new Error('Not a complete SquashFS 4 superblock.');
  if (u32le(sb, 0) !== 0x73717368) throw new Error('Not a little-endian SquashFS image.');
  const major = u16le(sb, 28);
  const minor = u16le(sb, 30);
  if (major !== 4 || minor !== 0) throw new Error(`Only SquashFS 4.0 can be listed (found ${major}.${minor}).`);
  const blockSize = u32le(sb, 12);
  const blockLog = u16le(sb, 22);
  if (blockLog < 12 || blockLog > 20 || blockSize !== 2 ** blockLog) throw new Error('SquashFS block size is invalid.');
  const compressor = COMPRESSORS[u16le(sb, 20)] ?? '';
  if (!compressor) throw new Error('SquashFS compressor id is unknown.');
  const inodeCount = u32le(sb, 4);
  const rootRef = u64le(sb, 32);
  const inodeTableStart = num64(u64le(sb, 64), 'inode table offset');
  const dirTableStart = num64(u64le(sb, 72), 'directory table offset');
  if (inodeTableStart >= source.length || dirTableStart >= source.length) throw new Error('SquashFS table offsets are outside the file.');
  const inodes = new MetaReader(source, inodeTableStart, compressor);
  const dirs = new MetaReader(source, dirTableStart, compressor);
  const maxEntries = Math.max(1, Math.min(20000, Math.floor(opts.maxEntries ?? 5000)));
  const root = await readInode(inodes, rootRef);
  if (typeOf(root.type) !== 'dir') throw new Error('SquashFS root inode is not a directory.');
  const entries: SquashEntry[] = [
    { path: '/', type: 'dir', typeName: 'dir', size: 0, inode: root.inode, mode: root.mode, mtime: root.mtime, ref: rootRef.toString() },
  ];
  const stack: Array<{ ref: bigint; path: string; depth: number; inode: InodeInfo }> = [
    { ref: rootRef, path: '/', depth: 0, inode: root },
  ];
  const visited = new Set<string>([rootRef.toString()]);
  let truncated = false;
  while (stack.length) {
    if (opts.cancelled?.()) break;
    const dir = stack.pop()!;
    const dirSize = Math.max(0, dir.inode.fileSize - 3);
    if (dirSize === 0) continue;
    if (dirSize > MAX_DIR_BYTES) throw new Error('SquashFS directory listing is too large.');
    const data = await dirs.read(dir.inode.dirBlockStart, dir.inode.dirBlockOffset, dirSize);
    let pos = 0;
    while (pos + 12 <= data.length) {
      if (entries.length >= maxEntries) {
        truncated = true;
        break;
      }
      const count = u32le(data, pos);
      const startBlock = u32le(data, pos + 4);
      let inodeNumber = u32le(data, pos + 8);
      pos += 12;
      if (count > 256) throw new Error('SquashFS directory header count is invalid.');
      for (let i = 0; i <= count; i++) {
        if (pos + 8 > data.length) throw new Error('SquashFS directory entry is truncated.');
        const offset = u16le(data, pos);
        const delta = (u16le(data, pos + 2) << 16) >> 16;
        const typeCode = u16le(data, pos + 4);
        const nameLen = u16le(data, pos + 6) + 1;
        pos += 8;
        if (pos + nameLen > data.length) throw new Error('SquashFS directory name is truncated.');
        const nameBytes = data.subarray(pos, pos + nameLen);
        pos += nameLen;
        inodeNumber = (inodeNumber + delta) >>> 0;
        const name = new TextDecoder('utf-8').decode(nameBytes);
        if (!name || name.includes('/') || name === '.' || name === '..') continue;
        const childPath = dir.path === '/' ? `/${name}` : `${dir.path}/${name}`;
        const ref = (BigInt(startBlock) << 16n) | BigInt(offset);
        let child: InodeInfo;
        try {
          child = await readInode(inodes, ref);
        } catch {
          child = { type: typeCode, mode: 0, mtime: 0, inode: inodeNumber, fileSize: 0, dirBlockStart: 0, dirBlockOffset: 0, target: '', blocksStart: 0, fragmentIndex: 0xffffffff, fragmentOffset: 0, inodeBaseSize: 16 };
        }
        const basicType = child.type > 7 ? child.type - 7 : child.type;
        const t = typeOf(child.type || typeCode);
        const entry: SquashEntry = {
          path: childPath,
          type: t,
          typeName: INODE_NAMES[basicType] ?? `type ${basicType}`,
          size: t === 'file' ? child.fileSize : 0,
          inode: child.inode || inodeNumber,
          mode: child.mode,
          mtime: child.mtime,
          ref: ref.toString(),
        };
        if (child.target) entry.target = child.target;
        entries.push(entry);
        if (entries.length >= maxEntries) {
          truncated = true;
          break;
        }
        if (t === 'dir' && dir.depth < MAX_DEPTH) {
          const key = ref.toString();
          if (!visited.has(key)) {
            visited.add(key);
            stack.push({ ref, path: childPath, depth: dir.depth + 1, inode: child });
          }
        }
      }
      if (truncated) break;
      opts.onProgress?.(entries.length);
    }
  }
  return {
    compressor,
    version: `${major}.${minor}`,
    blockSize,
    inodeCount,
    entries,
    truncated,
  };
}

export interface SquashExtractOptions {
  maxBytes?: number;
  cancelled?: () => boolean;
}

/** Extract one regular file from a SquashFS 4 image (bounded; fragments supported when metadata allows). */
export async function extractSquashFile(source: ByteSource, wantedPath: string, opts: SquashExtractOptions = {}): Promise<Uint8Array> {
  const maxBytes = Math.max(1, Math.min(opts.maxBytes ?? 16 * 1024 * 1024, 128 * 1024 * 1024));
  const listing = await listSquashFs(source, { maxEntries: 20000, ...(opts.cancelled ? { cancelled: opts.cancelled } : {}) });
  const want = '/' + wantedPath.replace(/\\/g, '/').replace(/^\/+/, '');
  const entry = listing.entries.find((e) => e.path === want);
  if (!entry) throw new Error(`No entry called '${want}' in this SquashFS image.`);
  if (entry.type !== 'file') throw new Error(`'${want}' is a ${entry.type}, not a regular file.`);
  if (entry.size > maxBytes) throw new Error(`'${want}' is ${entry.size} bytes (limit ${maxBytes}).`);
  if (!entry.ref) throw new Error('SquashFS inode reference was not retained.');
  const sb = await source.read(0, Math.min(96, source.length));
  const compressor = COMPRESSORS[u16le(sb, 20)] ?? '';
  const blockSize = u32le(sb, 12);
  const fragments = u32le(sb, 16);
  const inodeTableStart = num64(u64le(sb, 64), 'inode table offset');
  const fragmentTableStart = num64(u64le(sb, 80), 'fragment table offset');
  const inodes = new MetaReader(source, inodeTableStart, compressor);
  const ref = BigInt(entry.ref);
  const info = await readInode(inodes, ref);
  if (info.type !== 2 && info.type !== 9) throw new Error('Unsupported SquashFS file inode.');
  if (info.fileSize === 0) return new Uint8Array(0);
  const hasFragment = info.fragmentIndex !== 0xffffffff;
  const blockCount = hasFragment ? Math.floor(info.fileSize / blockSize) : Math.ceil(info.fileSize / blockSize);
  if (blockCount > 65536) throw new Error('SquashFS file has too many data blocks.');
  const blockOff = Number(ref >> 16n);
  const offset = Number(ref & 0xffffn);
  const sizesBytes = await inodes.read(blockOff, offset + info.inodeBaseSize, blockCount * 4);
  const out = new Uint8Array(info.fileSize);
  let outAt = 0;
  let dataAt = info.blocksStart;
  for (let i = 0; i < blockCount; i++) {
    if (opts.cancelled?.()) throw new Error('SquashFS extraction cancelled.');
    const raw = u32le(sizesBytes, i * 4);
    const storedSize = raw & 0x00ffffff;
    const uncompressed = (raw & 0x01000000) !== 0;
    if (storedSize === 0) continue;
    if (dataAt + storedSize > source.length) throw new Error('SquashFS data block is outside the file.');
    const stored = await source.read(dataAt, dataAt + storedSize);
    const data = uncompressed ? stored : await decompressMetadata(stored, compressor);
    const take = Math.min(data.length, out.length - outAt);
    out.set(data.subarray(0, take), outAt);
    outAt += take;
    dataAt += storedSize;
  }
  if (outAt < info.fileSize) {
    if (!hasFragment) throw new Error('SquashFS file is truncated or sparse blocks are unsupported.');
    if (fragments === 0 || fragmentTableStart >= source.length) throw new Error('SquashFS fragment table is missing.');
    const fragTable = new MetaReader(source, fragmentTableStart, compressor);
    const entriesLen = Math.min(fragments, 100000) * 16;
    const table = await fragTable.read(0, 0, entriesLen);
    const fAt = info.fragmentIndex * 16;
    if (fAt + 16 > table.length) throw new Error('SquashFS fragment index is outside the fragment table.');
    const startBlock = num64(u64le(table, fAt), 'fragment start');
    const rawSize = u32le(table, fAt + 8);
    const size = rawSize & 0x00ffffff;
    const uncompressed = (rawSize & 0x01000000) !== 0;
    if (startBlock + size > source.length) throw new Error('SquashFS fragment data is outside the file.');
    const stored = await source.read(startBlock, startBlock + size);
    const data = uncompressed ? stored : await decompressMetadata(stored, compressor);
    const need = info.fileSize - outAt;
    if (info.fragmentOffset + need > data.length) throw new Error('SquashFS fragment is shorter than the file needs.');
    out.set(data.subarray(info.fragmentOffset, info.fragmentOffset + need), outAt);
    outAt += need;
  }
  return out.subarray(0, outAt);
}

export function formatSquashSize(entry: SquashEntry): string {
  return entry.type === 'file' ? String(entry.size) : '';
}

/** Tiny helper used by tests/UI to describe a listing cleanly. */
export function squashEntryLine(entry: SquashEntry): string {
  const suffix = entry.type === 'symlink' && entry.target ? ` -> ${entry.target}` : '';
  const size = entry.type === 'file' ? ` ${entry.size}` : '';
  return `${entry.path} [${entry.typeName}${size}]${suffix}`;
}

export { metaNumber };
