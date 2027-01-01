import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { gzipSync } from 'node:zlib';
import {
  byteHistogram,
  checksumValues,
  digraphCounts,
  findPointers,
  topDigraphs,
  valueBytes,
} from '../../src/hex/analysis';
import { decompressGzipLimited } from '../../src/hex/decompress';
import { listSquashFs, squashEntryLine } from '../../src/hex/squashfs';
import { manualAddressMap } from '../../src/hex/address';
import { scanSignatures } from '../../src/hex/signatures/scan';
import {
  buildCustomSignatures,
  CUSTOM_SIGNATURE_TEMPLATE,
  parseCustomSignatureText,
} from '../../src/hex/signatures/custom';
import type { ByteSource } from '../../src/hex/source';

function fixture(name: string): Uint8Array {
  return new Uint8Array(readFileSync(fileURLToPath(new URL(`../fixtures/hex/${name}`, import.meta.url))));
}

function memorySource(data: Uint8Array): ByteSource {
  return {
    length: data.length,
    async read(start, end) {
      const a = Math.max(0, Math.min(start, data.length));
      const b = Math.max(a, Math.min(end, data.length));
      return data.slice(a, b);
    },
  };
}

describe('selection analysis helpers', () => {
  it('builds byte histograms and digraph counts', () => {
    const data = Uint8Array.from([1, 2, 1, 2, 1, 3]);
    expect([...byteHistogram(data)].slice(0, 5)).toEqual([0, 3, 2, 1, 0]);
    const dg = digraphCounts(data);
    expect(dg[(1 << 8) | 2]).toBe(2);
    expect(dg[(2 << 8) | 1]).toBe(2);
    expect(dg[(1 << 8) | 3]).toBe(1);
    expect(topDigraphs(dg, 2)).toEqual([
      { a: 1, b: 2, count: 2 },
      { a: 2, b: 1, count: 2 },
    ]);
    expect(topDigraphs(new Uint32Array(65536))).toEqual([]);
  });

  it('computes common checksums and encodes target byte order', () => {
    const bytes = Buffer.from('123456789', 'ascii');
    const vals = checksumValues(bytes);
    const byId = Object.fromEntries(vals.map((v) => [v.id, v.value]));
    expect(byId.crc32).toBe(0xcbf43926);
    expect(byId.adler32).toBe(0x091e01de);
    expect(byId.sum8).toBe(0xdd);
    expect(valueBytes(0x12345678, 4, 'le')).toEqual(Uint8Array.from([0x78, 0x56, 0x34, 0x12]));
    expect(valueBytes(0x1234, 2, 'be')).toEqual(Uint8Array.from([0x12, 0x34]));
    expect(checksumValues(new Uint8Array(0)).every((v) => Number.isFinite(v.value))).toBe(true);
  });

  it('finds mapped little- and big-endian pointers and honours alignment/limits', async () => {
    const data = new Uint8Array(64);
    const view = new DataView(data.buffer);
    view.setUint32(8, 0x08000010, true);
    view.setUint32(20, 0x08000020, false);
    // Unaligned pointer at offset 33 (spill bytes would otherwise form an aligned BE pointer at 36).
    view.setUint32(33, 0x08000008, true);
    data[37] = data[38] = data[39] = 0xff;
    const map = manualAddressMap(0x08000000, data.length);
    const aligned = await findPointers(memorySource(data), map, { stride: 4, max: 100 });
    expect(aligned.hits.map((h) => [h.offset, h.endian, h.targetOffset])).toEqual([
      [8, 'le', 16],
      [20, 'be', 32],
    ]);
    const every = await findPointers(memorySource(data), map, { stride: 1, max: 100 });
    expect(every.hits.some((h) => h.offset === 33 && h.targetOffset === 8)).toBe(true);
    const limited = await findPointers(memorySource(data), map, { stride: 1, max: 1 });
    expect(limited.hits).toHaveLength(1);
    expect(limited.truncated).toBe(true);
    const none = await findPointers(memorySource(data), undefined);
    expect(none.hits).toEqual([]);
    const cancelled = await findPointers(memorySource(data), map, { stride: 4, cancelled: () => true });
    expect(cancelled.cancelled).toBe(true);
  });
});

describe('bounded gzip decompression', () => {
  it('decompresses a gzip region and rejects output over the limit', async () => {
    const compressed = new Uint8Array(gzipSync(Buffer.from('Hello gzip region!', 'utf8')));
    const out = await decompressGzipLimited(compressed, 1024);
    expect(Buffer.from(out).toString('utf8')).toBe('Hello gzip region!');
    await expect(decompressGzipLimited(compressed, 4)).rejects.toThrow(/limit/);
    await expect(decompressGzipLimited(Uint8Array.from([1, 2, 3]), 1024)).rejects.toThrow();
  });
});

describe('read-only SquashFS listing', () => {
  for (const name of ['squashfs.sqfs', 'squashfs-gzip.sqfs']) {
    it(`lists ${name} files, sizes and directories`, async () => {
      const out = await listSquashFs(memorySource(fixture(name)));
      expect(out.version).toBe('4.0');
      expect(out.compressor).toBe('gzip');
      expect(out.blockSize).toBe(4096);
      expect(out.inodeCount).toBe(4);
      expect(out.entries.map((e) => [e.path, e.type, e.type === 'file' ? e.size : 0])).toEqual([
        ['/', 'dir', 0],
        ['/hello.txt', 'file', 5],
        ['/sub', 'dir', 0],
        ['/sub/nested.txt', 'file', 7],
      ]);
      expect(out.truncated).toBe(false);
      expect(squashEntryLine(out.entries[1]!)).toContain('/hello.txt [file 5]');
    });
  }

  it('caps entries and rejects bad headers', async () => {
    const small = await listSquashFs(memorySource(fixture('squashfs.sqfs')), { maxEntries: 2 });
    expect(small.truncated).toBe(true);
    expect(small.entries).toHaveLength(2);
    const bad = fixture('squashfs.sqfs').slice();
    bad[28] = 3;
    await expect(listSquashFs(memorySource(bad))).rejects.toThrow(/SquashFS 4\.0/);
    const truncated = fixture('squashfs.sqfs').slice(0, 120);
    await expect(listSquashFs(memorySource(truncated))).rejects.toThrow();
    const cancelled = await listSquashFs(memorySource(fixture('squashfs.sqfs')), { cancelled: () => true });
    expect(cancelled.entries).toHaveLength(1);
  });
});

describe('editable custom signature file', () => {
  it('validates the template and compiles magic signatures', async () => {
    const parsed = parseCustomSignatureText(CUSTOM_SIGNATURE_TEMPLATE);
    expect(parsed.ok).toBe(true);
    if (!parsed.ok) return;
    expect(parsed.specs).toHaveLength(1);
    expect(parsed.specs[0]).toMatchObject({ name: 'My format', magic: 'DE AD BE EF', confidence: 'medium' });
    const data = new Uint8Array(32);
    data.set([0xde, 0xad, 0xbe, 0xef], 16);
    const out = await scanSignatures(memorySource(data), { extraSignatures: parsed.signatures });
    const f = out.findings.find((x) => x.type === 'My format');
    expect(f).toMatchObject({ offset: 16, confidence: 'medium' });
    expect(f?.meta.source).toBe('custom');
    // Size bounds reject candidates.
    const tiny = new Uint8Array(6);
    tiny.set([0xde, 0xad, 0xbe, 0xef], 0);
    expect((await scanSignatures(memorySource(tiny), { extraSignatures: parsed.signatures })).findings).toEqual([]);
  });

  it('rejects malformed, unsafe or loose custom signature files', () => {
    const bad = [
      'not json',
      '[]',
      JSON.stringify({ format: 'wrong', version: 1, signatures: [] }),
      JSON.stringify({ format: 'xzvac-hex-signatures', version: 2, signatures: [] }),
      JSON.stringify({ format: 'xzvac-hex-signatures', version: 1, signatures: [], extra: 1 }),
      JSON.stringify({ format: 'xzvac-hex-signatures', version: 1, signatures: [{ name: 'X', magic: 'ZZ' }] }),
      JSON.stringify({ format: 'xzvac-hex-signatures', version: 1, signatures: [{ name: 'X', magic: 'A' }] }),
      JSON.stringify({ format: 'xzvac-hex-signatures', version: 1, signatures: [{ name: 'X', magic: 'AA', code: 'alert(1)' }] }),
      JSON.stringify({ format: 'xzvac-hex-signatures', version: 1, signatures: [{ name: 'X', magic: 'AA', confidence: 'certain' }] }),
      JSON.stringify({ format: 'xzvac-hex-signatures', version: 1, signatures: [{ name: 'X', magic: 'AA', minFileSize: 10, maxFileSize: 4 }] }),
      JSON.stringify({
        format: 'xzvac-hex-signatures',
        version: 1,
        signatures: [
          { name: 'X', magic: 'AA' },
          { name: 'X', magic: 'BB' },
        ],
      }),
    ];
    for (const text of bad) expect(parseCustomSignatureText(text).ok, text).toBe(false);
    expect(buildCustomSignatures([])).toEqual([]);
  });
});
