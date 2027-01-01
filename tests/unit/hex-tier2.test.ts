import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { TIER2_SIGNATURES } from '../../src/hex/signatures';
import { scanSignatures } from '../../src/hex/signatures/scan';
import type { ByteSource } from '../../src/hex/source';
import type { Signature } from '../../src/hex/signatures/types';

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

function xorAt(b: Uint8Array, i: number, v: number): void {
  b[i] = (b[i] ?? 0) ^ v;
}
function setAt(b: Uint8Array, i: number, v: number): void {
  b[i] = v;
}
function orAt(b: Uint8Array, i: number, v: number): void {
  b[i] = (b[i] ?? 0) | v;
}

function sig(id: string): Signature {
  const s = TIER2_SIGNATURES.find((x) => x.id === id);
  if (!s) throw new Error(`missing signature ${id}`);
  return s;
}

async function scanOne(s: Signature, buf: Uint8Array) {
  return scanSignatures(memorySource(buf), { signatures: [s] });
}

/** Fixture file and expected high/valid finding for each Tier 2 signature. */
const VALID: Record<string, { file: string; type: string; confidence: 'high' | 'medium' | 'low'; length?: number }> = {
  jffs2: { file: 'jffs2.bin', type: 'JFFS2 node', confidence: 'high', length: 32 },
  cramfs: { file: 'cramfs-le.bin', type: 'CramFS', confidence: 'high', length: 128 },
  'cramfs-be': { file: 'cramfs-be.bin', type: 'CramFS big-endian', confidence: 'high', length: 128 },
  'ubi-ec': { file: 'ubi-ec.bin', type: 'UBI erase counter header', confidence: 'high' },
  'ubi-vid': { file: 'ubi-vid.bin', type: 'UBI volume ID header', confidence: 'high' },
  ubifs: { file: 'ubifs.bin', type: 'UBIFS superblock', confidence: 'high', length: 512 },
  zstd: { file: 'zstd.bin', type: 'Zstandard frame', confidence: 'high' },
  lz4: { file: 'lz4.bin', type: 'LZ4 frame', confidence: 'high' },
  bzip2: { file: 'bzip2.bin', type: 'bzip2 stream', confidence: 'high' },
  'lzma-alone': { file: 'lzma.bin', type: 'LZMA alone stream', confidence: 'low' },
  trx: { file: 'trx.bin', type: 'TRX firmware', confidence: 'high', length: 64 },
  'android-boot': { file: 'android.bin', type: 'Android boot image (v0)', confidence: 'high', length: 6144 },
  'esp-image': { file: 'esp32.bin', type: 'ESP32 image', confidence: 'high', length: 49 },
  png: { file: 'png.bin', type: 'PNG image', confidence: 'high' },
  jpeg: { file: 'jpeg.bin', type: 'JPEG image', confidence: 'high' },
  pdf: { file: 'pdf.bin', type: 'PDF document', confidence: 'high' },
  sqlite: { file: 'sqlite.bin', type: 'SQLite database', confidence: 'high', length: 512 },
  'der-cert': { file: 'der.bin', type: 'DER certificate', confidence: 'high', length: 48 },
  tar: { file: 'tar.bin', type: 'tar archive entry', confidence: 'high', length: 1024 },
};

describe('Tier 2 fixtures are detected with correct fields', () => {
  it('covers every Tier 2 signature in the fixture table', () => {
    expect(Object.keys(VALID).sort()).toEqual(TIER2_SIGNATURES.map((s) => s.id).sort());
  });

  for (const s of TIER2_SIGNATURES) {
    it(`${s.id} detects its valid fixture`, async () => {
      const expectInfo = VALID[s.id]!;
      const buf = fixture(expectInfo.file);
      const out = await scanOne(s, buf);
      const f = out.findings.find((x) => x.type === expectInfo.type);
      expect(f, `${s.id} fixture`).toBeTruthy();
      expect(f!.offset).toBe(0);
      expect(f!.confidence).toBe(expectInfo.confidence);
      if (expectInfo.confidence !== 'low') expect(f!.confidence).not.toBe('low');
      if (expectInfo.length !== undefined) expect(f!.length).toBe(expectInfo.length);
      expect(f!.reasons.length).toBeGreaterThan(0);
      expect(typeof f!.meta).toBe('object');
    });
  }

  it('distinguishes ESP8266 from ESP32 by walking segments', async () => {
    const buf = fixture('esp8266.bin');
    const out = await scanOne(sig('esp-image'), buf);
    const f = out.findings[0];
    expect(f?.type).toBe('ESP8266 image');
    expect(f?.confidence).toBe('high');
    expect(f?.length).toBe(25);
    expect(f?.meta.layout).toContain('ESP8266');
  });

  it('reports specific metadata for representative formats', async () => {
    const png = (await scanOne(sig('png'), fixture('png.bin'))).findings[0]!;
    expect(png.meta).toMatchObject({ width: 1, height: 1, bitDepth: 8, colorType: 'RGB' });
    const pdf = (await scanOne(sig('pdf'), fixture('pdf.bin'))).findings[0]!;
    expect(pdf.meta.version).toBe('1.4');
    expect(pdf.length).toBeGreaterThan(0);
    const sqlite = (await scanOne(sig('sqlite'), fixture('sqlite.bin'))).findings[0]!;
    expect(sqlite.meta).toMatchObject({ pageSize: 512, pageCount: 1, encoding: 'UTF-8' });
    const tar = (await scanOne(sig('tar'), fixture('tar.bin'))).findings[0]!;
    expect(tar.meta).toMatchObject({ name: 'hello.txt', size: 3 });
    const jffs2 = (await scanOne(sig('jffs2'), fixture('jffs2.bin'))).findings[0]!;
    expect(jffs2.meta).toMatchObject({ node: 'dirent', totalLength: 32 });
    const trx = (await scanOne(sig('trx'), fixture('trx.bin'))).findings[0]!;
    expect(trx.meta.length).toBe(64);
    expect(trx.confidence).toBe('high');
    const ubifs = (await scanOne(sig('ubifs'), fixture('ubifs.bin'))).findings[0]!;
    expect(ubifs.meta).toMatchObject({ nodeType: 'superblock', minIoSize: 2048, lebSize: 126976 });
    const android = (await scanOne(sig('android-boot'), fixture('android.bin'))).findings[0]!;
    expect(android.meta).toMatchObject({ headerVersion: 0, pageSize: 2048, kernelSize: 256 });
    const lzma = (await scanOne(sig('lzma-alone'), fixture('lzma.bin'))).findings[0]!;
    expect(lzma.meta).toMatchObject({ lc: 3, lp: 0, pb: 2, dictionarySize: 0x800000 });
  });

  it('finds Tier 2 structures at non-zero offsets in the default scanner', async () => {
    const pad = new Uint8Array(37).fill(0x5a);
    const trx = fixture('trx.bin');
    const png = fixture('png.bin');
    const buf = new Uint8Array(pad.length + trx.length + png.length);
    buf.set(pad, 0);
    buf.set(trx, pad.length);
    buf.set(png, pad.length + trx.length);
    const out = await scanSignatures(memorySource(buf));
    const fTrx = out.findings.find((f) => f.type === 'TRX firmware');
    const fPng = out.findings.find((f) => f.type === 'PNG image');
    expect(fTrx).toMatchObject({ offset: pad.length, confidence: 'high', length: trx.length });
    expect(fPng).toMatchObject({ offset: pad.length + trx.length, confidence: 'high' });
  });
});

describe('Tier 2 truncated, corrupted and noise handling', () => {
  const TRUNCATED: Record<string, string> = Object.fromEntries(
    Object.entries(VALID).map(([id, v]) => [id, v.file]),
  );

  for (const s of TIER2_SIGNATURES) {
    it(`${s.id} flags truncated headers as low and survives random noise with magic`, async () => {
      const buf = fixture(TRUNCATED[s.id]!);
      const cut = Math.min(buf.length, s.magicOffset + s.magic.length + 1);
      const trunc = buf.slice(0, cut);
      const out = await scanOne(s, trunc);
      for (const f of out.findings) {
        expect(f.confidence, `${s.id} truncated`).toBe('low');
      }
      // Noise with the magic planted at offset 64: no high-confidence false positive.
      const noise = new Uint8Array(64 + s.magicOffset + s.magic.length + 300);
      let seed = 0x9e3779b9 ^ s.id.length;
      for (let i = 0; i < noise.length; i++) {
        seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
        noise[i] = seed >>> 24;
      }
      noise.set(s.magic, 64 + s.magicOffset);
      const noiseOut = await scanOne(s, noise);
      expect(noiseOut.findings.filter((f) => f.confidence === 'high'), `${s.id} noise`).toEqual([]);
    });
  }

  const CORRUPT: Array<{ id: string; mutate: (b: Uint8Array) => void }> = [
    { id: 'jffs2', mutate: (b) => xorAt(b, 8, 0xff) },
    { id: 'cramfs', mutate: (b) => xorAt(b, 16, 0xff) },
    { id: 'cramfs-be', mutate: (b) => xorAt(b, 16, 0xff) },
    { id: 'ubi-ec', mutate: (b) => xorAt(b, 60, 0xff) },
    { id: 'ubi-vid', mutate: (b) => xorAt(b, 60, 0xff) },
    { id: 'ubifs', mutate: (b) => xorAt(b, 106, 0xff) },
    { id: 'zstd', mutate: (b) => orAt(b, 4, 0x08) },
    { id: 'lz4', mutate: (b) => orAt(b, 4, 0x80) },
    { id: 'bzip2', mutate: (b) => xorAt(b, 4, 0xff) },
    { id: 'lzma-alone', mutate: (b) => setAt(b, 1, 0) },
    { id: 'trx', mutate: (b) => xorAt(b, 32, 0xff) },
    { id: 'android-boot', mutate: (b) => setAt(b, 36, 0x34) },
    { id: 'esp-image', mutate: (b) => setAt(b, 1, 99) },
    { id: 'png', mutate: (b) => setAt(b, 19, 0) },
    { id: 'jpeg', mutate: (b) => setAt(b, 3, 0) },
    { id: 'pdf', mutate: (b) => setAt(b, 5, 0x39) },
    { id: 'sqlite', mutate: (b) => setAt(b, 16, 0) },
    { id: 'der-cert', mutate: (b) => setAt(b, 2, 0xff) },
    { id: 'tar', mutate: (b) => xorAt(b, 148, 0x01) },
  ];

  it('covers every Tier 2 signature in the corruption table', () => {
    expect(CORRUPT.map((c) => c.id).sort()).toEqual(TIER2_SIGNATURES.map((s) => s.id).sort());
  });

  for (const c of CORRUPT) {
    it(`${c.id} rejects or downgrades a corrupted sample`, async () => {
      const s = sig(c.id);
      const buf = fixture(VALID[c.id]!.file).slice();
      c.mutate(buf);
      const out = await scanOne(s, buf);
      expect(out.findings.filter((f) => f.confidence === 'high')).toEqual([]);
    });
  }

  it('reports checksum mismatch reasons instead of claiming high confidence', async () => {
    const jffs2 = fixture('jffs2.bin');
    xorAt(jffs2, 8, 0xff);
    const jf = (await scanOne(sig('jffs2'), jffs2)).findings[0]!;
    expect(jf.confidence).toBe('low');
    expect(jf.reasons.join(' ')).toMatch(/CRC32 mismatch/);

    const trx = fixture('trx.bin');
    xorAt(trx, 32, 0xff);
    const tf = (await scanOne(sig('trx'), trx)).findings[0]!;
    expect(tf.confidence).toBe('medium');
    expect(tf.reasons.join(' ')).toMatch(/CRC32 mismatch/);

    const ubifs = fixture('ubifs.bin');
    xorAt(ubifs, 106, 0xff);
    const uf = (await scanOne(sig('ubifs'), ubifs)).findings[0]!;
    expect(uf.confidence).toBe('medium');
    expect(uf.reasons.join(' ')).toMatch(/CRC32 mismatch/);

    const tar = fixture('tar.bin');
    xorAt(tar, 148, 0x01);
    const tf2 = (await scanOne(sig('tar'), tar)).findings[0]!;
    expect(tf2.confidence).toBe('low');
    expect(tf2.reasons.join(' ')).toMatch(/checksum mismatch/);
  });
});

describe('Tier 2 parser fuzzing', () => {
  it('fuzzes every Tier 2 parser with 10,000 random and mutated inputs', { timeout: 60_000 }, () => {
    let seed = 0x12345678;
    const rnd = (): number => {
      seed = (seed * 1664525 + 1013904223) >>> 0;
      return seed;
    };
    for (const s of TIER2_SIGNATURES) {
      const valid = fixture(VALID[s.id]!.file).slice(0, Math.min(1024, s.headerBytes + s.magicOffset + 64));
      for (let i = 0; i < 10_000; i++) {
        let header: Uint8Array;
        if (i % 2 === 0) {
          const len = Math.max(4, rnd() % 300);
          header = new Uint8Array(len);
          for (let k = 0; k < len; k++) header[k] = rnd() & 0xff;
          if (i % 4 === 0 && len >= s.magicOffset + s.magic.length) {
            header.set(s.magic, Math.min(s.magicOffset, len - s.magic.length));
          }
        } else {
          const len = rnd() % (valid.length + 20);
          header = new Uint8Array(len);
          header.set(valid.subarray(0, Math.min(len, valid.length)));
          if (len > 0) header[rnd() % len] = rnd() & 0xff;
        }
        const offset = rnd() % 1000;
        const fileLength = offset + (rnd() % 8000);
        let result: unknown;
        expect(() => {
          result = s.validate(header, offset, fileLength);
        }, `${s.id} #${i}`).not.toThrow();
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
