import { describe, expect, it } from 'vitest';
import { BlobSource, type ByteSource } from '../../src/hex/source';
import { PAGE_SIZE, PagedSource } from '../../src/hex/paged-source';
import { clampOffset, parseMagnitude, parseOffset } from '../../src/hex/offset';
import {
  byteClass,
  formatOffset,
  hexByte,
  hexRowCount,
  offsetDigits,
  rowToScroll,
  scrollToRow,
  textChar,
} from '../../src/hex/view';
import { tabListFiles, tabOpenBinary, tabSaveBinary } from '../../src/shell/tabs-core';
import type { Vfs } from '../../src/vfs/vfs';
import type { Inode } from '../../src/vfs/types';

function memorySource(data: Uint8Array, calls?: Array<[number, number]>): ByteSource {
  return {
    length: data.length,
    async read(start, end) {
      const a = Math.max(0, Math.min(start, data.length));
      const b = Math.max(a, Math.min(end, data.length));
      calls?.push([a, b]);
      return data.slice(a, b);
    },
  };
}

describe('hex byte sources', () => {
  it('BlobSource clamps both ends and returns copies', async () => {
    const blob = new Blob([new Uint8Array([1, 2, 3, 4, 5])]);
    const src = new BlobSource(blob);
    expect(src.length).toBe(5);
    expect([...(await src.read(-10, 2))]).toEqual([1, 2]);
    expect([...(await src.read(3, 99))]).toEqual([4, 5]);
    expect([...(await src.read(4, 4))]).toEqual([]);
    expect([...(await src.read(99, 100))]).toEqual([]);
    const out = await src.read(1, 3);
    out[0] = 99;
    expect([...(await src.read(1, 3))]).toEqual([2, 3]);
  });

  it('PagedSource caches 64 KB pages across reads and boundaries', async () => {
    const data = new Uint8Array(PAGE_SIZE + 100).map((_, i) => i & 0xff);
    const calls: Array<[number, number]> = [];
    const paged = new PagedSource(memorySource(data, calls));
    expect([...(await paged.read(0, 4))]).toEqual([0, 1, 2, 3]);
    expect([...(await paged.read(10, 14))]).toEqual([10, 11, 12, 13]);
    expect(calls).toEqual([[0, PAGE_SIZE]]);
    const cross = await paged.read(PAGE_SIZE - 2, PAGE_SIZE + 3);
    expect([...cross]).toEqual([(PAGE_SIZE - 2) & 0xff, (PAGE_SIZE - 1) & 0xff, 0, 1, 2]);
    expect(calls).toEqual([
      [0, PAGE_SIZE],
      [PAGE_SIZE, PAGE_SIZE + 100],
    ]);
    expect(calls.length).toBe(2);
    expect([...(await paged.read(PAGE_SIZE + 90, PAGE_SIZE + 500))]).toHaveLength(10);
    expect([...(await paged.read(-5, 2))]).toEqual([0, 1]);
    expect([...(await paged.read(0, 0))]).toEqual([]);
  });

  it('PagedSource evicts pages past the byte budget and refetches them', async () => {
    const data = new Uint8Array(PAGE_SIZE * 3).fill(7);
    const calls: Array<[number, number]> = [];
    const paged = new PagedSource(memorySource(data, calls), PAGE_SIZE * 2);
    await paged.read(0, 1);
    await paged.read(PAGE_SIZE, PAGE_SIZE + 1);
    await paged.read(PAGE_SIZE * 2, PAGE_SIZE * 2 + 1);
    expect(calls.length).toBe(3);
    await paged.read(PAGE_SIZE, PAGE_SIZE + 1);
    expect(calls.length).toBe(3);
    await paged.read(0, 1);
    expect(calls.length).toBe(4);
  });

  it('PagedSource does not cache failed reads and can be invalidated', async () => {
    let fail = true;
    let reads = 0;
    const source: ByteSource = {
      length: 4,
      async read(start, end) {
        reads++;
        if (fail) throw new Error('blob gone');
        return new Uint8Array([1, 2, 3, 4]).slice(start, end);
      },
    };
    const paged = new PagedSource(source);
    await expect(paged.read(0, 4)).rejects.toThrow('blob gone');
    fail = false;
    expect([...(await paged.read(0, 4))]).toEqual([1, 2, 3, 4]);
    expect(reads).toBe(2);
    await paged.read(0, 4);
    expect(reads).toBe(2);
    paged.invalidate();
    await paged.read(0, 4);
    expect(reads).toBe(3);
  });
});

describe('hex offset expressions', () => {
  it('parses decimal, hex, suffixes, relative and end forms', () => {
    expect(parseMagnitude('1024')).toBe(1024);
    expect(parseMagnitude('0x400')).toBe(0x400);
    expect(parseMagnitude('0x1f')).toBe(31);
    expect(parseMagnitude('64K')).toBe(64 * 1024);
    expect(parseMagnitude('2M')).toBe(2 * 1024 * 1024);
    expect(parseMagnitude('1.5K')).toBe(1536);
    expect(parseMagnitude('1GiB')).toBe(1024 ** 3);
    expect(parseMagnitude('-1')).toBeUndefined();
    expect(parseMagnitude('12XB')).toBeUndefined();
    expect(parseMagnitude('')).toBeUndefined();

    expect(parseOffset('0x400', { length: 9000 })).toBe(0x400);
    expect(parseOffset('64K', { length: 9000 })).toBe(65536);
    expect(parseOffset('+0x20', { length: 9000, current: 100 })).toBe(132);
    expect(parseOffset('-16', { length: 9000, current: 100 })).toBe(84);
    expect(parseOffset('end', { length: 9000 })).toBe(9000);
    expect(parseOffset('end-512', { length: 9000 })).toBe(8488);
    expect(parseOffset('end + 8', { length: 9000 })).toBe(9008);
    expect(parseOffset('nonsense', { length: 9000 })).toBeUndefined();
    expect(parseOffset('', { length: 9000 })).toBeUndefined();
  });

  it('clamps offsets into a valid byte position', () => {
    expect(clampOffset(-40, 100)).toBe(0);
    expect(clampOffset(100, 100)).toBe(99);
    expect(clampOffset(99, 100)).toBe(99);
    expect(clampOffset(0, 0)).toBe(0);
    expect(clampOffset(50, 0)).toBe(0);
    expect(clampOffset(Number.NaN, 20)).toBe(0);
  });
});

describe('hex view and large-file scrolling maths', () => {
  it('classifies bytes and formats offsets/cells', () => {
    expect(byteClass(0)).toBe('zero');
    expect(byteClass(0xff)).toBe('erased');
    expect(byteClass(0x41)).toBe('print');
    expect(byteClass(0x09)).toBe('space');
    expect(byteClass(0x0a)).toBe('space');
    expect(byteClass(0x01)).toBe('control');
    expect(byteClass(0x7f)).toBe('control');
    expect(byteClass(0x80)).toBe('high');
    expect(hexByte(0)).toBe('00');
    expect(hexByte(0x7f)).toBe('7F');
    expect(hexByte(0xab)).toBe('AB');
    expect(textChar(0x41)).toBe('A');
    expect(textChar(0x00)).toBe('.');
    expect(textChar(0x7f)).toBe('.');
    expect(offsetDigits(0)).toBe(8);
    expect(offsetDigits(0xffffffff)).toBe(8);
    expect(offsetDigits(0x1_0000_0001)).toBe(10);
    expect(formatOffset(0x1f, 8)).toBe('0000001F');
    expect(hexRowCount(0, 16)).toBe(0);
    expect(hexRowCount(1, 16)).toBe(1);
    expect(hexRowCount(16, 16)).toBe(1);
    expect(hexRowCount(17, 16)).toBe(2);
  });

  it('reaches the last byte of a 500 MB model without a tall spacer', () => {
    const length = 500 * 1024 * 1024;
    const totalRows = hexRowCount(length, 16);
    const visibleRows = 35;
    expect(totalRows).toBe(32_768_000);
    const lastTop = totalRows - visibleRows;
    expect(scrollToRow(0, 10_000_000, totalRows, visibleRows)).toBe(0);
    expect(scrollToRow(10_000_000, 10_000_000, totalRows, visibleRows)).toBe(lastTop);
    expect(scrollToRow(5_000_000, 10_000_000, totalRows, visibleRows)).toBe(Math.round(lastTop / 2));
    expect(rowToScroll(lastTop, 10_000_000, totalRows, visibleRows)).toBe(10_000_000);
    expect(rowToScroll(0, 10_000_000, totalRows, visibleRows)).toBe(0);
    const lastRow = lastTop + visibleRows - 1;
    expect(Math.floor((length - 1) / 16)).toBe(lastRow);
    expect(scrollToRow(10_000_000, 0, totalRows, visibleRows)).toBe(0);
    expect(scrollToRow(10, 100, 5, 35)).toBe(0);
  });
});

describe('hex core tab helpers', () => {
  const bytes = new Uint8Array([0x7f, 0x45, 0x4c, 0x46, 0, 0xff]);
  const file: Inode = {
    id: 'file:one',
    parentId: 'sys:user',
    name: 'sample.bin',
    type: 'file',
    size: bytes.length,
    mime: 'application/octet-stream',
    createdAt: 1,
    modifiedAt: 1,
    compressed: false,
    blobId: 'blob:one',
  };
  const folder: Inode = {
    id: 'dir:one',
    parentId: 'sys:user',
    name: 'logs',
    type: 'dir',
    size: 0,
    mime: '',
    createdAt: 1,
    modifiedAt: 1,
    compressed: false,
  };
  const home: Inode = { ...folder, id: 'sys:user', parentId: 'sys:home', name: 'user' };

  function fakeVfs(overrides: Partial<Record<'replaceContent' | 'openBlob', unknown>> = {}): Vfs {
    let lastSaved: Blob | undefined;
    const vfs = {
      get lastSaved() {
        return lastSaved;
      },
      tree: {
        get(id: string) {
          return id === 'sys:user' ? home : undefined;
        },
        lookup(path: string) {
          if (path === '/home/user/sample.bin') return file;
          if (path === '/home/user/logs') return folder;
          if (path === '/home/user') return home;
          return undefined;
        },
        pathOf(id: string) {
          if (id === file.id) return '/home/user/sample.bin';
          if (id === folder.id) return '/home/user/logs';
          return '/home/user';
        },
        descendants(id: string) {
          return id === home.id ? [file, folder] : [];
        },
      },
      async openBlob(node: Inode) {
        if (node !== file) throw new Error('missing blob');
        return new Blob([bytes]);
      },
      async replaceContent(node: Inode, blob: Blob, patch?: { mime?: string }) {
        lastSaved = blob;
        return { ...node, size: blob.size, mime: patch?.mime ?? node.mime };
      },
      async flush() {
        /* nothing */
      },
    };
    return Object.assign(vfs, overrides) as unknown as Vfs;
  }

  it('lists files, opens any file as a Blob and rejects unsafe paths', async () => {
    const vfs = fakeVfs();
    const list = await tabListFiles(vfs);
    expect(list).toEqual([{ path: '/home/user/sample.bin', name: 'sample.bin', size: 6, mime: 'application/octet-stream' }]);
    const opened = await tabOpenBinary(vfs, '/home/user/sample.bin');
    expect(opened.ok).toBe(true);
    if (opened.ok) {
      expect(opened.name).toBe('sample.bin');
      expect(opened.size).toBe(6);
      expect([...new Uint8Array(await opened.blob.arrayBuffer())]).toEqual([...bytes]);
    }
    expect((await tabOpenBinary(vfs, '/home/user/logs')).ok).toBe(false);
    expect((await tabOpenBinary(vfs, '/home/user/missing.bin')).ok).toBe(false);
    expect((await tabOpenBinary(vfs, '/home/user/../etc/passwd')).ok).toBe(false);
    expect((await tabOpenBinary(vfs, '/system/secret')).ok).toBe(false);
    expect((await tabOpenBinary(vfs, '/home/user/back\\slash')).ok).toBe(false);
    expect(await tabListFiles(null)).toEqual([]);
  });

  it('saves a replacement Blob and reports failures without touching other paths', async () => {
    const vfs = fakeVfs();
    const replacement = new Blob([new Uint8Array([1, 2, 3])]);
    const saved = await tabSaveBinary(vfs, '/home/user/sample.bin', replacement);
    expect(saved).toEqual({ ok: true, path: '/home/user/sample.bin', name: 'sample.bin', size: 3 });
    expect((vfs as unknown as { lastSaved: Blob }).lastSaved).toBe(replacement);
    expect((await tabSaveBinary(vfs, '/home/user/sample.bin', null as unknown as Blob)).ok).toBe(false);
    expect((await tabSaveBinary(vfs, '/home/user/logs', replacement)).ok).toBe(false);
    expect((await tabSaveBinary(vfs, '/home/user/missing.bin', replacement)).ok).toBe(false);
    const broken = fakeVfs({
      replaceContent: async () => {
        throw new Error('disk full');
      },
    });
    const failed = await tabSaveBinary(broken, '/home/user/sample.bin', replacement);
    expect(failed).toEqual({ ok: false, error: 'disk full' });
  });
});
