/** Tier 2 firmware/container formats: TRX, Android boot image, ESP32/ESP8266. */
import { crc32 } from '../../../lib/crc32';
import type { ByteSource } from '../../source';
import {
  ascii,
  hex32,
  makeFinding,
  u32le,
  type FieldRange,
  type Finding,
  type Signature,
  type VerifyContext,
} from '../types';

// ------------------------------------------------------------------ TRX

const TRX_MAGIC = Uint8Array.from('HDR0', (c) => c.charCodeAt(0));
const TRX_FIELDS: FieldRange[] = [
  { name: 'magic', offset: 0, size: 4 },
  { name: 'length', offset: 4, size: 4 },
  { name: 'crc32', offset: 8, size: 4 },
  { name: 'flag/version', offset: 12, size: 4 },
  { name: 'partition offset 0', offset: 16, size: 4 },
  { name: 'partition offset 1', offset: 20, size: 4 },
  { name: 'partition offset 2', offset: 24, size: 4 },
];

export const trxSignature: Signature = {
  id: 'trx',
  magic: TRX_MAGIC,
  magicOffset: 0,
  headerBytes: 28,
  fields: () => TRX_FIELDS,
  validate(header, offset, fileLength) {
    if (header.length < 4) return null;
    if (!TRX_MAGIC.every((b, i) => header[i] === b)) return null;
    if (header.length < 28) {
      return makeFinding(offset, 'TRX firmware', 'low', ['HDR0 magic matched', 'truncated: TRX header is incomplete'], {});
    }
    const length = u32le(header, 4);
    const crc = u32le(header, 8);
    const flagVersion = u32le(header, 12);
    const offs = [u32le(header, 16), u32le(header, 20), u32le(header, 24)];
    const meta: Record<string, string | number> = {
      length,
      crc32: hex32(crc),
      flagVersion: `0x${flagVersion.toString(16)}`,
      partitionOffsets: offs.map((o) => `0x${o.toString(16)}`).join(','),
    };
    if (length < 28) return null;
    if (length > fileLength - offset) {
      return makeFinding(offset, 'TRX firmware', 'medium', [
        'HDR0 magic matched',
        `truncated: header declares ${length} bytes but only ${fileLength - offset} remain`,
      ], meta, length);
    }
    return makeFinding(offset, 'TRX firmware', 'medium', ['HDR0 magic matched', 'declared length fits the file', 'CRC32 not checked yet'], meta, length);
  },
  async verifyData(source: ByteSource, finding: Finding, _header, ctx?: VerifyContext): Promise<Finding | null> {
    if (finding.confidence === 'low') return finding;
    const length = finding.length ?? 0;
    const stored = parseInt(String(finding.meta.crc32 ?? '0'), 16) >>> 0;
    if (length < 28) return finding;
    // Broadcom TRX CRC32 covers bytes from flag/version (offset 12) to the end.
    let crc = 0;
    let done = 12;
    const step = 1024 * 1024;
    while (done < length) {
      if (ctx?.cancelled?.()) return null;
      const end = Math.min(length, done + step);
      const chunk = await source.read(finding.offset + done, finding.offset + end);
      if (!chunk.length) {
        finding.confidence = 'medium';
        finding.reasons = ['HDR0 magic matched', 'truncated while reading data for CRC32'];
        return finding;
      }
      crc = crc32(chunk, crc);
      done = end;
    }
    crc = crc >>> 0;
    if (crc !== stored) {
      finding.confidence = 'medium';
      finding.reasons = ['HDR0 magic matched', `CRC32 mismatch (stored ${hex32(stored)}, computed ${hex32(crc)})`];
      return finding;
    }
    finding.confidence = 'high';
    finding.reasons = ['HDR0 magic matched', 'CRC32 ok', 'declared length fits the file'];
    return finding;
  },
};

// ------------------------------------------------------------------ Android boot image

const ANDROID_MAGIC = Uint8Array.from('ANDROID!', (c) => c.charCodeAt(0));
const ANDROID_FIELDS: FieldRange[] = [
  { name: 'magic', offset: 0, size: 8 },
  { name: 'kernel size', offset: 8, size: 4 },
  { name: 'kernel address', offset: 12, size: 4 },
  { name: 'ramdisk size', offset: 16, size: 4 },
  { name: 'ramdisk address', offset: 20, size: 4 },
  { name: 'second stage size', offset: 24, size: 4 },
  { name: 'second stage address', offset: 28, size: 4 },
  { name: 'tags address', offset: 32, size: 4 },
  { name: 'page size', offset: 36, size: 4 },
  { name: 'header version', offset: 40, size: 4 },
  { name: 'OS version', offset: 44, size: 4 },
  { name: 'name', offset: 48, size: 16 },
  { name: 'cmdline', offset: 64, size: 512 },
];

function alignUp(n: number, page: number): number {
  return Math.ceil(n / page) * page;
}

export const androidBootSignature: Signature = {
  id: 'android-boot',
  magic: ANDROID_MAGIC,
  magicOffset: 0,
  headerBytes: 1632,
  fields: () => ANDROID_FIELDS,
  validate(header, offset, fileLength) {
    if (header.length < 8) return null;
    if (!ANDROID_MAGIC.every((b, i) => header[i] === b)) return null;
    if (header.length < 48) {
      return makeFinding(offset, 'Android boot image', 'low', ['ANDROID! magic matched', 'truncated: boot image header is incomplete'], {});
    }
    const version = u32le(header, 40);
    const kernelSize = u32le(header, 8);
    const ramdiskSize = version >= 3 ? u32le(header, 12) : u32le(header, 16);
    const secondSize = version >= 3 ? 0 : u32le(header, 24);
    let pageSize: number;
    let headerSize: number;
    if (version >= 3 && version <= 4) {
      pageSize = 4096;
      headerSize = u32le(header, 20) || 1580;
      if (headerSize < 48 || headerSize > 65536) return null;
    } else if (version <= 2) {
      pageSize = u32le(header, 36);
      if (pageSize < 2048 || pageSize > 65536 || (pageSize & (pageSize - 1)) !== 0) return null;
      headerSize = pageSize;
    } else {
      return makeFinding(offset, 'Android boot image', 'low', ['ANDROID! magic matched', `unsupported header version ${version}`], { headerVersion: version });
    }
    if (kernelSize === 0) return null;
    const meta: Record<string, string | number> = {
      headerVersion: version,
      kernelSize,
      ramdiskSize,
      secondSize,
      pageSize,
      headerSize,
      name: ascii(header, 48, 64).trim(),
      cmdline: ascii(header, 64, 128).trim(),
    };
    const total =
      alignUp(headerSize, pageSize) +
      alignUp(kernelSize, pageSize) +
      alignUp(ramdiskSize, pageSize) +
      alignUp(secondSize, pageSize);
    const typeName = `Android boot image (v${version})`;
    if (offset + total > fileLength) {
      return makeFinding(offset, typeName, 'medium', [
        'ANDROID! magic matched',
        'header fields are plausible',
        `truncated: image declares ${total} bytes but only ${fileLength - offset} remain`,
      ], meta, total);
    }
    return makeFinding(offset, typeName, 'high', [
      'ANDROID! magic matched',
      'header version, page size and section sizes are plausible',
      'image length fits the file',
    ], meta, total);
  },
};

// ------------------------------------------------------------------ ESP32 / ESP8266

const ESP_MAGIC = Uint8Array.of(0xe9);
const ESP_FIELDS: FieldRange[] = [
  { name: 'magic', offset: 0, size: 1 },
  { name: 'segment count', offset: 1, size: 1 },
  { name: 'SPI mode', offset: 2, size: 1 },
  { name: 'SPI speed/size', offset: 3, size: 1 },
  { name: 'entry address', offset: 4, size: 4 },
  { name: 'WP pin', offset: 8, size: 1 },
  { name: 'chip id', offset: 12, size: 2 },
  { name: 'hash appended', offset: 23, size: 1 },
];

interface EspWalk {
  status: 'ok' | 'truncated' | 'invalid';
  checksumOk: boolean;
  end: number;
  payload: number;
}

async function walkEsp(
  source: ByteSource,
  offset: number,
  count: number,
  start: number,
  esp32: boolean,
  hashAppended: boolean,
  ctx?: VerifyContext,
): Promise<EspWalk> {
  let pos = start;
  let xor = 0xef;
  let payload = 0;
  for (let i = 0; i < count; i++) {
    if (ctx?.cancelled?.()) return { status: 'invalid', checksumOk: false, end: pos, payload };
    const sh = await source.read(offset + pos, offset + pos + 8);
    if (sh.length < 8) return { status: 'truncated', checksumOk: false, end: pos, payload };
    const dataLen = u32le(sh, 4);
    if (dataLen > 16 * 1024 * 1024) return { status: 'invalid', checksumOk: false, end: pos, payload };
    const dataStart = pos + 8;
    if (offset + dataStart + dataLen + 1 > source.length) return { status: 'truncated', checksumOk: false, end: pos, payload };
    let done = 0;
    while (done < dataLen) {
      if (ctx?.cancelled?.()) return { status: 'invalid', checksumOk: false, end: pos, payload };
      const end = Math.min(dataLen, done + 1024 * 1024);
      const chunk = await source.read(offset + dataStart + done, offset + dataStart + end);
      if (!chunk.length) return { status: 'truncated', checksumOk: false, end: pos, payload };
      for (let k = 0; k < chunk.length; k++) xor ^= chunk[k]!;
      done = end;
    }
    payload += dataLen;
    pos = dataStart + dataLen;
  }
  const chk = await source.read(offset + pos, offset + pos + 1);
  if (chk.length < 1) return { status: 'truncated', checksumOk: false, end: pos, payload };
  const checksumOk = chk[0] === (xor & 0xff);
  pos += 1;
  if (esp32 && hashAppended) {
    if (offset + pos + 32 > source.length) return { status: 'truncated', checksumOk, end: pos, payload };
    pos += 32;
  }
  return { status: 'ok', checksumOk, end: pos, payload };
}

export const espImageSignature: Signature = {
  id: 'esp-image',
  magic: ESP_MAGIC,
  magicOffset: 0,
  headerBytes: 24,
  fields: () => ESP_FIELDS,
  validate(header, offset) {
    if (header.length < 8 || header[0] !== 0xe9) return null;
    const count = header[1]!;
    const spiMode = header[2]!;
    const entry = u32le(header, 4);
    // One magic byte is not enough: require segment count, SPI mode and a plausible entry address.
    if (count < 1 || count > 16 || spiMode > 5) return null;
    if ((entry & 3) !== 0 || entry < 0x3f400000 || entry > 0x40800000) return null;
    const meta: Record<string, string | number> = {
      segments: count,
      spiMode,
      spiSpeedSize: `0x${header[3]!.toString(16).padStart(2, '0')}`,
      entryAddress: hex32(entry),
    };
    if (header.length >= 14) meta.chipId = header[12]! | (header[13]! << 8);
    if (header.length >= 24) meta.hashAppended = header[23] === 1 ? 'yes' : 'no';
    return makeFinding(offset, 'ESP image', 'medium', [
      'magic 0xE9, segment count, SPI mode and entry address look plausible',
      'segments not walked yet',
    ], meta);
  },
  async verifyData(source: ByteSource, finding: Finding, header, ctx?: VerifyContext): Promise<Finding | null> {
    if (finding.confidence === 'low') return finding;
    const count = Number(finding.meta.segments ?? 0);
    const hashAppended = header.length >= 24 && header[23] === 1;
    let best: { esp32: boolean; walk: EspWalk } | undefined;
    const starts: Array<{ esp32: boolean; start: number }> = header.length >= 24 ? [{ esp32: true, start: 24 }, { esp32: false, start: 8 }] : [{ esp32: false, start: 8 }];
    for (const cand of starts) {
      if (ctx?.cancelled?.()) return null;
      const walk = await walkEsp(source, finding.offset, count, cand.start, cand.esp32, hashAppended, ctx);
      if (walk.status === 'ok' && walk.checksumOk) {
        best = { esp32: cand.esp32, walk };
        break;
      }
      if (walk.status === 'ok' || walk.status === 'truncated') {
        if (!best || walk.status === 'ok' || best.walk.status !== 'ok') best = { esp32: cand.esp32, walk };
      }
    }
    if (!best) return null;
    const { esp32, walk } = best;
    finding.type = esp32 ? 'ESP32 image' : 'ESP8266 image';
    finding.meta = { ...finding.meta, layout: esp32 ? 'ESP32 24-byte header' : 'ESP8266 8-byte header', payloadBytes: walk.payload };
    if (walk.status === 'truncated') {
      finding.confidence = 'medium';
      finding.reasons = ['image header and segment layout look plausible', 'truncated: a segment or checksum extends past end of file'];
      return finding;
    }
    finding.length = walk.end;
    finding.reasons = [
      'image header and segmented payload walked',
      walk.checksumOk ? 'length and XOR checksum ok' : 'checksum byte does not match',
    ];
    finding.confidence = walk.checksumOk ? 'high' : 'medium';
    return finding;
  },
};
