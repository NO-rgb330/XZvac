import { describe, expect, it } from 'vitest';
import {
  ADDRESS_PRESETS,
  NO_ADDRESS,
  addressOf,
  detectAddressMap,
  formatAddress,
  formatOffsetAddress,
  hexWord,
  isLikelyRamWord,
  manualAddressMap,
  offsetOf,
  parseGoTo,
  suggestCortexM,
  type AddressMap,
} from '../../src/hex/address';
import {
  MAX_TEMPLATE_FIELD_LENGTH,
  MAX_TEMPLATE_FIELDS,
  applyTemplate,
  parseTemplate,
  templateFieldSize,
  templateToJson,
  templateToObject,
  type StructureTemplate,
} from '../../src/hex/templates';
import {
  BOOKMARK_COLOURS,
  addBookmark,
  bookmarkColourHex,
  bookmarkContains,
  bookmarkEnd,
  clampBookmarkRange,
  findBookmarkAt,
  makeBookmark,
  newBookmarkId,
  removeBookmark,
  sortBookmarks,
  validateBookmark,
  type Bookmark,
} from '../../src/hex/bookmarks';
import {
  MAX_SESSION_NOTES,
  SESSION_EXT,
  SESSION_FORMAT,
  buildSession,
  parseSession,
  serializeSession,
  sessionFileNameFor,
  sha256Source,
  toSessionFinding,
  verifySessionFile,
  type HexSession,
} from '../../src/hex/session';
import type { ByteSource } from '../../src/hex/source';
import type { Finding } from '../../src/hex/signatures/types';

function sourceOf(data: Uint8Array): ByteSource {
  return {
    length: data.length,
    async read(start, end) {
      const a = Math.max(0, Math.min(start, data.length));
      const b = Math.max(a, Math.min(end, data.length));
      return data.slice(a, b);
    },
  };
}

function bytes(n: number): Uint8Array {
  return new Uint8Array(n);
}

function dv(b: Uint8Array): DataView {
  return new DataView(b.buffer, b.byteOffset, b.byteLength);
}

function putAscii(b: Uint8Array, at: number, text: string): void {
  for (let i = 0; i < text.length; i++) b[at + i] = text.charCodeAt(i);
}

// ------------------------------------------------------------------ address fixtures

function elf64Fixture(): Uint8Array {
  // ELF64 LE ARM: two PT_LOAD segments with a gap between them, plus a PT_NOTE.
  const size = 0x300;
  const b = bytes(size);
  b.set([0x7f, 0x45, 0x4c, 0x46, 2, 1, 1], 0);
  const v = dv(b);
  v.setUint16(16, 2, true); // ET_EXEC
  v.setUint16(18, 40, true); // EM_ARM
  v.setUint32(20, 1, true);
  v.setBigUint64(24, 0x400100n, true);
  v.setBigUint64(32, 64n, true); // e_phoff
  v.setBigUint64(40, 0n, true);
  v.setUint16(52, 64, true);
  v.setUint16(54, 56, true);
  v.setUint16(56, 3, true);
  v.setUint16(58, 64, true);
  const ph = [
    { at: 64, type: 6, off: 0, vaddr: 0x400000, filesz: 0 }, // PT_PHDR ignored
    { at: 120, type: 1, off: 0, vaddr: 0x400000, filesz: 0x200 },
    { at: 176, type: 1, off: 0x280, vaddr: 0x402000, filesz: 0x80 },
  ];
  for (const p of ph) {
    v.setUint32(p.at, p.type, true);
    v.setBigUint64(p.at + 8, BigInt(p.off), true);
    v.setBigUint64(p.at + 16, BigInt(p.vaddr), true);
    v.setBigUint64(p.at + 24, BigInt(p.vaddr), true);
    v.setBigUint64(p.at + 32, BigInt(p.filesz), true);
    v.setBigUint64(p.at + 40, BigInt(p.filesz), true);
    v.setBigUint64(p.at + 48, 0x1000n, true);
  }
  return b;
}

function elf32BeFixture(): Uint8Array {
  const b = bytes(0x100);
  b.set([0x7f, 0x45, 0x4c, 0x46, 1, 2, 1], 0);
  const v = dv(b);
  v.setUint16(16, 2, false);
  v.setUint16(18, 8, false); // MIPS
  v.setUint32(20, 1, false);
  v.setUint32(28, 52, false); // e_phoff
  v.setUint16(42, 32, false);
  v.setUint16(44, 1, false);
  v.setUint32(52, 1, false); // PT_LOAD
  v.setUint32(52 + 4, 0x40, false); // p_offset
  v.setUint32(52 + 8, 0x80400000, false); // p_vaddr
  v.setUint32(52 + 16, 0x80, false); // p_filesz
  return b;
}

function elf64SectionsFixture(addresses: [number, number, number]): Uint8Array {
  // Three sections at e_shoff = 0x40: NOBITS alloc, PROGBITS alloc, PROGBITS non-alloc.
  const b = bytes(0x140);
  b.set([0x7f, 0x45, 0x4c, 0x46, 2, 1, 1], 0);
  const v = dv(b);
  v.setUint16(16, 2, true);
  v.setUint16(18, 40, true);
  v.setBigUint64(40, 0x40n, true); // e_shoff
  v.setUint16(52, 64, true);
  v.setUint16(58, 64, true);
  v.setUint16(60, 3, true);
  const section = (i: number, type: number, flags: bigint, addr: number, off: number, size: number): void => {
    const at = 0x40 + i * 64;
    v.setUint32(at + 4, type, true);
    v.setBigUint64(at + 8, flags, true);
    v.setBigUint64(at + 16, BigInt(addr), true);
    v.setBigUint64(at + 24, BigInt(off), true);
    v.setBigUint64(at + 32, BigInt(size), true);
  };
  section(0, 1, 3n, addresses[0], 0x100, 0x20); // PROGBITS, ALLOC|WRITE
  section(1, 8, 3n, 0x4000, 0x110, 0x10); // NOBITS (ignored)
  section(2, 1, 2n, addresses[1], 0x100, 0x20); // PROGBITS, ALLOC
  section(3 - 1, 1, 0n, 0x5000, 0x120, 0x10); // non-alloc
  void addresses[2];
  return b;
}

function peFixture(plus: boolean): Uint8Array {
  const b = bytes(0x520);
  const v = dv(b);
  b[0] = 0x4d;
  b[1] = 0x5a;
  v.setUint32(0x3c, 0x80, true);
  b.set([0x50, 0x45, 0, 0], 0x80);
  v.setUint16(0x84, plus ? 0x8664 : 0x14c, true);
  v.setUint16(0x86, 2, true);
  v.setUint16(0x94, 0xe0, true);
  const opt = 0x98;
  v.setUint16(opt, plus ? 0x20b : 0x10b, true);
  if (plus) v.setBigUint64(opt + 24, 0x140000000n, true);
  else v.setUint32(opt + 28, 0x400000, true);
  const sec = opt + 0xe0;
  putAscii(b, sec, '.text');
  v.setUint32(sec + 8, 0x300, true);
  v.setUint32(sec + 12, 0x1000, true);
  v.setUint32(sec + 16, 0x200, true);
  v.setUint32(sec + 20, 0x200, true);
  putAscii(b, sec + 40, '.data');
  v.setUint32(sec + 48, 0x400, true);
  v.setUint32(sec + 52, 0x2000, true);
  v.setUint32(sec + 56, 0x100, true);
  v.setUint32(sec + 60, 0x400, true);
  return b;
}

describe('address maps', () => {
  it('formats addresses and uses an em dash for unmapped values', () => {
    expect(NO_ADDRESS).toBe('\u2014');
    expect(formatAddress(undefined)).toBe('\u2014');
    expect(formatAddress(0x08000400)).toBe('0x08000400');
    expect(formatAddress(0)).toBe('0x00000000');
    expect(formatAddress(0x140001234)).toBe('0x0000000140001234');
    expect(hexWord(0x1c0)).toBe('0x000001C0');
    expect(formatOffsetAddress(undefined, 10)).toBe('\u2014');
  });

  it('manual base maps the whole file linearly and nothing outside it', () => {
    const map = manualAddressMap(0x08000000, 0x200);
    expect(map.source).toBe('manual');
    expect(addressOf(map, 0)).toBe(0x08000000);
    expect(addressOf(map, 0x1ff)).toBe(0x080001ff);
    expect(addressOf(map, 0x200)).toBeUndefined();
    expect(formatOffsetAddress(map, 0x200)).toBe('\u2014');
    expect(offsetOf(map, 0x08000040)).toBe(0x40);
    expect(offsetOf(map, 0x07ffffff)).toBeUndefined();
    expect(offsetOf(map, 0x08000200)).toBeUndefined();
    expect(manualAddressMap(0x08000000, 0).segments).toEqual([]);
    expect(addressOf(manualAddressMap(0x08000000, 0), 0)).toBeUndefined();
    expect(manualAddressMap(-1, 10).segments).toEqual([]);
  });

  it('detects ELF64 program headers with gaps left unmapped', async () => {
    const data = elf64Fixture();
    const map = await detectAddressMap(sourceOf(data));
    expect(map).toBeDefined();
    expect(map!.source).toBe('elf');
    expect(map!.detail).toBe('ELF program headers');
    expect(map!.arch).toBe('ARM');
    expect(map!.segments).toEqual([
      { offset: 0, length: 0x200, address: 0x400000 },
      { offset: 0x280, length: 0x80, address: 0x402000 },
    ]);
    expect(addressOf(map, 0)).toBe(0x400000);
    expect(addressOf(map, 0x1ff)).toBe(0x4001ff);
    expect(addressOf(map, 0x200)).toBeUndefined();
    expect(formatOffsetAddress(map, 0x200)).toBe('\u2014');
    expect(addressOf(map, 0x280)).toBe(0x402000);
    expect(addressOf(map, 0x2ff)).toBe(0x40207f);
    expect(offsetOf(map, 0x402010)).toBe(0x290);
    expect(offsetOf(map, 0x401fff)).toBeUndefined();
    expect(offsetOf(map, 0x402080)).toBeUndefined();
    expect(formatOffsetAddress(map, 0x290)).toBe('0x00402010');
  });

  it('clips segments to the real file length', async () => {
    const data = elf64Fixture().slice(0, 0x2a0);
    const map = await detectAddressMap(sourceOf(data));
    expect(map!.segments[1]).toEqual({ offset: 0x280, length: 0x20, address: 0x402000 });
    expect(addressOf(map, 0x2a0)).toBeUndefined();
  });

  it('detects big-endian ELF32', async () => {
    const map = await detectAddressMap(sourceOf(elf32BeFixture()));
    expect(map!.arch).toBe('MIPS');
    expect(map!.segments).toEqual([{ offset: 0x40, length: 0x80, address: 0x80400000 }]);
    expect(addressOf(map, 0x50)).toBe(0x80400010);
    expect(offsetOf(map, 0x80400010)).toBe(0x50);
  });

  it('falls back to allocated sections when there are no program headers', async () => {
    const map = await detectAddressMap(sourceOf(elf64SectionsFixture([0x20000000, 0, 0])));
    expect(map!.detail).toBe('ELF sections');
    expect(map!.arch).toBe('ARM');
    expect(map!.segments).toEqual([{ offset: 0x100, length: 0x20, address: 0x20000000 }]);
    expect(addressOf(map, 0x110)).toBe(0x20000010);
    expect(addressOf(map, 0)).toBeUndefined(); // header itself has no section mapping
  });

  it('does not invent an address map for relocatable ELFs with zero section addresses', async () => {
    const map = await detectAddressMap(sourceOf(elf64SectionsFixture([0, 0, 0])));
    expect(map).toBeUndefined();
  });

  it('detects PE32 image base plus section virtual addresses', async () => {
    const map = await detectAddressMap(sourceOf(peFixture(false)));
    expect(map!.source).toBe('pe');
    expect(map!.detail).toBe('PE image base + sections');
    expect(map!.arch).toBe('x86');
    expect(map!.segments).toEqual([
      { offset: 0x200, length: 0x200, address: 0x401000, name: '.text' },
      { offset: 0x400, length: 0x100, address: 0x402000, name: '.data' },
    ]);
    expect(addressOf(map, 0x200)).toBe(0x401000);
    expect(addressOf(map, 0x3ff)).toBe(0x4011ff);
    expect(addressOf(map, 0x400)).toBe(0x402000);
    expect(addressOf(map, 0)).toBeUndefined();
    expect(offsetOf(map, 0x402010)).toBe(0x410);
    expect(formatOffsetAddress(map, 0x500)).toBe('\u2014');
  });

  it('detects PE32+ with a 64-bit image base', async () => {
    const map = await detectAddressMap(sourceOf(peFixture(true)));
    expect(map!.arch).toBe('x86-64');
    expect(addressOf(map, 0x200)).toBe(0x140001000);
    expect(formatOffsetAddress(map, 0x200)).toBe('0x0000000140001000');
    expect(offsetOf(map, 0x140002010)).toBe(0x410);
  });

  it('returns undefined for unrelated, truncated or malformed headers without throwing', async () => {
    expect(await detectAddressMap(sourceOf(bytes(0)))).toBeUndefined();
    expect(await detectAddressMap(sourceOf(bytes(15)))).toBeUndefined();
    expect(await detectAddressMap(sourceOf(Uint8Array.from([1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16])))).toBeUndefined();
    for (const cut of [4, 8, 16, 32, 52, 60, 64]) {
      expect(await detectAddressMap(sourceOf(elf64Fixture().slice(0, cut)))).toBeUndefined();
      expect(await detectAddressMap(sourceOf(peFixture(false).slice(0, cut)))).toBeUndefined();
    }
    // A file cut off later may still expose complete headers; any map must stay inside it.
    for (const cut of [100, 200, 300, 376, 0x200, 0x300, 0x400]) {
      const data = elf64Fixture().slice(0, cut);
      const map = await detectAddressMap(sourceOf(data));
      if (map) for (const seg of map.segments) expect(seg.offset + seg.length).toBeLessThanOrEqual(cut);
      const pe = peFixture(false).slice(0, cut);
      const peMap = await detectAddressMap(sourceOf(pe));
      if (peMap) for (const seg of peMap.segments) expect(seg.offset + seg.length).toBeLessThanOrEqual(cut);
    }
    // Random noise that begins with an ELF magic never throws.
    let s = 12345;
    const rand = () => {
      s = (s * 1103515245 + 12345) >>> 0;
      return s & 0xff;
    };
    for (let i = 0; i < 300; i++) {
      const data = bytes(4 + (rand() % 300));
      for (let j = 0; j < data.length; j++) data[j] = rand();
      const which = i % 3;
      if (which === 0) data.set([0x7f, 0x45, 0x4c, 0x46], 0);
      else if (which === 1) data.set([0x4d, 0x5a], 0);
      const map = await detectAddressMap(sourceOf(data));
      if (map) {
        expect(map.segments.length).toBeGreaterThan(0);
        for (const seg of map.segments) {
          expect(seg.offset).toBeGreaterThanOrEqual(0);
          expect(seg.length).toBeGreaterThan(0);
          expect(seg.offset + seg.length).toBeLessThanOrEqual(data.length);
          expect(Number.isSafeInteger(seg.address)).toBe(true);
        }
      }
    }
  });

  it('offers labelled presets that may not match the user chip', () => {
    expect(ADDRESS_PRESETS.length).toBeGreaterThanOrEqual(4);
    const bases = ADDRESS_PRESETS.map((p) => p.base);
    expect(bases).toContain(0x08000000);
    for (const preset of ADDRESS_PRESETS) {
      expect(preset.label).toMatch(/0x[0-9A-F]{8}/);
      expect(preset.note.toLowerCase()).toContain('may not match');
    }
    expect(ADDRESS_PRESETS.find((p) => p.base === 0x08000000)!.label).toMatch(/STM32 flash/);
  });
});

describe('raw Cortex-M vector-table suggestion', () => {
  function vectors(sp: number, reset: number): Uint8Array {
    const b = bytes(16);
    const v = dv(b);
    v.setUint32(0, sp >>> 0, true);
    v.setUint32(4, reset >>> 0, true);
    return b;
  }

  it('suggests a base when word 0 looks like SP and word 1 is an odd in-image address', () => {
    const s = suggestCortexM(vectors(0x20001000, 0x080001c1), 0x400);
    expect(s).toBeDefined();
    expect(s!.base).toBe(0x08000000);
    expect(s!.label).toMatch(/STM32 flash/);
    expect(s!.sp).toBe(0x20001000);
    expect(s!.reset).toBe(0x080001c1);
    expect(s!.resetTarget).toBe(0x080001c0);
    expect(s!.resetOffset).toBe(0x1c0);
    expect(s!.reasons.length).toBeGreaterThanOrEqual(3);
    expect(s!.reasons.join(' ')).toContain('0x20001000');
    expect(s!.reasons.join(' ')).toContain('Thumb bit');
    expect(s!.reasons.join(' ').toLowerCase()).toContain('nothing has been applied');
  });

  it('matches the zero-based and manual bases when the reset target lands there', () => {
    const zero = suggestCortexM(vectors(0x20000400, 0x00000101), 0x200);
    expect(zero!.base).toBe(0);
    expect(zero!.base).toBe(0x00000000);
    expect(zero!.resetOffset).toBe(0x100);
    const manual = suggestCortexM(vectors(0x20000400, 0x08020101), 0x200, 0x08020000);
    expect(manual!.base).toBe(0x08020000);
    expect(manual!.label).toBe('Base 0x08020000');
    expect(manual!.resetOffset).toBe(0x100);
    const presetManual = suggestCortexM(vectors(0x20000400, 0x08000101), 0x200, 0x08000000);
    expect(presetManual!.base).toBe(0x08000000);
    expect(presetManual!.label).toMatch(/STM32 flash/);
  });

  it('rejects vectors that do not fit the pattern', () => {
    expect(suggestCortexM(vectors(0x08000000, 0x08000101), 0x200)).toBeUndefined(); // SP in flash
    expect(suggestCortexM(vectors(0x20000002, 0x08000101), 0x200)).toBeUndefined(); // misaligned SP
    expect(suggestCortexM(vectors(0x20001000, 0x08000100), 0x200)).toBeUndefined(); // even reset
    expect(suggestCortexM(vectors(0x20001000, 0x08000101), 0x10)).toBeUndefined(); // target past the image
    expect(suggestCortexM(vectors(0x20001000, 0xffffffff), 0x200)).toBeUndefined();
    expect(suggestCortexM(vectors(0xffffffff, 0xffffffff), 0x200)).toBeUndefined();
    expect(suggestCortexM(vectors(0x20001000, 0x08000101).slice(0, 6), 0x200)).toBeUndefined();
    expect(suggestCortexM(new Uint8Array(0), 0)).toBeUndefined();
    expect(isLikelyRamWord(0x20000000)).toBe(true);
    expect(isLikelyRamWord(0x10000000)).toBe(true);
    expect(isLikelyRamWord(0x3ffffffc)).toBe(true);
    expect(isLikelyRamWord(0x40000000)).toBe(false);
    expect(isLikelyRamWord(0x0ffffffc)).toBe(false);
    expect(isLikelyRamWord(0x20000001)).toBe(false);
  });
});

describe('Go to with addresses', () => {
  it('accepts @address and maps it through the active map', () => {
    const map = manualAddressMap(0x08000000, 0x100);
    const hit = parseGoTo('@0x08000020', { length: 0x100, map });
    expect(hit).toEqual({ ok: true, offset: 0x20, address: 0x08000020 });
    const upper = parseGoTo('  @0X0800002A  ', { length: 0x100, map });
    expect(upper).toEqual({ ok: true, offset: 0x2a, address: 0x0800002a });
    const miss = parseGoTo('@0x08000200', { length: 0x100, map });
    expect(miss.ok).toBe(false);
    if (!miss.ok) expect(miss.error).toMatch(/not mapped to this file/);
    const elf: AddressMap = {
      source: 'elf',
      detail: 'ELF program headers',
      segments: [{ offset: 0, length: 0x10, address: 0x1000 }],
    };
    expect(parseGoTo('@0x1008', { length: 0x10, map: elf })).toEqual({ ok: true, offset: 8, address: 0x1008 });
    expect(parseGoTo('@0x2000', { length: 0x10, map: elf }).ok).toBe(false);
  });

  it('explains missing or malformed addresses and keeps plain offset expressions working', () => {
    expect(parseGoTo('', { length: 16 }).ok).toBe(false);
    expect(parseGoTo('@', { length: 16 }).ok).toBe(false);
    expect(parseGoTo('@nope', { length: 16 }).ok).toBe(false);
    const noMap = parseGoTo('@0x1000', { length: 16 });
    expect(noMap.ok).toBe(false);
    if (!noMap.ok) expect(noMap.error).toMatch(/No address mapping/);
    expect(parseGoTo('0x400', { length: 0x1000 })).toEqual({ ok: true, offset: 0x400 });
    expect(parseGoTo('1024', { length: 0x1000 })).toEqual({ ok: true, offset: 1024 });
    expect(parseGoTo('+0x20', { length: 0x1000, current: 0x10 })).toEqual({ ok: true, offset: 0x30 });
    expect(parseGoTo('-16', { length: 0x1000, current: 0x20 })).toEqual({ ok: true, offset: 0x10 });
    expect(parseGoTo('end-512', { length: 0x1000 })).toEqual({ ok: true, offset: 0xe00 });
    const bad = parseGoTo('not-a-number', { length: 0x1000 });
    expect(bad.ok).toBe(false);
    if (!bad.ok) expect(bad.error).toMatch(/0x400/);
  });
});

// ------------------------------------------------------------------ templates

const CONFIG_TEMPLATE = JSON.stringify({
  name: 'Config header',
  endian: 'little',
  fields: [
    { name: 'magic', type: 'bytes', length: 4 },
    { name: 'version', type: 'u16' },
    { name: 'flags', type: 'u16' },
    { name: 'size', type: 'u32' },
    { name: 'label', type: 'string', length: 16 },
  ],
});

function configBytes(): Uint8Array {
  const b = bytes(32);
  b.set([0xde, 0xad, 0xbe, 0xef], 0);
  const v = dv(b);
  v.setUint16(4, 0x0201, true);
  v.setUint16(6, 0x0004, true);
  v.setUint32(8, 0x12345678, true);
  putAscii(b, 12, 'sensor-01');
  return b;
}

function parseOk(text: string | unknown): StructureTemplate {
  const parsed = parseTemplate(text);
  if (!parsed.ok) throw new Error(parsed.error);
  return parsed.template;
}

describe('structure templates', () => {
  it('parses the documented example strictly', () => {
    const t = parseOk(CONFIG_TEMPLATE);
    expect(t.name).toBe('Config header');
    expect(t.endian).toBe('little');
    expect(t.size).toBe(28);
    expect(t.fields).toEqual([
      { name: 'magic', type: 'bytes', length: 4 },
      { name: 'version', type: 'u16' },
      { name: 'flags', type: 'u16' },
      { name: 'size', type: 'u32' },
      { name: 'label', type: 'string', length: 16 },
    ]);
    expect(t.fields.map(templateFieldSize)).toEqual([4, 2, 2, 4, 16]);
    expect(parseOk(templateToObject(t))).toEqual(t);
    expect(parseOk(JSON.stringify(templateToObject(t)))).toEqual(t);
    expect(JSON.parse(templateToJson(t))).toEqual(templateToObject(t));
  });

  it('applies the template and reports absolute field offsets, values and truncation', () => {
    const t = parseOk(CONFIG_TEMPLATE);
    const app = applyTemplate(configBytes(), t, 0x100);
    expect(app.template).toBe('Config header');
    expect(app.offset).toBe(0x100);
    expect(app.size).toBe(28);
    expect(app.truncated).toBe(false);
    expect(app.fields.map((f) => f.name)).toEqual(['magic', 'version', 'flags', 'size', 'label']);
    expect(app.fields.map((f) => f.offset)).toEqual([0x100, 0x104, 0x106, 0x108, 0x10c]);
    expect(app.fields[0]!.display).toBe('DE AD BE EF');
    expect(app.fields[0]!.hex).toBe('DE AD BE EF');
    expect(app.fields[1]!.display).toBe('0x0201 (513)');
    expect(app.fields[2]!.display).toBe('0x0004 (4)');
    expect(app.fields[3]!.display).toBe('0x12345678 (305419896)');
    expect(app.fields[4]!.display).toBe('sensor-01');

    const cut = applyTemplate(configBytes().slice(0, 10), t, 0);
    expect(cut.truncated).toBe(true);
    expect(cut.fields[0]!.display).toBe('DE AD BE EF');
    expect(cut.fields[1]!.display).toBe('0x0201 (513)');
    expect(cut.fields[2]!.display).toBe('0x0004 (4)');
    expect(cut.fields[3]!.display).toBe('\u2014'); // needs bytes 8..12 but only 10 exist
    expect(cut.fields[3]!.hex).toBeUndefined();
    expect(cut.fields[4]!.display).toBe('\u2014');
    expect(cut.fields[4]!.offset).toBe(12);
    expect(() => applyTemplate(configBytes(), t, -1)).toThrow();
  });

  it('decodes every integer, float, bytes and string type in both byte orders', () => {
    const little = parseOk({
      name: 'all little',
      endian: 'little',
      fields: [
        { name: 'u8', type: 'u8' }, { name: 'i8', type: 'i8' },
        { name: 'u16', type: 'u16' }, { name: 'i16', type: 'i16' },
        { name: 'u24', type: 'u24' }, { name: 'i24', type: 'i24' },
        { name: 'u32', type: 'u32' }, { name: 'i32', type: 'i32' },
        { name: 'u64', type: 'u64' }, { name: 'i64', type: 'i64' },
        { name: 'f32', type: 'f32' }, { name: 'f64', type: 'f64' },
        { name: 'bytes', type: 'bytes', length: 3 }, { name: 'string', type: 'string', length: 6 },
      ],
    });
    expect(little.size).toBe(1 + 1 + 2 + 2 + 3 + 3 + 4 + 4 + 8 + 8 + 4 + 8 + 3 + 6);
    const b = bytes(little.size);
    const v = dv(b);
    let at = 0;
    const u8 = (n: number) => { v.setUint8(at, n); at += 1; };
    const i8 = (n: number) => { v.setInt8(at, n); at += 1; };
    const u16 = (n: number) => { v.setUint16(at, n, true); at += 2; };
    const i16 = (n: number) => { v.setInt16(at, n, true); at += 2; };
    const u24 = (n: number) => { v.setUint8(at, n & 0xff); v.setUint8(at + 1, (n >> 8) & 0xff); v.setUint8(at + 2, (n >> 16) & 0xff); at += 3; };
    const u32 = (n: number) => { v.setUint32(at, n, true); at += 4; };
    const i32 = (n: number) => { v.setInt32(at, n, true); at += 4; };
    const u64 = (n: bigint) => { v.setBigUint64(at, n, true); at += 8; };
    const i64 = (n: bigint) => { v.setBigInt64(at, n, true); at += 8; };
    const f32 = (n: number) => { v.setFloat32(at, n, true); at += 4; };
    const f64 = (n: number) => { v.setFloat64(at, n, true); at += 8; };
    u8(0xfe);
    i8(-2);
    u16(0xbeef);
    i16(-1234);
    u24(0xabcdef);
    u24(((-5) >>> 0) & 0xffffff); // i24: 0xFFFFFB
    u32(0xdeadbeef);
    i32(-2147483648);
    u64(0xffffffffffffffffn);
    i64(-9007199254740993n);
    f32(1.5);
    f64(-0.25);
    b.set([0x00, 0x7f, 0xff], at); at += 3;
    b.set([0x41, 0x42, 0x00, 0x01, 0x43, 0x00], at); at += 6;
    const app = applyTemplate(b, little, 0);
    const byName = Object.fromEntries(app.fields.map((f) => [f.name, f.display]));
    expect(byName.u8).toBe('0xFE (254)');
    expect(byName.i8).toBe('-2 (0xFE)');
    expect(byName.u16).toBe('0xBEEF (48879)');
    expect(byName.i16).toBe('-1234 (0xFB2E)');
    expect(byName.u24).toBe('0xABCDEF (11259375)');
    expect(byName.i24).toBe('-5 (0xFFFFFB)');
    expect(byName.u32).toBe('0xDEADBEEF (3735928559)');
    expect(byName.i32).toBe('-2147483648 (0x80000000)');
    expect(byName.u64).toBe('0xFFFFFFFFFFFFFFFF (18446744073709551615)');
    expect(byName.i64).toBe('-9007199254740993 (0xFFFFFFFF7FFFFFFFFF)'.replace('0xFFFFFFFF7FFFFFFFFF', '0xFFDFFFFFFFFFFFFF'));
    expect(byName.f32).toBe('1.5');
    expect(byName.f64).toBe('-0.25');
    expect(byName.bytes).toBe('00 7F FF');
    expect(byName.string).toBe('AB\u00b7\u0001C'.replace('\u0001', '\u00b7'));

    // Big-endian 16/32/float fields.
    const big = parseOk({
      name: 'big',
      endian: 'big',
      fields: [{ name: 'v', type: 'u16' }, { name: 'w', type: 'u32' }, { name: 'f', type: 'f32' }],
    });
    const bb = bytes(10);
    const bv = dv(bb);
    bv.setUint16(0, 0x0102, false);
    bv.setUint32(2, 0x11223344, false);
    bv.setFloat32(6, 2.5, false);
    const bigApp = applyTemplate(bb, big, 0);
    expect(bigApp.fields[0]!.display).toBe('0x0102 (258)');
    expect(bigApp.fields[1]!.display).toBe('0x11223344 (287454020)');
    expect(bigApp.fields[2]!.display).toBe('2.5');
    // A negative big-endian integer.
    const negBig = parseOk({ name: 'neg', endian: 'big', fields: [{ name: 'n', type: 'i24' }] });
    const nb = Uint8Array.from([0xff, 0xff, 0xfe]);
    expect(applyTemplate(nb, negBig).fields[0]!.display).toBe('-2 (0xFFFFFE)');
    // NaN and infinity stay readable.
    const floats = parseOk({ name: 'nan', endian: 'little', fields: [{ name: 'n', type: 'f32' }, { name: 'inf', type: 'f64' }] });
    const fb = bytes(12);
    const fv = dv(fb);
    fv.setFloat32(0, Number.NaN, true);
    fv.setFloat64(4, Number.POSITIVE_INFINITY, true);
    expect(applyTemplate(fb, floats).fields.map((f) => f.display)).toEqual(['NaN', 'Infinity']);
  });

  it('truncates long byte and string displays without throwing', () => {
    const t = parseOk({ name: 'long', endian: 'little', fields: [{ name: 'b', type: 'bytes', length: 2000 }, { name: 's', type: 'string', length: 200 }] });
    const raw = bytes(2200);
    raw.fill(0x41, 0, 2000);
    raw.fill(0x42, 2000, 2200);
    const app = applyTemplate(raw, t, 0);
    expect(app.fields[0]!.display.length).toBeLessThan(300);
    expect(app.fields[0]!.display).toContain('(2000 bytes)');
    expect(app.fields[0]!.hex).toBeUndefined();
    expect(app.fields[1]!.display.endsWith('\u2026')).toBe(true);
    expect(app.fields[1]!.display.length).toBeLessThanOrEqual(81);
    const empty = parseOk({ name: 'empty', endian: 'little', fields: [{ name: 's', type: 'string', length: 4 }] });
    expect(applyTemplate(bytes(4), empty).fields[0]!.display).toBe('(empty)');
  });

  it('rejects unknown keys, expressions and bad values with clear errors', () => {
    const base = { name: 'Cfg', endian: 'little', fields: [{ name: 'x', type: 'u8' }] };
    const cases: Array<[unknown, RegExp]> = [
      ['not json', /not valid JSON/],
      ['[]', /must be a JSON object/],
      [{ ...base, extra: 1 }, /unknown key 'extra'/i],
      [{ ...base, endian: 'middle' }, /endian/],
      [{ ...base, endian: undefined }, /endian/],
      [{ ...base, name: '' }, /name/],
      [{ ...base, name: 7 }, /name/],
      [{ ...base, name: 'x'.repeat(81) }, /name/],
      [{ ...base, name: 'a\u0001b' }, /name/],
      [{ ...base, fields: 'x' }, /fields must be a list/],
      [{ ...base, fields: [] }, /at least one field/],
      [{ ...base, fields: Array.from({ length: MAX_TEMPLATE_FIELDS + 1 }, (_, i) => ({ name: `f${i}`, type: 'u8' })) }, /at most/],
      [{ ...base, fields: [null] }, /must be an object/],
      [{ ...base, fields: [{ name: 'x', type: 'u8', expr: '1+1' }] }, /unknown key 'expr'/],
      [{ ...base, fields: [{ name: 'x', type: 'u8', length: 2 }] }, /must not have a length/],
      [{ ...base, fields: [{ name: 'x', type: 'bytes' }] }, /needs an integer length/],
      [{ ...base, fields: [{ name: 'x', type: 'string', length: 0 }] }, /needs an integer length/],
      [{ ...base, fields: [{ name: 'x', type: 'string', length: -1 }] }, /needs an integer length/],
      [{ ...base, fields: [{ name: 'x', type: 'string', length: 1.5 }] }, /needs an integer length/],
      [{ ...base, fields: [{ name: 'x', type: 'string', length: MAX_TEMPLATE_FIELD_LENGTH + 1 }] }, /needs an integer length/],
      [{ ...base, fields: [{ name: 'x', type: 'u32 + 1' }] }, /is not supported/],
      [{ ...base, fields: [{ name: 'x', type: 'exec' }] }, /is not supported/],
      [{ ...base, fields: [{ name: 'x', type: 'U32' }] }, /is not supported/],
      [{ ...base, fields: [{ name: 'x', type: 'u8' }, { name: 'x', type: 'u16' }] }, /used more than once/],
      [{ ...base, fields: [{ name: '', type: 'u8' }] }, /Field 1 name/],
      [{ ...base, fields: [{ name: 'a b', type: 'u8' }, { name: 2, type: 'u8' }] }, /Field 2 name/],
      [{ ...base, fields: Array.from({ length: 17 }, (_, i) => ({ name: `f${i}`, type: 'bytes', length: MAX_TEMPLATE_FIELD_LENGTH })) }, /larger than/],
      ['x'.repeat(256 * 1024 + 1), /too large/],
    ];
    for (const [input, pattern] of cases) {
      const out = parseTemplate(input);
      expect(out.ok, `expected failure for ${typeof input === 'string' ? input.slice(0, 60) : JSON.stringify(input).slice(0, 80)}`).toBe(false);
      if (!out.ok) expect(out.error).toMatch(pattern);
    }
    // A template at the size limit is accepted when all fields are valid.
    const many = parseOk({
      name: 'sixteen big fields',
      endian: 'little',
      fields: Array.from({ length: 16 }, (_, i) => ({ name: `f${i}`, type: 'bytes', length: 65536 })),
    });
    expect(many.size).toBe(16 * 65536);
    expect(parseTemplate(JSON.stringify(base)).ok).toBe(true);
  });
});

// ------------------------------------------------------------------ bookmarks

function bm(over: Partial<Bookmark> = {}): Bookmark {
  return { id: 'bm-1', offset: 16, length: 8, name: 'Header', note: '', colour: 'yellow', ...over };
}

describe('bookmarks', () => {
  it('clamps ranges to the file and fills in defaults', () => {
    expect(clampBookmarkRange(10, 5, 100)).toEqual({ offset: 10, length: 5 });
    expect(clampBookmarkRange(-5, 5, 100)).toEqual({ offset: 0, length: 5 });
    expect(clampBookmarkRange(98, 10, 100)).toEqual({ offset: 98, length: 2 });
    expect(clampBookmarkRange(500, 10, 100)).toEqual({ offset: 99, length: 1 });
    expect(clampBookmarkRange(0, 0, 100)).toEqual({ offset: 0, length: 1 });
    expect(clampBookmarkRange(0, 5, 0)).toBeUndefined();
    expect(clampBookmarkRange(Number.NaN, 5, 10)).toBeUndefined();
    const made = makeBookmark({ offset: 4, length: 0 }, 10);
    expect(made).toMatchObject({ offset: 4, length: 1, name: 'Bookmark', note: '', colour: 'yellow' });
    expect(made.id).toMatch(/^bm-/);
    const custom = makeBookmark({ offset: 1, length: 2, name: '  Vector table  ', note: 'line1\nline2', colour: 'green', id: 'fixed_id-9' }, 10);
    expect(custom).toEqual({ id: 'fixed_id-9', offset: 1, length: 2, name: 'Vector table', note: 'line1\nline2', colour: 'green' });
    // Unsafe or unknown ids are replaced with a fresh one.
    expect(makeBookmark({ offset: 0, length: 1, id: 'bad id!' }, 10).id).not.toBe('bad id!');
    expect(makeBookmark({ offset: 0, length: 1, colour: 'pink' as never }, 10).colour).toBe('yellow');
    expect(() => makeBookmark({ offset: 0, length: 1 }, 0)).toThrow(/empty/);
    expect(() => makeBookmark({ offset: 0, length: 1, name: 'x'.repeat(121) }, 10)).toThrow(/at most 120/);
    expect(() => makeBookmark({ offset: 0, length: 1, name: 'a\tb' }, 10)).toThrow(/control/);
    expect(() => makeBookmark({ offset: 0, length: 1, note: 'n'.repeat(2001) }, 10)).toThrow(/at most 2000/);
    expect(newBookmarkId()).not.toBe(newBookmarkId());
  });

  it('lists, sorts, finds and removes bookmarks', () => {
    const a = bm({ id: 'a', offset: 0, length: 100 });
    const b = bm({ id: 'b', offset: 10, length: 20, name: 'B' });
    const c = bm({ id: 'c', offset: 15, length: 5, name: 'C' });
    const list = addBookmark(addBookmark([a], b), c);
    expect(list.map((x) => x.id)).toEqual(['a', 'b', 'c']);
    expect(sortBookmarks([c, a, b]).map((x) => x.id)).toEqual(['a', 'b', 'c']);
    expect(bookmarkContains(b, 10)).toBe(true);
    expect(bookmarkContains(b, 30)).toBe(false);
    expect(bookmarkEnd(c)).toBe(20);
    // Narrowest range containing 16 wins (b contains 16 and a does too; c is narrower).
    expect(findBookmarkAt(list, 16)!.id).toBe('c');
    expect(findBookmarkAt(list, 11)!.id).toBe('b');
    expect(findBookmarkAt(list, 5)!.id).toBe('a');
    expect(findBookmarkAt(list, 200)).toBeUndefined();
    expect(removeBookmark(list, 'b').map((x) => x.id)).toEqual(['a', 'c']);
    expect(() => addBookmark(list, { ...a })).toThrow(/already exists/);
    expect(BOOKMARK_COLOURS.length).toBeGreaterThanOrEqual(5);
    for (const colour of BOOKMARK_COLOURS) expect(bookmarkColourHex(colour.id)).toBe(colour.hex);
  });

  it('validates bookmarks strictly for session files', () => {
    expect(validateBookmark(bm())).toEqual({ ok: true, bookmark: bm() });
    expect(validateBookmark(bm({ note: 'line1\nline2\ttab' })).ok).toBe(true);
    const bad: Array<[unknown, RegExp]> = [
      [null, /must be an object/],
      [[], /must be an object/],
      [{ ...bm(), extra: true }, /unknown key 'extra'/],
      [(() => { const { note: _n, ...rest } = bm(); return rest; })(), /missing 'note'/],
      [bm({ id: 'bad id' }), /id must be/],
      [bm({ id: '' }), /id must be/],
      [bm({ offset: -1 }), /offset must be/],
      [bm({ offset: 1.5 }), /offset must be/],
      [bm({ offset: '16' as never }), /offset must be/],
      [bm({ length: 0 }), /length must be/],
      [bm({ length: Number.MAX_SAFE_INTEGER }), /range is too large/],
      [bm({ name: '   ' }), /name must be/],
      [bm({ name: 'x'.repeat(121) }), /name must be/],
      [bm({ name: 'a\u0007b' }), /name must not contain control/],
      [bm({ note: 'a\u0000b' }), /note must not contain control/],
      [bm({ note: 5 as never }), /note must be/],
      [bm({ note: 'n'.repeat(2001) }), /note must be/],
      [bm({ colour: 'teal' as never }), /colour must be one of/],
    ];
    for (const [input, pattern] of bad) {
      const out = validateBookmark(input);
      expect(out.ok, JSON.stringify(input)).toBe(false);
      if (!out.ok) expect(out.error).toMatch(pattern);
    }
  });
});

// ------------------------------------------------------------------ sessions

function sampleFinding(over: Partial<Finding> = {}): Finding {
  return {
    offset: 0x100,
    length: 0x40,
    type: 'PNG image',
    confidence: 'high',
    reasons: ['magic IHDR', 'CRC ok'],
    meta: { width: 128, height: 64, version: 1.5, note: 'payload' },
    fields: [{ name: 'IHDR length', offset: 8, size: 4 }],
    headerLength: 33,
    ...over,
  };
}

function sampleSession(over: { bookmarks?: Bookmark[]; templates?: StructureTemplate[]; findings?: Finding[] } = {}): HexSession {
  const template = parseOk(CONFIG_TEMPLATE);
  return buildSession({
    file: { name: 'firmware.bin', size: 0x400, sha256: 'a'.repeat(64) },
    baseAddress: 0x08000000,
    architecture: 'ARM',
    notes: 'Bootloader notes\nsecond line',
    bookmarks: over.bookmarks ?? [bm(), bm({ id: 'bm-2', offset: 0x200, length: 0x20, name: 'Table', note: 'look here', colour: 'blue' })],
    templates: over.templates ?? [template],
    findings: over.findings ?? [sampleFinding()],
    savedAt: '2027-01-01T00:00:00.000Z',
  });
}

function wireFinding(over: Partial<Finding> = {}): Finding {
  return toSessionFinding(sampleFinding(over));
}

describe('sessions', () => {
  it('builds a session that serialises and reloads identically', () => {
    const session = sampleSession();
    expect(session.format).toBe('xzvac-hex-session');
    expect(session.version).toBe(1);
    expect(session.file).toEqual({ name: 'firmware.bin', size: 0x400, sha256: 'a'.repeat(64) });
    expect(session.baseAddress).toBe(0x08000000);
    expect(session.architecture).toBe('ARM');
    expect(session.notes).toContain('Bootloader notes');
    expect(session.bookmarks).toHaveLength(2);
    expect(session.templates).toEqual([parseOk(CONFIG_TEMPLATE)]);
    // UI-only finding fields are dropped; metadata stays.
    expect(session.findings).toHaveLength(1);
    expect(session.findings[0]).toEqual({
      offset: 0x100,
      length: 0x40,
      type: 'PNG image',
      confidence: 'high',
      reasons: ['magic IHDR', 'CRC ok'],
      meta: { width: 128, height: 64, version: 1.5, note: 'payload' },
    });
    expect('fields' in session.findings[0]!).toBe(false);
    expect('headerLength' in session.findings[0]!).toBe(false);

    const text = serializeSession(session);
    expect(text.endsWith('\n')).toBe(true);
    const raw = JSON.parse(text) as Record<string, unknown>;
    expect(Object.keys(raw).sort()).toEqual(
      ['architecture', 'baseAddress', 'bookmarks', 'file', 'findings', 'format', 'notes', 'savedAt', 'templates', 'version'].sort(),
    );
    // No file bytes or extracted strings are stored: findings only carry metadata.
    expect(Object.keys((raw.findings as Array<Record<string, unknown>>)[0]!).sort()).toEqual(['confidence', 'length', 'meta', 'offset', 'reasons', 'type']);
    expect(text).not.toMatch(/base64|data:image/i);

    const parsed = parseSession(text);
    expect(parsed.ok).toBe(true);
    if (!parsed.ok) return;
    expect(parsed.session).toEqual(session);
    // Reloading twice stays identical (canonical form is stable).
    expect(serializeSession(parsed.session)).toBe(text);
  });

  it('supports a null base address, empty collections and optional finding parts', () => {
    const session = buildSession({
      file: { name: 'x.bin', size: 0, sha256: '0'.repeat(64) },
      baseAddress: null,
      notes: '',
      bookmarks: [],
      templates: [parseOk({ name: 'tiny', endian: 'big', fields: [{ name: 'a', type: 'u8' }] })],
      findings: [{ offset: 0, type: 'ascii', confidence: 'low', reasons: [], meta: {} }],
      savedAt: '2027-02-03T04:05:06.000Z',
    });
    expect(session.baseAddress).toBeNull();
    expect(session.architecture).toBe('');
    expect(session.findings[0]).toEqual({ offset: 0, type: 'ascii', confidence: 'low', reasons: [], meta: {} });
    const parsed = parseSession(serializeSession(session));
    expect(parsed.ok).toBe(true);
    if (parsed.ok) expect(parsed.session).toEqual(session);
  });

  it('strips and limits state in buildSession', () => {
    const longNotes = 'n'.repeat(MAX_SESSION_NOTES + 50);
    const session = buildSession({
      file: { name: 'f', size: 1, sha256: 'b'.repeat(64) },
      architecture: '  ARM  ',
      notes: longNotes,
      bookmarks: [bm(), bm()], // duplicate id kept once
      templates: [],
      findings: [],
      savedAt: '2027-01-01T00:00:00.000Z',
    });
    expect(session.baseAddress).toBeNull();
    expect(session.architecture).toBe('ARM');
    expect(session.notes.length).toBe(MAX_SESSION_NOTES);
    expect(session.bookmarks).toHaveLength(1);
    expect(toSessionFinding({ offset: 0, type: 'ascii', confidence: 'low', reasons: [], meta: {} })).not.toHaveProperty('length');
    expect(() => buildSession({ file: { name: 'f', size: 1, sha256: 'A'.repeat(64) } })).toThrow(/lowercase hex/);
    expect(() => buildSession({ file: { name: 'a/b', size: 1, sha256: 'b'.repeat(64) } })).toThrow(/plain file name/);
    expect(() => buildSession({ file: { name: 'f', size: 1, sha256: 'b'.repeat(64) }, baseAddress: -5 })).toThrow(/base address/);
    expect(() => buildSession({ file: { name: 'f', size: 1, sha256: 'b'.repeat(64) }, baseAddress: 1.5 })).toThrow(/base address/);
    expect(() => buildSession({ file: { name: 'f', size: 1, sha256: 'b'.repeat(64) }, architecture: 'A\u0001' })).toThrow(/control/);
    expect(() => buildSession({ file: { name: 'f', size: 1, sha256: 'b'.repeat(64) }, bookmarks: [{ ...bm(), offset: -1 }] })).toThrow(/bookmark/);
    expect(() => buildSession({ file: { name: 'f', size: 1, sha256: 'b'.repeat(64) }, findings: [{ ...wireFinding(), confidence: 'maybe' as never }] })).toThrow(/confidence/);
    expect(() => buildSession({ file: { name: 'f', size: 1, sha256: 'b'.repeat(64) }, savedAt: 'yesterday' })).toThrow(/timestamp/);
  });

  it('rejects malformed sessions with specific errors', () => {
    const valid = JSON.parse(serializeSession(sampleSession())) as Record<string, unknown>;
    const clone = (): Record<string, unknown> => JSON.parse(JSON.stringify(valid)) as Record<string, unknown>;
    const cases: Array<[unknown, RegExp]> = [
      ['{oops', /not valid JSON/],
      ['[]', /must be a JSON object/],
      ['null', /must be a JSON object/],
      [(() => { const c = clone(); c.extra = 1; return c; })(), /unknown key 'extra'/],
      [(() => { const c = clone(); c.format = 'other'; return c; })(), /format must be/],
      [(() => { const c = clone(); c.version = 2; return c; })(), /Unsupported session version 2/],
      [(() => { const c = clone(); c.savedAt = 'never'; return c; })(), /savedAt/],
      [(() => { const c = clone(); c.file = null; return c; })(), /file must be/],
      [(() => { const c = clone(); c.file = { ...(c.file as object), extra: 1 }; return c; })(), /file has an unknown key/],
      [(() => { const c = clone(); c.file = { ...(c.file as object), name: '../x' }; return c; })(), /plain file name/],
      [(() => { const c = clone(); c.file = { ...(c.file as object), size: -1 }; return c; })(), /file.size/],
      [(() => { const c = clone(); c.file = { ...(c.file as object), sha256: 'ABC' }; return c; })(), /file.sha256/],
      [(() => { const c = clone(); c.file = { ...(c.file as object), sha256: 'A'.repeat(64) }; return c; })(), /file.sha256/],
      [(() => { const c = clone(); delete c.baseAddress; return c; })(), /missing 'baseAddress'/],
      [(() => { const c = clone(); c.baseAddress = -1; return c; })(), /baseAddress/],
      [(() => { const c = clone(); c.architecture = 'x'.repeat(41); return c; })(), /architecture/],
      [(() => { const c = clone(); c.notes = 5; return c; })(), /notes/],
      [(() => { const c = clone(); c.bookmarks = {}; return c; })(), /bookmarks must be a list/],
      [(() => { const c = clone(); c.bookmarks = [{ ...bm(), offset: -2 }]; return c; })(), /bookmarks\[0\] offset/],
      [(() => { const c = clone(); c.bookmarks = [bm(), bm()]; return c; })(), /repeats id/],
      [(() => { const c = clone(); c.templates = 'nope'; return c; })(), /templates must be a list/],
      [(() => { const c = clone(); c.templates = [{ name: 't', endian: 'little', fields: [{ name: 'x', type: 'u8', expr: '1' }] }]; return c; })(), /templates\[0\].*unknown key 'expr'/],
      [(() => { const c = clone(); c.findings = 'nope'; return c; })(), /findings must be a list/],
      [(() => { const c = clone(); c.findings = [{ ...wireFinding(), offset: -1 }]; return c; })(), /findings\[0\]\.offset/],
      [(() => { const c = clone(); c.findings = [{ ...wireFinding(), length: 1.2 }]; return c; })(), /findings\[0\]\.length/],
      [(() => { const c = clone(); c.findings = [{ ...wireFinding(), confidence: 'certain' }]; return c; })(), /confidence/],
      [(() => { const c = clone(); c.findings = [{ ...wireFinding(), type: '' }]; return c; })(), /type/],
      [(() => { const c = clone(); c.findings = [{ ...wireFinding(), reasons: 'text' }]; return c; })(), /reasons/],
      [(() => { const c = clone(); c.findings = [{ ...wireFinding(), reasons: [5] }]; return c; })(), /reasons/],
      [(() => { const c = clone(); c.findings = [{ ...wireFinding(), meta: [] }]; return c; })(), /meta must be an object/],
      [(() => { const c = clone(); c.findings = [{ ...wireFinding(), meta: { k: { nested: true } } }]; return c; })(), /must be a string or number/],
      [(() => { const c = clone(); c.findings = [{ ...wireFinding(), meta: { ['k'.repeat(65)]: 1 } }]; return c; })(), /invalid key/],
      [(() => { const c = clone(); c.findings = [{ ...wireFinding(), fields: [] }]; return c; })(), /unknown key 'fields'/],
      [(() => { const c = clone(); c.findings = [{ ...wireFinding(), headerLength: 4 }]; return c; })(), /unknown key 'headerLength'/],
      ['x'.repeat(16 * 1024 * 1024 + 1), /too large/],
    ];
    for (const [input, pattern] of cases) {
      const out = parseSession(input);
      expect(out.ok, `expected failure for ${typeof input === 'string' ? input.slice(0, 80) : JSON.stringify(input).slice(0, 120)}`).toBe(false);
      if (!out.ok) expect(out.error).toMatch(pattern);
    }
  });

  it('hashes sources incrementally, matching known SHA-256 vectors', async () => {
    const abc = new TextEncoder().encode('abc');
    const empty = new Uint8Array(0);
    expect(await sha256Source(sourceOf(empty))).toBe('e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855');
    expect(await sha256Source(sourceOf(abc))).toBe('ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad');
    for (const chunk of [1, 2, 7, 64, 1024]) {
      const big = new Uint8Array(5000).map((_, i) => (i * 37 + 11) & 0xff);
      const expected = await sha256Source(sourceOf(big), 4 * 1024 * 1024);
      expect(await sha256Source(sourceOf(big), chunk)).toBe(expected);
    }
    const progress: Array<[number, number]> = [];
    await sha256Source(sourceOf(abc), 1, (d, t) => progress.push([d, t]));
    expect(progress).toEqual([[3, 3]]);
    const bigProgress: number[] = [];
    await sha256Source(sourceOf(new Uint8Array(1000)), 128, (d) => bigProgress.push(d));
    expect(bigProgress).toEqual([128, 256, 384, 512, 640, 768, 896, 1000]);
    const tinyStep: number[] = [];
    await sha256Source(sourceOf(new Uint8Array(100)), 1, (d) => tinyStep.push(d));
    expect(tinyStep).toEqual([64, 100]); // reads are at least 64 bytes
    const stuck: ByteSource = { length: 10, async read() { return new Uint8Array(0); } };
    await expect(sha256Source(stuck)).rejects.toThrow(/could not be read completely/);
  });

  it('verifies a session against the open file and warns when it is a different file', async () => {
    const content = new TextEncoder().encode('hello session');
    const sha = await sha256Source(sourceOf(content));
    const session = buildSession({
      file: { name: 'hello.bin', size: content.length, sha256: sha },
      findings: [],
      bookmarks: [],
      templates: [],
    });
    const same = await verifySessionFile(session, sourceOf(content));
    expect(same.matches).toBe(true);
    expect(same.sizeMatches).toBe(true);
    expect(same.hashMatches).toBe(true);
    expect(same.actualSha256).toBe(sha);
    expect(same.warning).toBeUndefined();

    const other = new TextEncoder().encode('hello sessioN'); // same length, one byte differs
    expect(other.length).toBe(content.length);
    const changed = await verifySessionFile(session, sourceOf(other));
    expect(changed.matches).toBe(false);
    expect(changed.sizeMatches).toBe(true);
    expect(changed.hashMatches).toBe(false);
    expect(changed.warning).toMatch(/different file/i);
    expect(changed.warning).toContain(sha.slice(0, 12));
    expect(changed.warning).toContain(changed.actualSha256.slice(0, 12));

    const shorter = await verifySessionFile(session, sourceOf(content.slice(0, 4)));
    expect(shorter.matches).toBe(false);
    expect(shorter.sizeMatches).toBe(false);
    expect(shorter.hashMatches).toBe(false);
    expect(shorter.warning).toMatch(/different file/i);
  });

  it('names session files as ordinary JSON files', () => {
    expect(sessionFileNameFor('firmware.bin')).toBe('firmware.bin.hexsession.json');
    expect(sessionFileNameFor('a/b\\c:d.bin')).toBe('a_b_c_d.bin.hexsession.json');
    expect(sessionFileNameFor('')).toBe('file.hexsession.json');
    const long = sessionFileNameFor('x'.repeat(300) + '.bin');
    expect(long.length).toBe(255);
    expect(long.endsWith(SESSION_EXT)).toBe(true);
    expect(SESSION_FORMAT).toBe('xzvac-hex-session');
  });
});
