import { describe, expect, it } from 'vitest';
import { crc32, crc32Stream } from '../../src/lib/crc32';
import { Sha256, sha256BlobHex, sha256Hex } from '../../src/lib/sha256';

const enc = new TextEncoder();

/** Reference SHA-256 from the platform's Web Crypto, formatted as hex. */
async function webSha(data: Uint8Array | string): Promise<string> {
  const bytes = typeof data === 'string' ? enc.encode(data) : data;
  const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', bytes as unknown as BufferSource));
  return [...digest].map((b) => b.toString(16).padStart(2, '0')).join('');
}

describe('crc32', () => {
  it('matches the standard check vector', () => {
    expect(crc32(enc.encode('123456789')) >>> 0).toBe(0xcbf43926);
  });

  it('is unchanged when data is fed in pieces', () => {
    const whole = enc.encode('The quick brown fox jumps over the lazy dog');
    const seed = crc32(whole.subarray(0, 20));
    expect(crc32(whole.subarray(20), seed)).toBe(crc32(whole));
    expect(crc32(new Uint8Array(0))).toBe(0);
    expect(crc32(whole, 0)).toBe(crc32(whole));
  });

  it('streams a ReadableStream and counts bytes', async () => {
    const stream = new Blob(['hello ', 'world']).stream();
    const { crc, size } = await crc32Stream(stream);
    expect(size).toBe(11);
    expect(crc >>> 0).toBe(crc32(enc.encode('hello world')) >>> 0);
  });
});

describe('sha256', () => {
  it('matches known vectors for short strings', () => {
    expect(sha256Hex('')).toBe('e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855');
    expect(sha256Hex('abc')).toBe('ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad');
  });

  it('handles inputs around the 55/56/64-byte padding boundaries', async () => {
    for (const len of [54, 55, 56, 57, 63, 64, 65, 119, 120, 128, 1000]) {
      const data = new Uint8Array(len).map((_, i) => (i * 37 + 11) & 0xff);
      expect(sha256Hex(data), `length ${len}`).toBe(await webSha(data));
    }
  });

  it('gives the same result when updated in odd-sized chunks', async () => {
    const data = new Uint8Array(10_000).map((_, i) => (i * 131 + 7) & 0xff);
    const h = new Sha256();
    for (let off = 0; off < data.length; off += 37) h.update(data.subarray(off, off + 37));
    expect(h.hex()).toBe(await webSha(data));
  });

  it('hashes Blobs without loading them first', async () => {
    const blob = new Blob(['one ', 'two ', 'three']);
    expect(await sha256BlobHex(blob)).toBe(await webSha('one two three'));
  });
});
