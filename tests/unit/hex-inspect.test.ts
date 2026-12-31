import { describe, expect, it } from 'vitest';
import {
  base64Encode,
  CLIPBOARD_LIMIT,
  copyAsBlob,
  copyAsText,
  type CopyFormat,
} from '../../src/hex/copyas';
import {
  bitsOf,
  decodeDosDateTime,
  decodeSleb128,
  decodeUleb128,
  escapePreview,
  filetimeIso,
  formatFloat,
  formatMac,
  formatIpv4,
  previewUtf16,
  previewUtf8,
  readF16,
  readF32,
  readF64,
  readI8,
  readI16,
  readI24,
  readI32,
  readI64,
  readU8,
  readU16,
  readU24,
  readU32,
  readU64,
  unix32Iso,
  unix64Iso,
} from '../../src/hex/decode';
import {
  applyTransforms,
  parseByteArg,
  parseXorKey,
  rankSingleByteXor,
  TRANSFORM_OPS,
  validateTransformStep,
  type TransformOp,
} from '../../src/hex/transform';
import { BlobSource, type ByteSource } from '../../src/hex/source';

const bytes = (...v: number[]): Uint8Array => Uint8Array.from(v);
const ascii = (s: string): Uint8Array => Uint8Array.from(s, (c) => c.charCodeAt(0));
const text = (b: Uint8Array): string => new TextDecoder().decode(b);

describe('copy-as formats', () => {
  const sample = bytes(0xde, 0xad, 0xbe, 0xef);
  it('formats hex, plain, C, Python, Base64 and text', () => {
    expect(copyAsText(sample, 'hex')).toBe('DE AD BE EF');
    expect(copyAsText(sample, 'plain')).toBe('deadbeef');
    expect(copyAsText(sample, 'python')).toBe('b"\\xde\\xad\\xbe\\xef"');
    expect(copyAsText(sample, 'base64')).toBe('3q2+7w==');
    expect(copyAsText(ascii('hello'), 'text')).toBe('hello');
    expect(copyAsText(sample, 'c')).toBe('const uint8_t data[4] = {\n  0xDE, 0xAD, 0xBE, 0xEF,\n};\n');
    expect(base64Encode(ascii('f'))).toBe('Zg==');
    expect(base64Encode(ascii('fo'))).toBe('Zm8=');
    expect(base64Encode(ascii('foo'))).toBe('Zm9v');
    expect(base64Encode(new Uint8Array(0))).toBe('');
    expect(CLIPBOARD_LIMIT).toBe(1024 * 1024);
  });

  it('builds the same export Blob from many chunks for every format', async () => {
    const data = new Uint8Array(1000).map((_, i) => (i * 37 + 11) & 0xff);
    const source = new BlobSource(new Blob([data]));
    for (const format of ['hex', 'plain', 'c', 'python', 'base64'] as CopyFormat[]) {
      const blob = await copyAsBlob(source, 10, 800, format, 48);
      expect(await blob.text(), format).toBe(copyAsText(data.subarray(10, 800), format));
    }
    // UTF-8 text across chunk boundaries equals decoding the whole slice.
    const utf8 = new TextEncoder().encode('héllo wörld — '.repeat(120));
    const textBlob = await copyAsBlob(new BlobSource(new Blob([utf8])), 0, utf8.length, 'text', 7);
    expect(await textBlob.text()).toBe(new TextDecoder().decode(utf8));
    // Out-of-range ranges clamp and empty ranges are empty.
    expect(await (await copyAsBlob(source, 900, 2000, 'hex')).text()).toBe(copyAsText(data.subarray(900), 'hex'));
    expect(await (await copyAsBlob(source, 50, 50, 'plain')).text()).toBe('');
  });
});

describe('data inspector decoders', () => {
  const b = bytes(0x34, 0x12, 0x56, 0x78, 0x9a, 0xbc, 0xde, 0xf0, 0x11, 0x22);
  it('reads integers and floats at both byte orders with bounds checks', () => {
    expect(readU8(b, 0)).toBe(0x34);
    expect(readU8(b, 10)).toBeUndefined();
    expect(readI8(bytes(0xff))).toBe(-1);
    expect(readI8(bytes(0x80))).toBe(-128);
    expect(readU16(b, 0, true)).toBe(0x1234);
    expect(readU16(b, 0, false)).toBe(0x3412);
    expect(readI16(bytes(0xff, 0xff), 0, true)).toBe(-1);
    expect(readU16(b, 9, true)).toBeUndefined();
    expect(readU24(bytes(0x01, 0x02, 0x03), 0, true)).toBe(0x030201);
    expect(readU24(bytes(0x01, 0x02, 0x03), 0, false)).toBe(0x010203);
    expect(readI24(bytes(0x7f, 0xff, 0xff), 0, true)).toBe(-129);
    expect(readU24(bytes(1, 2), 0, true)).toBeUndefined();
    expect(readU32(bytes(0x78, 0x56, 0x34, 0x12), 0, true)).toBe(0x12345678);
    expect(readI32(bytes(0xff, 0xff, 0xff, 0xff), 0, true)).toBe(-1);
    expect(readI32(bytes(1, 2, 3), 0, true)).toBeUndefined();
    expect(readU64(bytes(1, 0, 0, 0, 0, 0, 0, 0), 0, true)).toBe(1n);
    expect(readI64(bytes(0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff), 0, true)).toBe(-1n);
    expect(readU64(bytes(1, 2, 3, 4, 5, 6, 7), 0, true)).toBeUndefined();

    expect(readF16(bytes(0x00, 0x3c), 0, true)).toBe(1);
    expect(readF16(bytes(0xc0, 0x00), 0, false)).toBe(-2);
    expect(readF16(bytes(0x00, 0x7c), 0, true)).toBe(Infinity);
    expect(Number.isNaN(readF16(bytes(0x01, 0x7c), 0, true))).toBe(true);
    expect(readF16(bytes(0x01, 0x00), 0, true)).toBe(2 ** -24);
    expect(readF16(bytes(0x00, 0x00), 0, true)).toBe(0);
    expect(readF16(bytes(0x00, 0x80), 0, true)).toBe(-0);
    expect(readF16(bytes(1), 0, true)).toBeUndefined();

    const f32 = new Uint8Array(4);
    new DataView(f32.buffer).setFloat32(0, 1.5, true);
    expect(readF32(f32, 0, true)).toBe(1.5);
    const f64 = new Uint8Array(8);
    new DataView(f64.buffer).setFloat64(0, -3.25, true);
    expect(readF64(f64, 0, true)).toBe(-3.25);
    expect(readF32(f32, 2, true)).toBeUndefined();
    expect(formatFloat(Number.NaN)).toBe('NaN');
    expect(formatFloat(-0)).toBe('-0');
    expect(formatFloat(Infinity)).toBe('Infinity');
    expect(bitsOf(0x41)).toBe('01000001');
  });

  it('converts dates honestly and rejects implausible values', () => {
    expect(unix32Iso(0)).toBe('1970-01-01T00:00:00Z');
    expect(unix32Iso(1_700_000_000)).toBe('2023-11-14T22:13:20Z');
    expect(unix32Iso(4_294_967_295)).toBe('2106-02-07T06:28:15Z');
    expect(unix32Iso(7_258_118_401)).toBeUndefined();
    expect(unix64Iso(0n)).toBe('1970-01-01T00:00:00Z');
    expect(unix64Iso(7_258_118_401n)).toBeUndefined();
    expect(unix64Iso(-1n)).toBeUndefined();
    expect(filetimeIso(116_444_736_000_000_000n)).toBe('1970-01-01T00:00:00Z');
    expect(filetimeIso(0n)).toBe('1601-01-01T00:00:00Z');
    expect(filetimeIso(0xffffffffffffffffn)).toBeUndefined();
    // 2024-01-02 03:04:06: date year=44 (2024), month=1, day=2; time 03:04:06
    const date = ((2024 - 1980) << 9) | (1 << 5) | 2;
    const time = (3 << 11) | (4 << 5) | 3;
    expect(decodeDosDateTime(time, date)).toBe('2024-01-02 03:04:06');
    expect(decodeDosDateTime(0, 0)).toBeUndefined();
    expect(decodeDosDateTime(0, (0 << 9) | (13 << 5) | 1)).toBeUndefined();
  });

  it('previews UTF-8/UTF-16, IP/MAC and LEB128 values', () => {
    expect(previewUtf8(ascii('hello world'), 5)).toBe('hello');
    expect(escapePreview('a\x00\nb\x7f')).toBe('a\\x00\\x0Ab\\x7F');
    expect(previewUtf16(bytes(0x68, 0x00, 0x69, 0x00), true)).toBe('hi');
    expect(previewUtf16(bytes(0x00, 0x68, 0x00, 0x69), false)).toBe('hi');
    expect(previewUtf16(bytes(0x68), true)).toBeUndefined();
    expect(previewUtf16(bytes(0x68, 0x00, 0x69), true)).toBe('h');
    expect(formatIpv4(bytes(192, 168, 1, 1))).toBe('192.168.1.1');
    expect(formatIpv4(bytes(1, 2, 3))).toBeUndefined();
    expect(formatMac(bytes(0xaa, 0xbb, 0xcc, 0xdd, 0xee, 0xff))).toBe('aa:bb:cc:dd:ee:ff');
    expect(formatMac(bytes(1, 2, 3, 4, 5))).toBeUndefined();

    expect(decodeUleb128(bytes(0xe5, 0x8e, 0x26))).toEqual({ value: 624485n, bytes: 3 });
    expect(decodeUleb128(bytes(0x80))).toBeUndefined();
    expect(decodeUleb128(bytes(0x80, 0x80, 0x80, 0x80, 0x80, 0x80, 0x80, 0x80, 0x80, 0x80))).toBeUndefined();
    expect(decodeSleb128(bytes(0xc0, 0xbb, 0x78))).toEqual({ value: -123456n, bytes: 3 });
    expect(decodeSleb128(bytes(0x7f))).toEqual({ value: -1n, bytes: 1 });
    expect(decodeSleb128(bytes(0x80))).toBeUndefined();
  });
});

describe('transform preview and XOR finder', () => {
  const run = (input: number[] | Uint8Array, steps: Array<[TransformOp, string]>) =>
    applyTransforms(input instanceof Uint8Array ? input : Uint8Array.from(input), steps.map(([op, arg]) => ({ op, arg })));

  it('applies every transform and chains/reorders them', () => {
    expect([...run([0xde, 0xad, 0xbe, 0xef], [['xor', '0x42']])]).toEqual([0x9c, 0xef, 0xfc, 0xad]);
    expect([...run([0, 1, 2], [['add', '1']])]).toEqual([1, 2, 3]);
    expect([...run([0, 1, 255], [['sub', '1']])]).toEqual([255, 0, 254]);
    expect([...run([0x0f, 0xf0], [['not', '']])]).toEqual([0xf0, 0x0f]);
    expect([...run([0x81], [['rol', '1']])]).toEqual([0x03]);
    expect([...run([0x81], [['ror', '1']])]).toEqual([0xc0]);
    expect([...run([0xab], [['nibble', '']])]).toEqual([0xba]);
    expect([...run([1, 2, 3, 4, 5], [['swap16', '']])]).toEqual([2, 1, 4, 3, 5]);
    expect([...run([1, 2, 3, 4, 5, 6], [['swap32', '']])]).toEqual([4, 3, 2, 1, 5, 6]);
    expect(text(run(ascii('Hello, World!'), [['rot13', '']]))).toBe('Uryyb, Jbeyq!');
    expect(text(run(ascii('Hello'), [['rot47', '']]))).toBe('w6==@');
    expect(text(run(ascii('SGVsbG8='), [['b64decode', '']]))).toBe('Hello');
    expect(text(run(ascii('SGVs\nbG8='), [['b64decode', '']]))).toBe('Hello');
    expect([...run(ascii('abc'), [['xor', 'key']])]).toEqual([...ascii('abc').map((b, i) => b ^ 'key'.charCodeAt(i % 3))]);
    // Steps run in order: XOR 0x42 then NOT differs from NOT then XOR 0x42 in general, and reordering changes results.
    const a = run([0xde, 0xad], [['xor', '0x42'], ['add', '1']]);
    const b = run([0xde, 0xad], [['add', '1'], ['xor', '0x42']]);
    expect([...a]).not.toEqual([...b]);
    expect([...run([0xde, 0xad], [['xor', '0x42'], ['xor', '0x42']])]).toEqual([0xde, 0xad]);
  });

  it('validates step arguments and key parsing', () => {
    expect(parseByteArg('0x42')).toBe(0x42);
    expect(parseByteArg('255')).toBe(255);
    expect(parseByteArg('256')).toBeUndefined();
    expect(parseByteArg('abc')).toBeUndefined();
    expect(parseXorKey('0x42')).toEqual(bytes(0x42));
    expect(parseXorKey('secret')).toEqual(ascii('secret'));
    expect(parseXorKey('')).toBeUndefined();
    expect(parseXorKey('999')).toBeUndefined();
    for (const op of TRANSFORM_OPS) {
      if (op.needsArg) expect(validateTransformStep(op.op, ''), op.op).toBeDefined();
      else expect(validateTransformStep(op.op, ''), op.op).toBeUndefined();
    }
    expect(validateTransformStep('rol', '8')).toBeDefined();
    expect(validateTransformStep('rol', '7')).toBeUndefined();
    expect(validateTransformStep('add', '0x100')).toBeDefined();
    expect(validateTransformStep('xor', 'key')).toBeUndefined();
  });

  it('ranks the single-byte XOR key as a labelled guess', () => {
    const plain = ascii('The quick brown fox jumps over the lazy dog. This is readable English text. ');
    const encoded = plain.map((b) => b ^ 0x42);
    const ranked = rankSingleByteXor(encoded);
    expect(ranked[0]?.key).toBe(0x42);
    expect(ranked.length).toBe(5);
    expect(ranked[0]?.preview).toContain('The quick brown fox');
    expect(ranked[0]!.score).toBeGreaterThan(ranked[1]!.score);
  });
});
