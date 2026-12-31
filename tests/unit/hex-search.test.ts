import { describe, expect, it } from 'vitest';
import { BlobSource, type ByteSource } from '../../src/hex/source';
import {
  compileSearch,
  encodeNumber,
  findAll,
  parseHexPattern,
  searchSource,
  type HexSearchRequest,
} from '../../src/hex/search';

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

const enc = new TextEncoder();
const ascii = (s: string): Uint8Array => Uint8Array.from(s, (c) => c.charCodeAt(0));
const utf16 = (s: string, little: boolean): Uint8Array => {
  const out = new Uint8Array(s.length * 2);
  for (let i = 0; i < s.length; i++) {
    const cu = s.charCodeAt(i);
    out[i * 2] = little ? cu & 0xff : cu >>> 8;
    out[i * 2 + 1] = little ? cu >>> 8 : cu & 0xff;
  }
  return out;
};

describe('hex search patterns', () => {
  it('parses bytes, nibble wildcards and masked bytes', () => {
    const p = parseHexPattern('48 8B ?? ?? 4? ?F 0xDEAD');
    expect([...p.bytes]).toEqual([0x48, 0x8b, 0, 0, 0x40, 0x0f, 0xde, 0xad]);
    expect([...p.mask]).toEqual([0xff, 0xff, 0, 0, 0xf0, 0x0f, 0xff, 0xff]);
    const compact = parseHexPattern('488b????4??f');
    expect([...compact.bytes]).toEqual([0x48, 0x8b, 0, 0, 0x40, 0x0f]);
    expect([...compact.mask]).toEqual([0xff, 0xff, 0, 0, 0xf0, 0x0f]);
    expect(() => parseHexPattern('')).toThrow(/hex pattern/);
    expect(() => parseHexPattern('4')).toThrow(/not a hex byte/);
    expect(() => parseHexPattern('zz')).toThrow(/not a hex byte/);
    expect(() => parseHexPattern('abc')).toThrow(/even number/);
  });

  it('compiles text (ASCII/UTF-8/UTF-16, case) and number patterns', () => {
    expect(compileSearch({ mode: 'text', pattern: 'ELF', encoding: 'utf8', ignoreCase: false }).bytes).toEqual(ascii('ELF'));
    expect(compileSearch({ mode: 'text', pattern: 'ELF', encoding: 'ascii', ignoreCase: true }).bytes).toEqual(ascii('elf'));
    expect(compileSearch({ mode: 'text', pattern: 'Hi', encoding: 'utf16le', ignoreCase: false }).bytes).toEqual(
      utf16('Hi', true),
    );
    expect(compileSearch({ mode: 'text', pattern: 'Hi', encoding: 'utf16be', ignoreCase: false }).bytes).toEqual(
      utf16('Hi', false),
    );
    expect(compileSearch({ mode: 'text', pattern: 'Hi', encoding: 'utf16le', ignoreCase: true }).fold).toBe('utf16le');
    expect(compileSearch({ mode: 'text', pattern: 'Hi', encoding: 'utf8', ignoreCase: true }).fold).toBe('ascii');
    expect(() => compileSearch({ mode: 'text', pattern: 'é', encoding: 'ascii', ignoreCase: false })).toThrow(/ASCII/);
    expect(() => compileSearch({ mode: 'text', pattern: '', encoding: 'utf8', ignoreCase: false })).toThrow(/text|empty/);

    expect([...encodeNumber('0x1234', 2, 'le')]).toEqual([0x34, 0x12]);
    expect([...encodeNumber('0x1234', 2, 'be')]).toEqual([0x12, 0x34]);
    expect([...encodeNumber('1', 4, 'le')]).toEqual([1, 0, 0, 0]);
    expect([...encodeNumber('0x0102030405060708', 8, 'be')]).toEqual([1, 2, 3, 4, 5, 6, 7, 8]);
    expect(() => encodeNumber('65536', 2, 'le')).toThrow(/fit/);
    expect(() => encodeNumber('-1', 4, 'le')).toThrow(/Number/);
    expect(() => encodeNumber('xyz', 4, 'le')).toThrow(/Number/);
  });

  it('findAll uses BMH, reports overlaps and honours the limit', () => {
    expect(findAll(ascii('aaaaa'), ascii('aa'))).toEqual([0, 1, 2, 3]);
    expect(findAll(ascii('aaaaa'), ascii('aa'), 2)).toEqual([0, 1]);
    expect(findAll(ascii('abc'), ascii('abcd'))).toEqual([]);
    expect(findAll(ascii('abc'), new Uint8Array(0))).toEqual([]);
    expect(findAll(ascii('hello world hello'), ascii('hello'))).toEqual([0, 12]);
  });
});

describe('hex streaming search across chunk boundaries', () => {
  const req = (pattern: string): HexSearchRequest => ({ mode: 'hex', pattern });

  it('finds a pattern split across every possible boundary exactly once', async () => {
    const pattern = Uint8Array.of(0xde, 0xad, 0xbe, 0xef);
    for (let chunkSize = 1; chunkSize <= 12; chunkSize++) {
      const data = new Uint8Array(30).fill(0x11);
      data.set(pattern, 7);
      data.set(pattern, 19);
      const outcome = await searchSource(memorySource(data), req('DE AD BE EF'), { chunkSize });
      expect(outcome.matches, `chunkSize ${chunkSize}`).toEqual([7, 19]);
      expect(outcome.length).toBe(4);
      expect(outcome.truncated).toBe(false);
      expect(outcome.cancelled).toBe(false);
      expect(outcome.scanned).toBe(30);
      expect(outcome.total).toBe(30);
    }
  });

  it('finds wildcard and nibble patterns exactly once at boundaries', async () => {
    const data = Uint8Array.of(
      0x00, 0x4a, 0x11, 0x22, 0x55,
      0x00, 0x4a, 0x33, 0x44, 0x55,
      0x00, 0x4b, 0x22, 0x33, 0x55,
      0x00, 0x4a, 0x22, 0x55, 0x00,
    );
    const nibbleData = Uint8Array.of(0x00, 0x4a, 0x11, 0x55, 0x00, 0x4f, 0x22, 0x55);
    for (const chunkSize of [1, 2, 3, 4, 5, 7]) {
      const outcome = await searchSource(memorySource(data), req('4? ?? ?? 55'), { chunkSize });
      expect(outcome.matches, `chunkSize ${chunkSize}`).toEqual([1, 6, 11]);
      const nibble = await searchSource(memorySource(nibbleData), req('4? ?? 55'), { chunkSize });
      expect(nibble.matches, `nibble ${chunkSize}`).toEqual([1, 5]);
      const all = await searchSource(memorySource(data), req('?? ??'), { chunkSize });
      expect(all.matches.length, `all ${chunkSize}`).toBe(data.length - 1);
      expect(new Set(all.matches).size).toBe(all.matches.length);
    }
  });

  it('handles no matches, empty and tiny sources, limit and cancellation', async () => {
    const empty = await searchSource(memorySource(new Uint8Array(0)), req('00'));
    expect(empty.matches).toEqual([]);
    const tiny = await searchSource(memorySource(Uint8Array.of(1)), req('00 01'), { chunkSize: 1 });
    expect(tiny.matches).toEqual([]);
    const many = new Uint8Array(20).fill(0xaa);
    const limited = await searchSource(memorySource(many), req('AA'), { chunkSize: 3, limit: 4 });
    expect(limited.matches).toEqual([0, 1, 2, 3]);
    expect(limited.truncated).toBe(true);
    let calls = 0;
    const cancelled = await searchSource(memorySource(many), req('AA'), {
      chunkSize: 2,
      cancelled: () => ++calls > 2,
    });
    expect(cancelled.cancelled).toBe(true);
    expect(cancelled.matches).toEqual([0, 1]);
    let progress = 0;
    await searchSource(memorySource(many), req('AA'), {
      chunkSize: 5,
      onProgress: (done, total) => {
        progress = done;
        expect(total).toBe(20);
      },
    });
    expect(progress).toBe(20);
  });

  it('can be cancelled after the read of a chunk', async () => {
    let reads = 0;
    let cancel = false;
    const source: ByteSource = {
      length: 12,
      async read(start, end) {
        reads++;
        cancel = true;
        return new Uint8Array(end - start).fill(0xaa);
      },
    };
    const out = await searchSource(source, req('AA'), { chunkSize: 2, cancelled: () => cancel });
    expect(reads).toBe(1);
    expect(out.cancelled).toBe(true);
  });

  it('searches text in ASCII/UTF-8/UTF-16 LE/BE with and without case', async () => {
    const needle = 'Héllo';
    const utf8 = enc.encode('xx ' + needle.toLowerCase() + ' yy ' + needle.toUpperCase() + ' zz');
    expect(utf8.length).toBeGreaterThan(0);
    const exact = await searchSource(memorySource(utf8), {
      mode: 'text',
      pattern: needle.toUpperCase(),
      encoding: 'utf8',
      ignoreCase: false,
    }, { chunkSize: 5 });
    expect(exact.matches.length).toBe(1);
    const folded = await searchSource(memorySource(utf8), {
      mode: 'text',
      pattern: needle,
      encoding: 'utf8',
      ignoreCase: true,
    }, { chunkSize: 5 });
    expect(folded.matches.length).toBeGreaterThanOrEqual(1);

    const asciiData = ascii('..AbC..aBc..');
    const asciiOut = await searchSource(memorySource(asciiData), {
      mode: 'text',
      pattern: 'abc',
      encoding: 'ascii',
      ignoreCase: true,
    }, { chunkSize: 3 });
    expect(asciiOut.matches).toEqual([2, 7]);

    for (const little of [true, false]) {
      const encName = little ? 'utf16le' : 'utf16be';
      const padded = new Uint8Array(3);
      const body = utf16('xxHelloWorldyyhelloZZ', little);
      const data = new Uint8Array(padded.length + body.length);
      data.set(padded, 0);
      data.set(body, 3);
      for (const chunkSize of [1, 2, 3, 5, 8]) {
        const sensitive = await searchSource(memorySource(data), {
          mode: 'text',
          pattern: 'Hello',
          encoding: encName,
          ignoreCase: false,
        }, { chunkSize });
        expect(sensitive.matches, `${encName} cs ${chunkSize}`).toEqual([3 + 2 * 2]);
        const insensitive = await searchSource(memorySource(data), {
          mode: 'text',
          pattern: 'HELLO',
          encoding: encName,
          ignoreCase: true,
        }, { chunkSize });
        expect(insensitive.matches, `${encName} ci ${chunkSize}`).toEqual([3 + 2 * 2, 31]);
      }
    }
  });

  it('searches numbers in both byte orders', async () => {
    const le16Data = Uint8Array.of(0x34, 0x12, 0x00, 0x12, 0x34, 0x78, 0x34, 0x12);
    const le16 = await searchSource(memorySource(le16Data), { mode: 'number', value: '0x1234', size: 2, endian: 'le' }, { chunkSize: 1 });
    expect(le16.matches).toEqual([0, 6]);
    const be16Data = Uint8Array.of(0x34, 0x12, 0x00, 0x12, 0x34, 0x78, 0x12, 0x34);
    const be16 = await searchSource(memorySource(be16Data), { mode: 'number', value: '0x1234', size: 2, endian: 'be' }, { chunkSize: 1 });
    expect(be16.matches).toEqual([3, 6]);
    const le32Data = Uint8Array.of(0x00, 0x34, 0x12, 0x00, 0x00, 0x78);
    const le32 = await searchSource(memorySource(le32Data), { mode: 'number', value: '0x1234', size: 4, endian: 'le' }, { chunkSize: 2 });
    expect(le32.matches).toEqual([1]);
    const le64 = await searchSource(memorySource(Uint8Array.of(0, 0, 0, 0, 0, 0, 0, 1)), {
      mode: 'number', value: '1', size: 8, endian: 'be',
    }, { chunkSize: 3 });
    expect(le64.matches).toEqual([0]);
  });

  it('matches a brute-force scan for exact, nibble and anchored wildcard patterns at every chunk size', async () => {
    let seed = 1234567;
    const rnd = (): number => {
      seed = (seed * 1103515245 + 12345) & 0x7fffffff;
      return seed % 6;
    };
    const data = new Uint8Array(90).map(() => rnd());
    data.set([1, 2, 3], 20);
    data.set([1, 2, 3], 21);
    data.set([1, 2, 3], 74);
    data.set([0, 2, 3, 4, 5, 0], 40);
    const patterns = ['01 02 03', '01 ?? 03', '?1 0? 03', '?? 02 03 ?? 05 ??', '01 ?? ?? 00', '?? ?? ??'];
    for (const pattern of patterns) {
      const compiled = compileSearch({ mode: 'hex', pattern });
      const expected: number[] = [];
      for (let s = 0; s + compiled.length <= data.length; s++) {
        let ok = true;
        for (let i = 0; i < compiled.length; i++) {
          const m = compiled.mask[i]!;
          if ((data[s + i]! & m) !== (compiled.bytes[i]! & m)) {
            ok = false;
            break;
          }
        }
        if (ok) expected.push(s);
      }
      if (pattern === '01 02 03' || pattern === '?? 02 03 ?? 05 ??') {
        expect(expected.length, `fixture ${pattern}`).toBeGreaterThan(0);
      }
      for (const chunkSize of [1, 2, 3, 4, 5, 6, 7, 11, 17, 32]) {
        const outcome = await searchSource(memorySource(data), { mode: 'hex', pattern }, { chunkSize });
        expect(outcome.matches, `${pattern} @ chunk ${chunkSize}`).toEqual(expected);
      }
    }
  });

  it('works over a BlobSource and finds a 2 MB boundary match exactly once', async () => {
    const size = 2 * 1024 * 1024 + 128;
    const bytes = new Uint8Array(size);
    const pat = Uint8Array.of(0xde, 0xad, 0xbe, 0xef);
    bytes.set(pat, 2 * 1024 * 1024 - 2);
    bytes.set(pat, 1000);
    const out = await searchSource(new BlobSource(new Blob([bytes])), req('DE AD BE EF'));
    expect(out.matches).toEqual([1000, 2 * 1024 * 1024 - 2]);
  });
});
