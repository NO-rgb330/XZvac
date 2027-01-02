import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import type { ByteSource } from '../../src/hex/source';
import { inspectBinary } from '../../src/hex/formats';
import { listContainer, extractContainerEntry } from '../../src/hex/containers';
import { decodeIlInstruction } from '../../src/hex/formats/il';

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
function rng(seed: number): () => number {
  let s = seed >>> 0;
  return () => {
    s = (Math.imul(s, 1664525) + 1013904223) >>> 0;
    return s / 0x100000000;
  };
}

const NAMES = ['tar.bin', 'android.bin', 'cramfs-le.bin', 'cramfs-be.bin', 'squashfs.sqfs', 'ubi-ec.bin', 'ubi-vid.bin', 'ubifs.bin', 'jffs2.bin', 'zstd.bin', 'lz4.bin', 'bzip2.bin', 'lzma.bin', 'trx.bin', 'esp32.bin', 'png.bin', 'jpeg.bin', 'pdf.bin', 'sqlite.bin', 'der.bin'];

describe('parser fuzz and malformed input limits', () => {
  it('handles truncations and bit flips of every container/format fixture without hanging or throwing', async () => {
    const rand = rng(0x5eed);
    for (const name of NAMES) {
      const base = fixture(name);
      for (const cut of [0, 1, 4, Math.floor(base.length / 3), Math.floor(base.length / 2), base.length - 1]) {
        const data = base.slice(0, Math.max(0, cut));
        const src = memorySource(data);
        const report = await inspectBinary(src);
        if (report) expect(typeof report.format).toBe('string');
        const listing = await listContainer(src);
        if (listing && listing.kind !== 'error') {
          expect(listing.entries.length).toBeLessThanOrEqual(20000);
          for (const e of listing.entries.slice(0, 3)) {
            if (!e.extractable) continue;
            try {
              const bytes = await extractContainerEntry(src, listing, e, { maxBytes: 64 });
              expect(bytes.length).toBeLessThanOrEqual(64);
            } catch {
              /* malformed inputs must fail with an error, not corrupt memory */
            }
          }
        }
      }
      for (let n = 0; n < 12; n++) {
        const data = base.slice();
        const flips = 1 + Math.floor(rand() * 5);
        for (let f = 0; f < flips && data.length; f++) {
          const at = Math.floor(rand() * data.length);
          data[at] = (data[at]! ^ (1 << Math.floor(rand() * 8))) & 0xff;
        }
        const src = memorySource(data);
        const report = await inspectBinary(src);
        if (report) expect(typeof report.format).toBe('string');
        const listing = await listContainer(src);
        if (listing && listing.kind !== 'error') expect(listing.entries.length).toBeLessThanOrEqual(20000);
      }
    }
  });

  it('rejects absurd sizes and counts instead of allocating them', async () => {
    // Tiny fake ELF with absurd section table counts/offsets.
    const elf = new Uint8Array(64);
    elf.set([0x7f, 0x45, 0x4c, 0x46, 1, 1, 1], 0);
    const dv = new DataView(elf.buffer);
    dv.setUint16(16, 2, true);
    dv.setUint16(18, 3, true);
    dv.setUint32(32, 0xfffffff0, true);
    dv.setUint16(40, 52, true);
    dv.setUint16(42, 40, true);
    dv.setUint16(46, 40, true);
    dv.setUint16(48, 0xffff, true);
    dv.setUint16(50, 0xffff, true);
    const elfRep = await inspectBinary(memorySource(elf));
    expect(elfRep?.format).toBe('ELF');
    expect((elfRep?.tables.reduce((n, t) => n + t.rows.length, 0) ?? 0)).toBeLessThan(20000);

    // PE with a huge section count and impossible CLR directory.
    const pe = new Uint8Array(0x300);
    pe.set([0x4d, 0x5a], 0);
    const pv = new DataView(pe.buffer);
    pv.setUint32(0x3c, 0x40, true);
    pe.set([0x50, 0x45, 0, 0], 0x40);
    pv.setUint16(0x44, 0x14c, true);
    pv.setUint16(0x46, 0xffff, true);
    pv.setUint16(0x54, 224, true);
    pv.setUint16(0x58, 0x10b, true);
    pv.setUint32(0x58 + 92, 16, true);
    pv.setUint32(0x58 + 96 + 14 * 8, 0x7ffffff0, true);
    pv.setUint32(0x58 + 96 + 14 * 8 + 4, 0x7ffffff0, true);
    // An absurd section count is rejected outright instead of allocating entries.
    expect(await inspectBinary(memorySource(pe))).toBeUndefined();
    // A sane section count with absurd raw sizes still returns a bounded report.
    pv.setUint16(0x46, 1, true);
    const peRep = await inspectBinary(memorySource(pe));
    expect(peRep?.format.startsWith('PE')).toBe(true);
    expect(peRep?.sections.length).toBe(1);
    expect(peRep?.tables.reduce((n, t) => n + t.rows.length, 0)).toBeLessThan(20000);

    // FDT with a huge totalsize/struct size still returns a bounded report.
    const fdt = new Uint8Array(64);
    const fv = new DataView(fdt.buffer);
    fv.setUint32(0, 0xd00dfeed, false);
    fv.setUint32(4, 0xffffffff, false);
    fv.setUint32(8, 40, false);
    fv.setUint32(12, 56, false);
    fv.setUint32(32, 0xfffffff0, false);
    fv.setUint32(36, 0xfffffff0, false);
    const fdtRep = await inspectBinary(memorySource(fdt));
    expect(fdtRep?.format).toBe('FDT');
    expect(fdtRep?.notes.length).toBeGreaterThan(0);

    // Malformed IL instructions terminate cleanly.
    expect(decodeIlInstruction(new Uint8Array([0xfe]), 0)).toBeUndefined();
    expect(decodeIlInstruction(new Uint8Array([0x20, 1, 2]), 0)?.operand).toBe('(truncated)');
    expect(decodeIlInstruction(new Uint8Array([0x45, 0xff, 0xff, 0xff, 0xff]), 0)?.name).toBe('switch');
  });
});
