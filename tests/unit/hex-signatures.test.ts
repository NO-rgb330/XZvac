import { describe, expect, it } from 'vitest';
import { crc32 } from '../../src/lib/crc32';
import { TIER1_SIGNATURES } from '../../src/hex/signatures/index';
import { scanSignatures } from '../../src/hex/signatures/scan';
import type { Signature } from '../../src/hex/signatures/types';
import { carveName, carveRange, findingsToCsv, findingsToJson, findingSummary } from '../../src/hex/signatures/export';
import type { ByteSource } from '../../src/hex/source';

const enc = new TextEncoder();
const ascii = (s: string): Buffer => Buffer.from(s, 'ascii');

function memorySource(data: Uint8Array, reads?: Array<[number, number]>): ByteSource {
  return {
    length: data.length,
    async read(start, end) {
      const a = Math.max(0, Math.min(start, data.length));
      const b = Math.max(a, Math.min(end, data.length));
      reads?.push([a, b]);
      return data.slice(a, b);
    },
  };
}

const w16le = (b: Uint8Array, o: number, v: number): void => {
  b[o] = v & 0xff;
  b[o + 1] = (v >>> 8) & 0xff;
};
const w16be = (b: Uint8Array, o: number, v: number): void => {
  b[o] = (v >>> 8) & 0xff;
  b[o + 1] = v & 0xff;
};
const w32le = (b: Uint8Array, o: number, v: number): void => {
  b[o] = v & 0xff;
  b[o + 1] = (v >>> 8) & 0xff;
  b[o + 2] = (v >>> 16) & 0xff;
  b[o + 3] = (v >>> 24) & 0xff;
};
const w32be = (b: Uint8Array, o: number, v: number): void => {
  b[o] = (v >>> 24) & 0xff;
  b[o + 1] = (v >>> 16) & 0xff;
  b[o + 2] = (v >>> 8) & 0xff;
  b[o + 3] = v & 0xff;
};
const w64le = (b: Uint8Array, o: number, v: bigint): void => {
  w32le(b, o, Number(v & 0xffffffffn));
  w32le(b, o + 4, Number((v >> 32n) & 0xffffffffn));
};
const w64be = (b: Uint8Array, o: number, v: bigint): void => {
  w32be(b, o, Number((v >> 32n) & 0xffffffffn));
  w32be(b, o + 4, Number(v & 0xffffffffn));
};

function makeUImage(data = Buffer.from('payload-data'), name = 'kernel'): Buffer {
  const h = Buffer.alloc(64);
  h.set([0x27, 0x05, 0x19, 0x56], 0);
  w32be(h, 8, 0x12345678);
  w32be(h, 12, data.length);
  w32be(h, 16, 0x80008000);
  w32be(h, 20, 0x80008000);
  w32be(h, 24, crc32(data) >>> 0);
  h[28] = 5; // Linux
  h[29] = 2; // ARM
  h[30] = 2; // Kernel
  h[31] = 1; // gzip
  h.write(name, 32, 'ascii');
  const zeroed = Buffer.from(h);
  zeroed.fill(0, 4, 8);
  w32be(h, 4, crc32(zeroed) >>> 0);
  return Buffer.concat([h, data]);
}

function makeSquashfs(used = 160, major = 4, minor = 0, compressor = 4): Buffer {
  const b = Buffer.alloc(used);
  b.write('hsqs', 0, 'ascii');
  w32le(b, 4, 42); // inodes
  w32le(b, 12, 1 << 17); // block size
  w16le(b, 20, compressor);
  w16le(b, 22, 17); // block log
  w16le(b, 28, major);
  w16le(b, 30, minor);
  w64le(b, 40, BigInt(used));
  return b;
}

function makeElf(bits: 32 | 64 = 64, little = true, phnum = 1, extra = 0): Buffer {
  const hsize = bits === 64 ? 64 : 52;
  const phent = bits === 64 ? 56 : 32;
  const size = hsize + phnum * phent + extra;
  const b = Buffer.alloc(size);
  b.set([0x7f, 0x45, 0x4c, 0x46, bits === 64 ? 2 : 1, little ? 1 : 2, 1, 0], 0);
  const w16 = (o: number, v: number) => (little ? w16le(b, o, v) : w16be(b, o, v));
  const w32 = (o: number, v: number) => (little ? w32le(b, o, v) : w32be(b, o, v));
  const w64 = (o: number, v: bigint) => (little ? w64le(b, o, v) : w64be(b, o, v));
  w16(16, 2);
  w16(18, bits === 64 ? 62 : 40);
  w32(20, 1);
  if (bits === 64) {
    w64(24, 0x401000n);
    w64(32, 64n);
    w64(40, 0n);
    w16(52, 64);
    w16(54, 56);
    w16(56, phnum);
    w16(58, 64);
    w16(60, 0);
    w16(62, 0);
  } else {
    w32(24, 0x401000);
    w32(28, 52);
    w32(32, 0);
    w16(40, 52);
    w16(42, 32);
    w16(44, phnum);
    w16(46, 40);
    w16(48, 0);
    w16(50, 0);
  }
  return b;
}

function makePE(sections = 3, optionalSize = 240): Buffer {
  const pe = 0x80;
  const b = Buffer.alloc(pe + 24 + optionalSize + sections * 40);
  b.write('MZ', 0, 'ascii');
  w32le(b, 0x3c, pe);
  b.write('PE\0\0', pe, 'ascii');
  w16le(b, pe + 4, 0x8664);
  w16le(b, pe + 6, sections);
  w16le(b, pe + 20, optionalSize);
  w16le(b, pe + 22, 0x0022);
  w16le(b, pe + 24, 0x20b);
  return b;
}

function makeGzip(flags = 0): Buffer {
  const b = Buffer.alloc(12);
  b[0] = 0x1f;
  b[1] = 0x8b;
  b[2] = 8;
  b[3] = flags;
  w32le(b, 4, 0x65000000);
  b[8] = 0;
  b[9] = 3;
  b[10] = 0x03; // empty fixed-Huffman deflate block start
  b[11] = 0x00;
  return b;
}

function makeXz(check = 1, corruptCrc = false): Buffer {
  const b = Buffer.alloc(12);
  b.set([0xfd, 0x37, 0x7a, 0x58, 0x5a, 0x00], 0);
  const flags = Uint8Array.of(0, check);
  let crc = crc32(flags) >>> 0;
  if (corruptCrc) crc ^= 0xdeadbeef;
  b[6] = flags[0]!;
  b[7] = flags[1]!;
  w32le(b, 8, crc);
  return b;
}

function makeZip(entries: Array<{ name: string; data: string }> = [{ name: 'a.txt', data: 'hello' }]): Buffer {
  const locals: Buffer[] = [];
  const centrals: Buffer[] = [];
  let offset = 0;
  for (const e of entries) {
    const name = ascii(e.name);
    const data = ascii(e.data);
    const crc = crc32(data) >>> 0;
    const lh = Buffer.alloc(30);
    lh.set([0x50, 0x4b, 0x03, 0x04], 0);
    w16le(lh, 4, 20);
    w16le(lh, 6, 0);
    w16le(lh, 8, 0);
    w32le(lh, 14, crc);
    w32le(lh, 18, data.length);
    w32le(lh, 22, data.length);
    w16le(lh, 26, name.length);
    w16le(lh, 28, 0);
    locals.push(lh, name, data);
    const ch = Buffer.alloc(46);
    ch.set([0x50, 0x4b, 0x01, 0x02], 0);
    w16le(ch, 4, 20);
    w16le(ch, 6, 20);
    w16le(ch, 8, 0);
    w16le(ch, 10, 0);
    w32le(ch, 16, crc);
    w32le(ch, 20, data.length);
    w32le(ch, 24, data.length);
    w16le(ch, 28, name.length);
    w32le(ch, 42, offset);
    centrals.push(ch, name);
    offset += 30 + name.length + data.length;
  }
  const cdSize = centrals.reduce((n, b) => n + b.length, 0);
  const eocd = Buffer.alloc(22);
  eocd.set([0x50, 0x4b, 0x05, 0x06], 0);
  w16le(eocd, 8, entries.length);
  w16le(eocd, 10, entries.length);
  w32le(eocd, 12, cdSize);
  w32le(eocd, 16, offset);
  w16le(eocd, 20, 0);
  return Buffer.concat([...locals, ...centrals, eocd]);
}

function makePem(label = 'CERTIFICATE', endLabel = label): Buffer {
  return ascii(`-----BEGIN ${label}-----\nQUJDREVGR0g=\n-----END ${endLabel}-----\n`);
}

function makeDtb(total = 128): Buffer {
  const b = Buffer.alloc(total);
  w32be(b, 0, 0xd00dfeed);
  w32be(b, 4, total);
  w32be(b, 8, 48); // struct offset
  w32be(b, 12, 96); // strings offset
  w32be(b, 16, 40); // reserve map offset
  w32be(b, 20, 17);
  w32be(b, 24, 16);
  w32be(b, 32, 16); // strings size
  w32be(b, 36, 32); // struct size
  return b;
}

describe('tier 1 signature validators', () => {
  it('validates U-Boot uImage header and data CRC', async () => {
    const img = makeUImage();
    const sig = TIER1_SIGNATURES.find((s) => s.id === 'uimage')!;
    const header = img.subarray(0, 64);
    const f = sig.validate(header, 0, img.length)!;
    expect(f).toMatchObject({ offset: 0, type: 'U-Boot uImage', confidence: 'high', length: img.length });
    expect(f.reasons).toContain('header CRC32 ok');
    expect(f.meta.name).toBe('kernel');
    const verified = await sig.verifyData!(memorySource(img), f, header);
    expect(verified?.confidence).toBe('high');
    expect(verified?.reasons).toContain('data CRC32 ok');
    // Corrupt data byte: header still valid, data CRC fails -> medium, not high.
    const badData = Buffer.from(img);
    badData[64] = badData[64]! ^ 0xff;
    const f2 = sig.validate(badData.subarray(0, 64), 0, badData.length)!;
    const verifiedBad = await sig.verifyData!(memorySource(badData), f2, badData.subarray(0, 64));
    expect(verifiedBad?.confidence).toBe('medium');
    expect(verifiedBad?.reasons.join(' ')).toContain('data CRC32 mismatch');
    // Corrupt header checksum -> low confidence, never high.
    const badHeader = Buffer.from(header);
    badHeader[4] = badHeader[4]! ^ 0x01;
    expect(sig.validate(badHeader, 0, img.length)?.confidence).toBe('low');
    // Declared size exceeds file -> medium truncated.
    const short = img.subarray(0, img.length - 2);
    const f3 = sig.validate(short.subarray(0, 64), 0, short.length)!;
    expect(f3.confidence).toBe('medium');
    expect(f3.reasons.join(' ')).toContain('truncated');
  });

  it('validates SquashFS 4, truncated, older and big-endian variants', () => {
    const sig = TIER1_SIGNATURES.find((s) => s.id === 'squashfs')!;
    const fs = makeSquashfs();
    const f = sig.validate(fs, 0, fs.length)!;
    expect(f).toMatchObject({ type: 'SquashFS 4.0', confidence: 'high', length: 160 });
    expect(f.meta.compression).toBe('xz');
    expect(f.meta.blockSize).toBe(1 << 17);
    expect(f.reasons).toContain('magic, version, block size and compressor agree');
    const trunc = sig.validate(fs.subarray(0, 100), 0, 100)!;
    expect(trunc.confidence).toBe('medium');
    expect(trunc.reasons.join(' ')).toContain('truncated: header declares more bytes than remain');
    const old = makeSquashfs(96, 3, 0);
    const fOld = sig.validate(old, 0, old.length)!;
    expect(fOld.confidence).toBe('low');
    expect(fOld.type).toContain('version not parsed');
    const badComp = makeSquashfs(96, 4, 0, 9);
    expect(sig.validate(badComp, 0, badComp.length)).toBeNull();
    const badBlock = makeSquashfs(96);
    w32le(badBlock, 12, 12345);
    expect(sig.validate(badBlock, 0, badBlock.length)).toBeNull();
    const be = TIER1_SIGNATURES.find((s) => s.id === 'squashfs-be')!;
    const beBuf = Buffer.alloc(96);
    beBuf.write('sqsh', 0, 'ascii');
    expect(be.validate(beBuf, 0, 96)).toMatchObject({ confidence: 'low', type: expect.stringContaining('big-endian') });
  });

  it('validates ELF 32/64 and detects truncated tables', () => {
    const sig = TIER1_SIGNATURES.find((s) => s.id === 'elf')!;
    for (const [bits, little] of [[64, true], [32, true], [32, false], [64, false]] as const) {
      const elf = makeElf(bits, little);
      const f = sig.validate(elf, 0, elf.length)!;
      expect(f.confidence, `${bits} ${little}`).toBe('high');
      expect(f.type).toContain(`ELF ${bits}-bit`);
      expect(f.type).toContain(little ? 'little' : 'big');
    }
    const trunc = makeElf(64, true, 4);
    const f = sig.validate(trunc.subarray(0, 100), 0, 100)!;
    expect(f.confidence).toBe('medium');
    expect(f.reasons.join(' ')).toContain('truncated: program header table');
    expect(sig.validate(Uint8Array.of(0x7f, 0x45, 0x4c, 0x46, 9, 1, 1), 0, 7)).toBeNull();
    expect(sig.validate(Uint8Array.of(0x7f, 0x45, 0x4c, 0x46, 1, 9, 1), 0, 7)).toBeNull();
    const short = makeElf(64, true).subarray(0, 40);
    expect(sig.validate(short, 0, short.length)?.confidence).toBe('low');
  });

  it('validates PE header, section count and truncation', () => {
    const sig = TIER1_SIGNATURES.find((s) => s.id === 'pe')!;
    const pe = makePE();
    const f = sig.validate(pe, 0, pe.length)!;
    expect(f).toMatchObject({ type: 'PE32+ executable', confidence: 'high' });
    expect(f.meta.sections).toBe(3);
    const trunc = sig.validate(pe.subarray(0, 400), 0, 400)!;
    expect(trunc.confidence).toBe('medium');
    const badSections = makePE(200);
    expect(sig.validate(badSections, 0, badSections.length)).toBeNull();
    expect(sig.validate(ascii('MZ'), 0, 2)?.confidence).toBe('low');
    expect(sig.validate(ascii('MZ' + 'x'.repeat(60)), 0, 62)?.confidence).toBe('low');
    const noPe = makePE();
    noPe[0x80] = 0;
    expect(sig.validate(noPe, 0, noPe.length)).toBeNull();
  });

  it('validates gzip flags and truncated headers', () => {
    const sig = TIER1_SIGNATURES.find((s) => s.id === 'gzip')!;
    const gz = makeGzip();
    expect(sig.validate(gz, 0, gz.length)).toMatchObject({ type: 'gzip stream', confidence: 'high' });
    expect(sig.validate(makeGzip(0x20), 0, 12)?.confidence).toBe('low');
    expect(sig.validate(gz.subarray(0, 6), 0, 6)?.confidence).toBe('low');
    expect(sig.validate(ascii('nope'), 0, 4)).toBeNull();
    // A random header with optional fields that do not parse must not be high.
    const random = makeGzip(0x16);
    random[10] = 0x34;
    random[11] = 0x12;
    expect(sig.validate(random, 0, 12)?.confidence).not.toBe('high');
    // Header-only truncation is not high.
    expect(sig.validate(gz.subarray(0, 10), 0, 10)?.confidence).toBe('low');
    // Invalid deflate block type is downgraded.
    const badBlock = makeGzip();
    badBlock[10] = 0x06;
    expect(sig.validate(badBlock, 0, 12)?.confidence).toBe('low');
  });

  it('validates XZ stream flags and header CRC32', () => {
    const sig = TIER1_SIGNATURES.find((s) => s.id === 'xz')!;
    expect(sig.validate(makeXz(), 0, 12)).toMatchObject({ type: 'XZ stream', confidence: 'high', meta: { check: 'CRC32' } });
    expect(sig.validate(makeXz(1, true), 0, 12)?.confidence).toBe('low');
    expect(sig.validate(makeXz(0x02), 0, 12)?.confidence).toBe('low');
    expect(sig.validate(makeXz().subarray(0, 8), 0, 8)?.confidence).toBe('low');
    expect(sig.validate(Buffer.alloc(12), 0, 12)).toBeNull();
  });

  it('validates ZIP archives and groups entries using the end record', async () => {
    const sig = TIER1_SIGNATURES.find((s) => s.id === 'zip')!;
    const single = makeZip();
    const f = sig.validate(single, 0, single.length)!;
    expect(f).toMatchObject({ offset: 0, type: 'ZIP archive', confidence: 'high' });
    const verified = await sig.verifyData!(memorySource(single), f, single.subarray(0, 128));
    expect(verified?.confidence).toBe('high');
    expect(verified?.length).toBe(single.length);
    expect(verified?.meta.entries).toBe(1);
    expect(verified?.meta.name).toBe('a.txt');
    // Scanner over a multi-entry archive returns one grouped archive finding.
    const multi = makeZip([{ name: 'a.txt', data: 'one' }, { name: 'b.txt', data: 'two' }, { name: 'c.bin', data: 'three' }]);
    const scan = await scanSignatures(memorySource(multi));
    const zips = scan.findings.filter((x) => x.type === 'ZIP archive');
    expect(zips).toHaveLength(1);
    expect(zips[0]).toMatchObject({ offset: 0, confidence: 'high', length: multi.length });
    expect(zips[0]!.meta.entries).toBe(3);
    // Local header only: validator accepts it, full verification downgrades to low.
    const localOnly = single.subarray(0, 30 + 5 + 5);
    const lf = sig.validate(localOnly, 0, localOnly.length)!;
    expect(lf.confidence).toBe('high');
    const verifiedLocal = await sig.verifyData!(memorySource(localOnly), lf, localOnly.subarray(0, 128));
    expect(verifiedLocal?.confidence).toBe('low');
    expect(verifiedLocal?.reasons.join(' ')).toContain('no matching ZIP end record');
  });

  it('validates PEM BEGIN/END lines and classifies the type', async () => {
    const sig = TIER1_SIGNATURES.find((s) => s.id === 'pem')!;
    const cert = makePem('CERTIFICATE');
    const f = sig.validate(cert, 0, cert.length)!;
    expect(f.type).toBe('PEM certificate');
    expect(f.confidence).toBe('medium');
    const verified = await sig.verifyData!(memorySource(cert), f, cert.subarray(0, 128));
    expect(verified?.confidence).toBe('high');
    expect(verified?.length).toBe(cert.toString('ascii').indexOf('-----END CERTIFICATE-----') + '-----END CERTIFICATE-----'.length);
    const key = makePem('RSA PRIVATE KEY');
    expect(sig.validate(key, 0, key.length)?.type).toBe('PEM private key');
    const pub = makePem('PUBLIC KEY');
    expect(sig.validate(pub, 0, pub.length)?.type).toBe('PEM public key');
    const bad = makePem('CERTIFICATE', 'PUBLIC KEY');
    const fb = sig.validate(bad, 0, bad.length)!;
    const vb = await sig.verifyData!(memorySource(bad), fb, bad.subarray(0, 128));
    expect(vb?.confidence).toBe('low');
    expect(vb?.reasons.join(' ')).toContain('no matching END line');
    expect(sig.validate(ascii('-----BEGIN '), 0, 11)?.confidence).toBe('low');
    expect(sig.validate(ascii('-----BEGIN bad!-----'), 0, 21)?.confidence).toBe('low');
  });

  it('validates Device Tree blob totalsize and offsets', () => {
    const sig = TIER1_SIGNATURES.find((s) => s.id === 'dtb')!;
    const dtb = makeDtb();
    const f = sig.validate(dtb, 0, dtb.length)!;
    expect(f).toMatchObject({ type: 'Device Tree Blob (DTB)', confidence: 'high', length: 128 });
    const trunc = sig.validate(dtb, 0, 100)!;
    expect(trunc.confidence).toBe('medium');
    expect(trunc.reasons.join(' ')).toContain('truncated');
    const bad = Buffer.from(dtb);
    w32be(bad, 8, 200);
    expect(sig.validate(bad, 0, bad.length)).toBeNull();
    expect(sig.validate(dtb.subarray(0, 20), 0, 20)?.confidence).toBe('low');
  });
});

describe('streaming signature scanner', () => {
  it('finds fixtures at offsets once across chunk boundaries and supports alignment', async () => {
    const img = makeUImage(Buffer.from('payload'));
    const squash = makeSquashfs(256);
    const dtb = makeDtb(160);
    const zip = makeZip([{ name: 'a.txt', data: 'hello' }, { name: 'b.txt', data: 'world' }]);
    const pad = Buffer.alloc(13, 0xaa);
    const data = Buffer.concat([pad, img, Buffer.alloc(7, 0xbb), squash, Buffer.alloc(5, 0xcc), dtb, Buffer.alloc(9, 0xdd), zip]);
    const imgOff = 13;
    const squashOff = 13 + img.length + 7;
    const dtbOff = squashOff + squash.length + 5;
    const zipOff = dtbOff + dtb.length + 9;
    for (const chunkSize of [1, 2, 3, 5, 17, 64, 1024]) {
      const out = await scanSignatures(memorySource(data), { chunkSize });
      const summary = out.findings.map((f) => [f.offset, f.type, f.length ?? null]);
      expect(summary, `chunk ${chunkSize}`).toEqual([
        [imgOff, 'U-Boot uImage', img.length],
        [squashOff, 'SquashFS 4.0', 256],
        [dtbOff, 'Device Tree Blob (DTB)', 160],
        [zipOff, 'ZIP archive', zip.length],
      ]);
      expect(out.findings.every((f) => f.confidence === 'high'), `chunk ${chunkSize} confidence`).toBe(true);
      expect(out.findings.every((f) => f.fields && f.fields.length > 0), 'fields attached').toBe(true);
    }
    const aligned = await scanSignatures(memorySource(data), { align: 4 });
    expect(aligned.findings.map((f) => f.type)).toEqual(['Device Tree Blob (DTB)']);
    expect(aligned.findings.some((f) => f.type === 'U-Boot uImage')).toBe(false);
  });

  it('reports progress, caps results, supports cancellation and ignores random noise', async () => {
    const img = makeUImage();
    const many = Buffer.concat(Array.from({ length: 6 }, () => img));
    const progress: Array<[number, number, number]> = [];
    const capped = await scanSignatures(memorySource(many), {
      limit: 2,
      chunkSize: 32,
      onProgress: (done, total, count) => progress.push([done, total, count]),
    });
    expect(capped.findings).toHaveLength(2);
    expect(capped.truncated).toBe(true);
    expect(progress.length).toBeGreaterThan(0);

    let checks = 0;
    const cancelled = await scanSignatures(memorySource(many), { cancelled: () => ++checks > 2, chunkSize: 16 });
    expect(cancelled.cancelled).toBe(true);
    expect(cancelled.findings.length).toBeLessThan(6);

    const noise = new Uint8Array(4096);
    let s = 7;
    for (let i = 0; i < noise.length; i++) {
      s = (s * 1103515245 + 12345) & 0x7fffffff;
      noise[i] = s >>> 23;
    }
    const out = await scanSignatures(memorySource(noise));
    expect(out.findings.filter((f) => f.confidence === 'high')).toEqual([]);
    expect((await scanSignatures(memorySource(new Uint8Array(0)))).findings).toEqual([]);
  });

  it('fuzzes every parser with 10,000 random and mutated headers without throwing', { timeout: 60_000 }, () => {
    const validHeaders: Record<string, Buffer> = {
      uimage: makeUImage().subarray(0, 64),
      squashfs: makeSquashfs(),
      'squashfs-be': Buffer.concat([ascii('sqsh'), Buffer.alloc(92)]),
      elf: makeElf(64, true),
      pe: makePE(),
      gzip: makeGzip(),
      xz: makeXz(),
      zip: makeZip(),
      pem: makePem(),
      dtb: makeDtb(),
    };
    let seed = 0x12345678;
    const rnd = (): number => {
      seed = (seed * 1664525 + 1013904223) >>> 0;
      return seed;
    };
    for (const sig of TIER1_SIGNATURES as readonly Signature[]) {
      const valid = validHeaders[sig.id] ?? Buffer.alloc(0);
      for (let i = 0; i < 10_000; i++) {
        let header: Uint8Array;
        if (i % 2 === 0) {
          const len = rnd() % 200;
          header = new Uint8Array(len);
          for (let k = 0; k < len; k++) header[k] = rnd() & 0xff;
          if (len >= sig.magic.length && i % 4 === 0) header.set(sig.magic, rnd() % (len - sig.magic.length + 1));
        } else {
          const len = rnd() % (valid.length + 20);
          header = new Uint8Array(len);
          header.set(valid.subarray(0, Math.min(len, valid.length)));
          if (len > 0) header[rnd() % len] = rnd() & 0xff;
        }
        const offset = rnd() % 1000;
        const fileLength = offset + (rnd() % 2000);
        let result: unknown;
        expect(() => {
          result = sig.validate(header, offset, fileLength);
        }, `${sig.id} #${i}`).not.toThrow();
        if (result !== null) {
          const f = result as { offset: number; type: string; confidence: string; reasons: string[]; meta: object };
          expect(f.offset).toBe(offset);
          expect(['high', 'medium', 'low']).toContain(f.confidence);
          expect(Array.isArray(f.reasons)).toBe(true);
          expect(typeof f.meta).toBe('object');
        }
      }
    }
  });
});

describe('carving and finding exports', () => {
  it('carves fixtures byte for byte and sanitises header-derived names', async () => {
    const img = makeUImage(Buffer.from('payload'), '../../evil/na\x00me');
    const squash = makeSquashfs(256);
    const dtb = makeDtb(160);
    const zip = makeZip([{ name: '=cmd.txt', data: 'abc' }]);
    const pem = makePem('CERTIFICATE');
    for (const [buf, type] of [[img, 'U-Boot uImage'], [squash, 'SquashFS 4.0'], [dtb, 'Device Tree Blob (DTB)'], [zip, 'ZIP archive'], [pem, 'PEM certificate']] as const) {
      const out = await scanSignatures(memorySource(buf));
      const f = out.findings.find((x) => x.type === type)!;
      expect(f, type).toBeTruthy();
      expect(f.length, type).toBeGreaterThan(0);
      const range = carveRange(f.offset, f.length, buf.length)!;
      expect(buf.subarray(range.start, range.end).equals(buf.subarray(f.offset, f.offset + f.length!))).toBe(true);
      if (type === 'U-Boot uImage') expect(range.end - range.start).toBe(buf.length);
      if (type === 'SquashFS 4.0') expect(f.length).toBe(256);
      if (type === 'Device Tree Blob (DTB)') expect(f.length).toBe(160);
      if (type === 'ZIP archive') expect(f.length).toBe(zip.length);
      if (type === 'PEM certificate') expect(buf.subarray(f.offset, f.offset + f.length!).toString('ascii')).toMatch(/END CERTIFICATE-----$/);
    }
    const u = await scanSignatures(memorySource(img));
    const uf = u.findings[0]!;
    const name = carveName(uf);
    expect(name).not.toMatch(/[\\/:\x00-\x1f]/);
    expect(name).not.toContain('..');
    expect(carveName({ offset: 0, type: 'ELF 64-bit little-endian', confidence: 'high', reasons: [], meta: {} })).toBe('elf 64-bit little-endian.bin');
    expect(carveName({ offset: 0, type: 'X', confidence: 'high', reasons: [], meta: { name: '...' } })).toBe('carved.bin');
    expect(carveName({ offset: 0, type: 'X', confidence: 'high', reasons: [], meta: { name: '   ' } })).toBe('x.bin');
    expect(carveRange(10, 50, 40)).toEqual({ start: 10, end: 40 });
    expect(carveRange(50, 10, 40)).toBeUndefined();
    expect(carveRange(10, undefined, 40)).toBeUndefined();
    expect(findingsToJson(uf ? [uf] : [])).toContain('U-Boot uImage');
  });

  it('exports JSON/CSV and copies summaries with formula protection', () => {
    const findings = [
      { offset: 16, length: 4, type: '=EVIL', confidence: 'high' as const, reasons: ['one', 'two'], meta: { name: '+name', size: 4 } },
      { offset: 64, type: 'ELF', confidence: 'low' as const, reasons: ['magic'], meta: {} },
    ];
    const json = JSON.parse(findingsToJson(findings));
    expect(Array.isArray(json)).toBe(true);
    expect(json).toHaveLength(2);
    expect(json[0].type).toBe('=EVIL');
    const csv = findingsToCsv(findings);
    const lines = csv.trimEnd().split('\r\n');
    expect(lines[0]).toBe('offset,end,size,type,confidence,details,meta');
    expect(lines[1]).toContain("'=EVIL");
    expect(lines[1]).toContain('0x00000010,0x00000014,4');
    expect(lines[2]).toContain('—');
    const summary = findingSummary(findings[0]!);
    expect(summary).toContain('End: 0x14 (20)');
    expect(summary).toContain('Confidence: high');
    expect(summary).toContain('Size: 4 bytes');
  });
});

// Keep TextEncoder referenced for future fixture text helpers.
void enc;
