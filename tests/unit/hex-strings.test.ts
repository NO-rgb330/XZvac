import { describe, expect, it } from 'vitest';
import {
  categorizeString,
  csvCell,
  formatStringsCsv,
  formatStringsText,
  scanStrings,
  STRING_CATEGORIES,
  STRING_TEXT_CAP,
  type HexString,
  type StringEncoding,
} from '../../src/hex/strings';
import type { ByteSource } from '../../src/hex/source';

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

function concat(...parts: Uint8Array[]): Uint8Array {
  const total = parts.reduce((n, p) => n + p.length, 0);
  const out = new Uint8Array(total);
  let at = 0;
  for (const p of parts) {
    out.set(p, at);
    at += p.length;
  }
  return out;
}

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

describe('string categories', () => {
  it('categorises URLs/IPs, paths, config keys, crypto, boot logs, versions and secrets', () => {
    expect(categorizeString('https://example.com/path?q=1')).toBe('url');
    expect(categorizeString('192.168.1.1:8080')).toBe('url');
    expect(categorizeString('C:\\Users\\me\\notes.txt')).toBe('path');
    expect(categorizeString('/usr/local/bin/tool')).toBe('path');
    expect(categorizeString('../config/settings.json')).toBe('path');
    expect(categorizeString('MODE=production')).toBe('config');
    expect(categorizeString('timeout: 30')).toBe('config');
    expect(categorizeString('-----BEGIN CERTIFICATE-----')).toBe('crypto');
    expect(categorizeString('-----BEGIN RSA PRIVATE KEY-----')).toBe('secret');
    expect(categorizeString('ssh-rsa AAAAB3NzaC1yc2EAAAADAQABAAABAQ')).toBe('crypto');
    expect(categorizeString('[    0.000000] Linux version 6.1.0')).toBe('boot');
    expect(categorizeString('U-Boot 2024.01')).toBe('boot');
    expect(categorizeString('v1.2.3')).toBe('version');
    expect(categorizeString('version 2.0.1-beta')).toBe('version');
    expect(categorizeString('password=hunter2')).toBe('secret');
    expect(categorizeString('api_key: abcdef1234567890')).toBe('secret');
    expect(categorizeString('AKIAIOSFODNN7EXAMPLE')).toBe('secret');
    expect(categorizeString('just some text')).toBe('other');
    expect(STRING_CATEGORIES.map((c) => c.id)).toEqual([
      'all',
      'url',
      'path',
      'config',
      'crypto',
      'boot',
      'version',
      'secret',
      'other',
    ]);
  });
});

describe('streaming strings scanner', () => {
  function sample(): Uint8Array {
    return concat(
      ascii('HelloWorld'),
      Uint8Array.of(0xff, 0xff),
      Uint8Array.of(0x63, 0x61, 0x66, 0xc3, 0xa9), // café (UTF-8)
      Uint8Array.of(0xff, 0xff),
      utf16('Wide', true),
      Uint8Array.of(0, 0),
      Uint8Array.of(0xff, 0xff),
      utf16('Bear', false),
      Uint8Array.of(0, 0),
      Uint8Array.of(0xff, 0xff),
      ascii('http://example.com/x'),
      Uint8Array.of(0xff, 0xff),
      ascii('abc'),
      Uint8Array.of(0xff, 0xff),
      ascii('password=secret123'),
    );
  }

  it('finds ASCII, UTF-8 and UTF-16 LE/BE strings with offset, byte length and category', async () => {
    const data = sample();
    const out = await scanStrings(memorySource(data), { minLength: 4 });
    const byText = new Map(out.strings.map((s) => [s.text, s]));
    const hello = byText.get('HelloWorld')!;
    expect(hello).toMatchObject({ offset: 0, length: 10, encoding: 'ascii', truncated: false, category: 'other' });
    const cafe = byText.get('café')!;
    expect(cafe).toMatchObject({ offset: 12, length: 5, encoding: 'utf8', truncated: false });
    const wide = byText.get('Wide')!;
    expect(wide).toMatchObject({ length: 8, encoding: 'utf16le', truncated: false });
    const bear = byText.get('Bear')!;
    expect(bear).toMatchObject({ length: 8, encoding: 'utf16be', truncated: false });
    const url = byText.get('http://example.com/x')!;
    expect(url.category).toBe('url');
    const secret = byText.get('password=secret123')!;
    expect(secret.category).toBe('secret');
    expect(byText.has('abc')).toBe(false);
    expect(out.cancelled).toBe(false);
    expect(out.truncated).toBe(false);
    expect(out.scanned).toBe(data.length);
    // Sorted by offset.
    for (let i = 1; i < out.strings.length; i++) expect(out.strings[i]!.offset).toBeGreaterThanOrEqual(out.strings[i - 1]!.offset);
  });

  it('emits the same strings across every small chunk size (crossing boundaries once and whole)', async () => {
    const data = sample();
    const baseline = await scanStrings(memorySource(data), { minLength: 4 });
    for (const chunkSize of [1, 2, 3, 4, 5, 7, 11, 16, 64, 1024]) {
      const out = await scanStrings(memorySource(data), { minLength: 4, chunkSize });
      expect(out.strings, `chunk ${chunkSize}`).toEqual(baseline.strings);
    }
    // A long string split across reads appears exactly once with the right length.
    const reads: Array<[number, number]> = [];
    const long = ascii('A'.repeat(5000));
    const out = await scanStrings(memorySource(long, reads), { minLength: 4, chunkSize: 100 });
    expect(out.strings).toHaveLength(1);
    expect(out.strings[0]).toMatchObject({ offset: 0, length: 5000, truncated: true, encoding: 'ascii' });
    expect(out.strings[0]!.text.length).toBe(STRING_TEXT_CAP);
    expect(out.strings[0]!.text).toBe('A'.repeat(STRING_TEXT_CAP));
    expect(reads.length).toBe(50);
  });

  it('caps long runs at 4096 characters, marks cut, and honours min length and result cap', async () => {
    const long = concat(ascii('B'.repeat(4100)), Uint8Array.of(0), ascii('short'), Uint8Array.of(0), ascii('tny'));
    const out = await scanStrings(memorySource(long), { minLength: 4 });
    expect(out.strings).toHaveLength(2);
    expect(out.strings[0]).toMatchObject({ offset: 0, length: 4100, truncated: true });
    expect(out.strings[0]!.text).toHaveLength(4096);
    expect(out.strings[1]).toMatchObject({ offset: 4101, text: 'short', truncated: false });

    const longerMin = await scanStrings(memorySource(concat(ascii('abcd'), Uint8Array.of(0), ascii('abcdef'))), { minLength: 6 });
    expect(longerMin.strings.map((s) => s.text)).toEqual(['abcdef']);

    const cappedData = concat(
      ...Array.from({ length: 5 }, (_, i) => concat(ascii(`word${i}`), Uint8Array.of(0))),
    );
    const capped = await scanStrings(memorySource(cappedData), { maxStrings: 2 });
    expect(capped.strings).toHaveLength(2);
    expect(capped.truncated).toBe(true);
  });

  it('handles cancellation, empty input, invalid UTF-8 and odd UTF-16 tails without crashing', async () => {
    expect((await scanStrings(memorySource(new Uint8Array(0)))).strings).toEqual([]);
    const invalid = concat(Uint8Array.of(0xc3), ascii('good'), Uint8Array.of(0xe0, 0x80, 0x80), ascii('tail'), Uint8Array.of(0xf0, 0x9f));
    const out = await scanStrings(memorySource(invalid), { minLength: 4, chunkSize: 2 });
    expect(out.strings.map((s) => s.text)).toEqual(['good', 'tail']);
    const oddUtf16 = concat(Uint8Array.of(0xff), utf16('Odd!', true), Uint8Array.of(0x41));
    const u16 = await scanStrings(memorySource(oddUtf16), { minLength: 4, chunkSize: 1 });
    expect(u16.strings.map((s) => [s.text, s.encoding])).toEqual([['Odd!', 'utf16le']]);

    let reads = 0;
    const source: ByteSource = {
      length: 1000,
      async read(start, end) {
        reads++;
        return new Uint8Array(end - start).fill(0x41);
      },
    };
    const cancelled = await scanStrings(source, { chunkSize: 100, cancelled: () => reads >= 3 });
    expect(cancelled.cancelled).toBe(true);
    expect(cancelled.scanned).toBeLessThanOrEqual(300);
  });

  it('reports progress with total and count', async () => {
    const data = sample();
    const progress: Array<[number, number, number]> = [];
    await scanStrings(memorySource(data), {
      chunkSize: 7,
      onProgress: (done, total, count) => progress.push([done, total, count]),
    });
    expect(progress.length).toBeGreaterThan(1);
    expect(progress.at(-1)).toEqual([data.length, data.length, (await scanStrings(memorySource(data))).strings.length]);
    for (const [, total] of progress) expect(total).toBe(data.length);
  });
});

describe('string exports', () => {
  const record = (over: Partial<HexString> = {}): HexString => ({
    offset: 0x10,
    length: 5,
    encoding: 'ascii' as StringEncoding,
    category: 'other',
    text: 'hello',
    truncated: false,
    ...over,
  });

  it('escapes CSV cells and prefixes spreadsheet formula starts', () => {
    expect(csvCell('hello')).toBe('hello');
    expect(csvCell('=2+2')).toBe("'=2+2");
    expect(csvCell('+SUM(A1)')).toBe("'+SUM(A1)");
    expect(csvCell('-1')).toBe("'-1");
    expect(csvCell('@cmd')).toBe("'@cmd");
    expect(csvCell('a,b')).toBe('"a,b"');
    expect(csvCell('a"b')).toBe('"a""b"');
    expect(csvCell('a\nb')).toBe('"a\nb"');
  });

  it('exports text and CSV with all six columns and a cut marker', () => {
    const rows = [
      record(),
      record({ offset: 0x20, length: 7, encoding: 'utf8', category: 'secret', text: '=cmd', truncated: true }),
    ];
    const csv = formatStringsCsv(rows);
    const lines = csv.trimEnd().split('\r\n');
    expect(lines[0]).toBe('offset,address,length,encoding,category,text');
    expect(lines[1]).toBe('0x00000010,—,5,ascii,other,hello');
    expect(lines[2]).toBe("0x00000020,—,7,utf8,secret,'=cmd… [cut]");
    const text = formatStringsText(rows);
    const tlines = text.trimEnd().split('\n');
    expect(tlines[0]).toBe('Offset\tAddress\tLength\tEncoding\tCategory\tText');
    expect(tlines[1]).toBe('0x00000010\t—\t5\tascii\tother\thello');
    expect(tlines[2]).toContain('=cmd… [cut]');
  });
});
