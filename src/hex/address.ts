/**
 * File offset ⇄ load address mapping for the Hex Analyser.
 *
 * A mapping comes from one of three places: ELF program headers (falling back
 * to allocated sections), PE image base + section virtual addresses, or a base
 * address the user typed (linear map over the whole file). A file offset can
 * have no address; callers show an em dash instead of inventing one.
 */
import type { ByteSource } from './source';
import { parseMagnitude, parseOffset } from './offset';

export const NO_ADDRESS = '\u2014';

export type AddressSource = 'elf' | 'pe' | 'manual';

export interface AddressSegment {
  /** File offset of the first byte in this segment. */
  offset: number;
  /** Mapped byte length in the file. */
  length: number;
  /** Address of the byte at `offset`. */
  address: number;
  name?: string;
}

export interface AddressMap {
  source: AddressSource;
  segments: AddressSegment[];
  /** Short architecture label when a header named one (e.g. "ARM", "x86-64"). */
  arch?: string;
  /** Human-readable provenance for the badge, e.g. "ELF program headers". */
  detail: string;
}

export interface AddressPreset {
  id: string;
  label: string;
  base: number;
  note: string;
}

/** Common base addresses. Each is labelled as a common value, not a detection. */
export const ADDRESS_PRESETS: readonly AddressPreset[] = [
  { id: 'stm32-flash', label: 'STM32 flash (0x08000000)', base: 0x08000000, note: 'Common STM32/GD32 main flash. May not match your chip.' },
  { id: 'zero-flash', label: 'Flash at 0x00000000', base: 0x00000000, note: 'nRF52, LPC and other Cortex-M parts that boot flash at zero. May not match your chip.' },
  { id: 'stm32-sram', label: 'STM32 SRAM (0x20000000)', base: 0x20000000, note: 'SRAM image, not flash. May not match your chip.' },
  { id: 'rp2040-xip', label: 'RP2040 XIP flash (0x10000000)', base: 0x10000000, note: 'Raspberry Pi Pico flash. May not match your chip.' },
  { id: 'esp32c3-flash', label: 'ESP32-C3 flash (0x42000000)', base: 0x42000000, note: 'ESP32-C3/C6 XIP flash. May not match your chip.' },
];

/** Linear mapping of the whole file at a user-chosen base address. */
export function manualAddressMap(base: number, fileLength: number): AddressMap {
  const segments: AddressSegment[] = [];
  if (fileLength > 0 && Number.isSafeInteger(base) && base >= 0) {
    segments.push({ offset: 0, length: fileLength, address: base });
  }
  return { source: 'manual', segments, detail: 'Manual base address' };
}

export function segmentForOffset(map: AddressMap | undefined, offset: number): AddressSegment | undefined {
  if (!map || !Number.isFinite(offset)) return undefined;
  for (const seg of map.segments) {
    if (offset >= seg.offset && offset < seg.offset + seg.length) return seg;
  }
  return undefined;
}

export function addressOf(map: AddressMap | undefined, offset: number): number | undefined {
  const seg = segmentForOffset(map, offset);
  if (!seg) return undefined;
  const value = seg.address + (offset - seg.offset);
  return Number.isSafeInteger(value) ? value : undefined;
}

export function offsetOf(map: AddressMap | undefined, address: number): number | undefined {
  if (!map || !Number.isSafeInteger(address)) return undefined;
  for (const seg of map.segments) {
    if (address >= seg.address && address < seg.address + seg.length) {
      const value = seg.offset + (address - seg.address);
      return Number.isSafeInteger(value) ? value : undefined;
    }
  }
  return undefined;
}

/** Format an address with at least 8 hex digits; undefined (unmapped) is an em dash. */
export function formatAddress(address: number | undefined): string {
  if (address === undefined || !Number.isFinite(address)) return NO_ADDRESS;
  const n = Math.trunc(address);
  const hex = Math.abs(n).toString(16).toUpperCase();
  const width = n > 0xffffffff ? 16 : 8;
  return `${n < 0 ? '-' : ''}0x${hex.padStart(width, '0')}`;
}

/** Address of a file offset, or an em dash when the offset is not mapped. */
export function formatOffsetAddress(map: AddressMap | undefined, offset: number): string {
  return formatAddress(addressOf(map, offset));
}

export function hexWord(value: number): string {
  return `0x${value.toString(16).toUpperCase().padStart(8, '0')}`;
}

// ------------------------------------------------------------------ header parsing

function u16(b: Uint8Array, at: number, le: boolean): number | undefined {
  if (at < 0 || at + 2 > b.length) return undefined;
  return new DataView(b.buffer, b.byteOffset + at, 2).getUint16(0, le);
}

function u32(b: Uint8Array, at: number, le: boolean): number | undefined {
  if (at < 0 || at + 4 > b.length) return undefined;
  return new DataView(b.buffer, b.byteOffset + at, 4).getUint32(0, le);
}

function u64(b: Uint8Array, at: number, le: boolean): number | undefined {
  if (at < 0 || at + 8 > b.length) return undefined;
  const value = new DataView(b.buffer, b.byteOffset + at, 8).getBigUint64(0, le);
  if (value > BigInt(Number.MAX_SAFE_INTEGER)) return undefined;
  return Number(value);
}

async function readAt(source: ByteSource, offset: number, length: number): Promise<Uint8Array> {
  if (!Number.isSafeInteger(offset) || offset < 0 || length <= 0 || offset >= source.length) return new Uint8Array(0);
  const end = Math.min(source.length, offset + length);
  try {
    return await source.read(offset, end);
  } catch {
    return new Uint8Array(0);
  }
}

const MAX_TABLE = 512 * 1024;
const MAX_SEGMENTS = 4096;

const ELF_MACHINES: Record<number, string> = {
  3: 'x86',
  8: 'MIPS',
  20: 'PowerPC',
  40: 'ARM',
  43: 'SPARC',
  50: 'IA-64',
  62: 'x86-64',
  183: 'AArch64',
  243: 'RISC-V',
  247: 'BPF',
};

const PE_MACHINES: Record<number, string> = {
  0x14c: 'x86',
  0x1c0: 'ARM',
  0x1c2: 'ARM Thumb-2',
  0x1c4: 'ARM Thumb-2',
  0x8664: 'x86-64',
  0xaa64: 'AArch64',
  0x5032: 'RISC-V 32',
  0x5064: 'RISC-V 64',
  0x5128: 'RISC-V 64',
};

function cleanName(raw: Uint8Array): string | undefined {
  let end = raw.indexOf(0);
  if (end < 0) end = raw.length;
  let out = '';
  for (let i = 0; i < end; i++) {
    const c = raw[i]!;
    out += c >= 0x20 && c < 0x7f ? String.fromCharCode(c) : '?';
  }
  out = out.trim();
  return out ? out : undefined;
}

function clipSegments(segments: AddressSegment[], fileLength: number): AddressSegment[] {
  const out: AddressSegment[] = [];
  for (const seg of segments) {
    if (!Number.isSafeInteger(seg.offset) || !Number.isSafeInteger(seg.length)) continue;
    if (seg.offset < 0 || seg.length <= 0 || seg.offset >= fileLength) continue;
    if (!Number.isSafeInteger(seg.address) || seg.address < 0) continue;
    const length = Math.min(seg.length, fileLength - seg.offset);
    out.push({ ...seg, length });
  }
  out.sort((a, b) => a.offset - b.offset || a.address - b.address);
  return out.slice(0, MAX_SEGMENTS);
}

function makeMap(source: AddressSource, detail: string, segments: AddressSegment[], arch?: string): AddressMap | undefined {
  if (!segments.length) return undefined;
  const map: AddressMap = { source, segments, detail };
  if (arch) map.arch = arch;
  return map;
}

async function parseElf(source: ByteSource, head: Uint8Array): Promise<AddressMap | undefined> {
  if (head.length < 52 || head[0] !== 0x7f || head[1] !== 0x45 || head[2] !== 0x4c || head[3] !== 0x46) return undefined;
  const klass = head[4];
  if (klass !== 1 && klass !== 2) return undefined;
  const data = head[5];
  if (data !== 1 && data !== 2) return undefined;
  const le = data === 1;
  const is64 = klass === 2;
  if (is64 && head.length < 64) return undefined;
  const arch = ELF_MACHINES[u16(head, 18, le) ?? -1];
  const phoff = is64 ? u64(head, 32, le) : u32(head, 28, le);
  const shoff = is64 ? u64(head, 40, le) : u32(head, 32, le);
  const phentsize = u16(head, is64 ? 54 : 42, le) ?? 0;
  const phnum = u16(head, is64 ? 56 : 44, le) ?? 0;
  const shentsize = u16(head, is64 ? 58 : 46, le) ?? 0;
  const shnum = u16(head, is64 ? 60 : 48, le) ?? 0;

  // 1) Program headers: PT_LOAD segments only.
  const phMin = is64 ? 56 : 32;
  if (phoff !== undefined && phnum > 0 && phnum <= 4096 && phentsize >= phMin) {
    const wanted = Math.min(phnum * phentsize, MAX_TABLE);
    const table = await readAt(source, phoff, wanted);
    const segments: AddressSegment[] = [];
    const count = Math.min(phnum, Math.floor(table.length / phentsize));
    for (let i = 0; i < count; i++) {
      const at = i * phentsize;
      const type = u32(table, at, le);
      if (type !== 1) continue; // PT_LOAD
      const offset = is64 ? u64(table, at + 8, le) : u32(table, at + 4, le);
      const vaddr = is64 ? u64(table, at + 16, le) : u32(table, at + 8, le);
      const filesz = is64 ? u64(table, at + 32, le) : u32(table, at + 16, le);
      if (offset === undefined || vaddr === undefined || filesz === undefined || filesz === 0) continue;
      segments.push({ offset, length: filesz, address: vaddr });
    }
    const clipped = clipSegments(segments, source.length);
    const map = makeMap('elf', 'ELF program headers', clipped, arch);
    if (map) return map;
  }

  // 2) Fallback: allocated sections with file bytes (not SHT_NOBITS).
  const shMin = is64 ? 64 : 40;
  if (shoff !== undefined && shnum > 0 && shnum <= 4096 && shentsize >= shMin) {
    const wanted = Math.min(shnum * shentsize, MAX_TABLE);
    const table = await readAt(source, shoff, wanted);
    const raw: AddressSegment[] = [];
    let anyNonZero = false;
    const count = Math.min(shnum, Math.floor(table.length / shentsize));
    for (let i = 0; i < count; i++) {
      const at = i * shentsize;
      const type = u32(table, at + 4, le);
      const flags = is64 ? u64(table, at + 8, le) : u32(table, at + 8, le);
      if (type === 8 || flags === undefined || (flags & 2) === 0) continue; // not NOBITS, SHF_ALLOC
      const addr = is64 ? u64(table, at + 16, le) : u32(table, at + 12, le);
      const offset = is64 ? u64(table, at + 24, le) : u32(table, at + 16, le);
      const size = is64 ? u64(table, at + 32, le) : u32(table, at + 20, le);
      if (addr === undefined || offset === undefined || size === undefined || size === 0) continue;
      if (addr !== 0) anyNonZero = true;
      raw.push({ offset, length: size, address: addr });
    }
    // Relocatable objects have sh_addr = 0 everywhere; a zero-based guess would be invented.
    if (anyNonZero) {
      const map = makeMap('elf', 'ELF sections', clipSegments(raw, source.length), arch);
      if (map) return map;
    }
  }
  return undefined;
}

async function parsePe(source: ByteSource, head: Uint8Array): Promise<AddressMap | undefined> {
  if (head.length < 64 || head[0] !== 0x4d || head[1] !== 0x5a) return undefined;
  const peOff = u32(head, 0x3c, true);
  if (peOff === undefined || peOff + 24 > source.length) return undefined;
  const header = await readAt(source, peOff, 4096);
  if (header.length < 24) return undefined;
  if (header[0] !== 0x50 || header[1] !== 0x45 || header[2] !== 0 || header[3] !== 0) return undefined;
  const machine = u16(header, 4, true) ?? 0;
  const count = u16(header, 6, true) ?? 0;
  const optSize = u16(header, 20, true) ?? 0;
  if (count === 0 || count > 96 || optSize < 2 || optSize > 4096) return undefined;
  const optAt = 24;
  if (header.length < optAt + 2) return undefined;
  const magic = u16(header, optAt, true);
  let imageBase: number | undefined;
  let imageBaseAt: number;
  if (magic === 0x10b) {
    imageBaseAt = optAt + 28;
    imageBase = header.length >= imageBaseAt + 4 ? u32(header, imageBaseAt, true) : undefined;
  } else if (magic === 0x20b) {
    imageBaseAt = optAt + 24;
    imageBase = header.length >= imageBaseAt + 8 ? u64(header, imageBaseAt, true) : undefined;
  } else {
    return undefined;
  }
  if (imageBase === undefined) return undefined;
  const tableAt = optAt + optSize;
  const tableLen = count * 40;
  if (tableAt + tableLen > header.length) {
    const more = await readAt(source, peOff + tableAt, tableLen);
    const total = tableAt + tableLen;
    const merged = new Uint8Array(total);
    merged.set(header.subarray(0, Math.min(header.length, total)), 0);
    merged.set(more.subarray(0, Math.max(0, total - tableAt)), tableAt);
    return peSections(merged, tableAt, count, imageBase, machine, source.length);
  }
  return peSections(header, tableAt, count, imageBase, machine, source.length);
}

function peSections(
  table: Uint8Array,
  tableAt: number,
  count: number,
  imageBase: number,
  machine: number,
  fileLength: number,
): AddressMap | undefined {
  const segments: AddressSegment[] = [];
  for (let i = 0; i < count; i++) {
    const at = tableAt + i * 40;
    if (at + 40 > table.length) break;
    const name = cleanName(table.subarray(at, at + 8));
    const virtualSize = u32(table, at + 8, true) ?? 0;
    const virtualAddress = u32(table, at + 12, true) ?? 0;
    const rawSize = u32(table, at + 16, true) ?? 0;
    const rawPointer = u32(table, at + 20, true) ?? 0;
    if (rawPointer === 0 || rawSize === 0) continue; // uninitialised data has no file bytes
    const mapped = virtualSize > 0 ? Math.min(virtualSize, rawSize) : rawSize;
    if (mapped <= 0) continue;
    const address = imageBase + virtualAddress;
    if (!Number.isSafeInteger(address)) continue;
    const seg: AddressSegment = { offset: rawPointer, length: mapped, address };
    if (name) seg.name = name;
    segments.push(seg);
  }
  return makeMap('pe', 'PE image base + sections', clipSegments(segments, fileLength), PE_MACHINES[machine]);
}

/** Inspect the start of a file for ELF/PE load mappings. Never throws. */
export async function detectAddressMap(source: ByteSource): Promise<AddressMap | undefined> {
  try {
    if (source.length < 16) return undefined;
    const head = await readAt(source, 0, 4096);
    if (head.length < 4) return undefined;
    if (head[0] === 0x7f && head[1] === 0x45 && head[2] === 0x4c && head[3] === 0x46) {
      return await parseElf(source, head);
    }
    if (head[0] === 0x4d && head[1] === 0x5a) return await parsePe(source, head);
    return undefined;
  } catch {
    return undefined;
  }
}

// ------------------------------------------------------------------ Cortex-M suggestion

export interface CortexMSuggestion {
  /** Suggested base address (never applied automatically). */
  base: number;
  /** Preset label describing the base, when it matches one. */
  label: string;
  /** Initial stack pointer (first vector word). */
  sp: number;
  /** Reset vector as stored (odd, Thumb bit set). */
  reset: number;
  /** Reset handler address with the Thumb bit cleared. */
  resetTarget: number;
  /** File offset the reset handler maps to at this base. */
  resetOffset: number;
  reasons: string[];
}

/** The first vector word (initial SP) should be a 4-byte aligned SRAM address. */
export function isLikelyRamWord(value: number): boolean {
  if (!Number.isSafeInteger(value)) return false;
  if ((value & 3) !== 0) return false;
  // SRAM / TCM windows used by common Cortex-M parts (0x10000000 CCM/TCM, 0x20000000 main SRAM).
  return value >= 0x10000000 && value < 0x40000000;
}

/**
 * Check offset 0 for a raw Cortex-M vector table. Word 0 must look like an
 * initial stack pointer in RAM and word 1 must be odd (Thumb) with its target
 * inside this image when loaded at a candidate base. The caller presents the
 * result as a suggestion; it is never applied automatically.
 */
export function suggestCortexM(
  firstBytes: Uint8Array,
  fileLength: number,
  manualBase?: number,
): CortexMSuggestion | undefined {
  if (firstBytes.length < 8 || fileLength < 8) return undefined;
  const view = new DataView(firstBytes.buffer, firstBytes.byteOffset, 8);
  const sp = view.getUint32(0, true);
  const reset = view.getUint32(4, true);
  if (sp === 0xffffffff || reset === 0xffffffff || reset === 0) return undefined;
  if (!isLikelyRamWord(sp)) return undefined;
  if ((reset & 1) === 0) return undefined; // reset vector must be Thumb (odd)
  const target = (reset & ~1) >>> 0;
  const candidates: Array<{ base: number; label: string }> = [];
  if (manualBase !== undefined && Number.isSafeInteger(manualBase) && manualBase >= 0) {
    const preset = ADDRESS_PRESETS.find((p) => p.base === manualBase);
    candidates.push({ base: manualBase, label: preset ? preset.label : `Base ${hexWord(manualBase)}` });
  }
  for (const p of ADDRESS_PRESETS) {
    if (!candidates.some((c) => c.base === p.base)) candidates.push({ base: p.base, label: p.label });
  }
  for (const cand of candidates) {
    if (cand.base > target) continue;
    const offset = target - cand.base;
    if (offset < 0 || offset >= fileLength) continue;
    const reasons = [
      `Word 0 (${hexWord(sp)}) looks like an initial stack pointer: 4-byte aligned and inside a typical Cortex-M RAM window (0x10000000–0x3FFFFFFF).`,
      `Word 1 (${hexWord(reset)}) is odd, so the reset vector has the Thumb bit set; target ${hexWord(target)}.`,
      `At base ${hexWord(cand.base)} the reset target lands at file offset ${hexWord(offset)}, inside the image (${fileLength} bytes).`,
      'You still need to confirm the base address matches your chip; nothing has been applied.',
    ];
    return {
      base: cand.base,
      label: cand.label,
      sp,
      reset,
      resetTarget: target,
      resetOffset: offset,
      reasons,
    };
  }
  return undefined;
}

// ------------------------------------------------------------------ Go to

export interface GoToOptions {
  length: number;
  current?: number;
  map?: AddressMap;
}

export type GoToResult = { ok: true; offset: number; address?: number } | { ok: false; error: string };

/**
 * Parse the Go to field: offsets (0x400, +16, end-8) as before, or an address
 * written as @0x08000400. Addresses must map to a byte in the file.
 */
export function parseGoTo(text: string, opts: GoToOptions): GoToResult {
  const raw = text.trim();
  if (!raw) return { ok: false, error: 'Type an offset or an address like @0x08000400.' };
  if (raw.startsWith('@')) {
    const mag = parseMagnitude(raw.slice(1));
    if (mag === undefined) return { ok: false, error: 'Addresses look like @0x08000400.' };
    if (!opts.map || !opts.map.segments.length) {
      return { ok: false, error: 'No address mapping is set for this file. Set a base address or open an ELF/PE file.' };
    }
    if (mag >= opts.length && opts.length > 0) {
      // Still allow an exact hit through a map check below; otherwise report unmapped.
      const mapped = offsetOf(opts.map, mag);
      if (mapped === undefined) return { ok: false, error: `Address ${hexWord(mag)} is not mapped to this file.` };
      return { ok: true, offset: mapped, address: mag };
    }
    const offset = offsetOf(opts.map, mag);
    if (offset === undefined) return { ok: false, error: `Address ${hexWord(mag)} is not mapped to this file.` };
    if (offset < 0 || offset >= opts.length) return { ok: false, error: `Address ${hexWord(mag)} is outside the file.` };
    return { ok: true, offset, address: mag };
  }
  const offset = parseOffset(raw, { length: opts.length, current: opts.current ?? 0 });
  if (offset === undefined) {
    return { ok: false, error: 'That is not an offset or address. Try 0x400, +16, end-8 or @0x08000400.' };
  }
  return { ok: true, offset };
}
