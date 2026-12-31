import { crc32 } from '../../lib/crc32';
import type { ByteSource } from '../source';
import { ascii, hex32, makeFinding, u32be, type Finding, type Signature, type VerifyContext } from './types';

const MAGIC = Uint8Array.of(0x27, 0x05, 0x19, 0x56);
const HEADER = 64;
const FIELDS = [
  { name: 'magic', offset: 0, size: 4 },
  { name: 'header crc', offset: 4, size: 4 },
  { name: 'creation time', offset: 8, size: 4 },
  { name: 'data size', offset: 12, size: 4 },
  { name: 'load address', offset: 16, size: 4 },
  { name: 'entry point', offset: 20, size: 4 },
  { name: 'data crc', offset: 24, size: 4 },
  { name: 'os', offset: 28, size: 1 },
  { name: 'architecture', offset: 29, size: 1 },
  { name: 'image type', offset: 30, size: 1 },
  { name: 'compression', offset: 31, size: 1 },
  { name: 'name', offset: 32, size: 32 },
];
const OS = ['', 'OpenBSD', 'NetBSD', 'FreeBSD', '4.4BSD', 'Linux', 'SVR4', 'Standalone', 'Firmware', 'RTEMS', 'QNX', 'Artos', 'Integrity', 'OSE', 'Plan9', 'OpenRTOS'];
const ARCH = ['', 'Alpha', 'ARM', 'x86', 'IA64', 'MIPS', 'MIPS64', 'PPC', 'S390', 'SH', 'SPARC', 'SPARC64', 'M68K', 'NIOS', 'MicroBlaze', 'RISC-V'];
const IMAGE = ['', 'Standalone', 'Kernel', 'RAMDisk', 'Multi-File', 'Firmware', 'Script', 'Filesystem', 'FlatDT'];
const COMP = ['none', 'gzip', 'bzip2', 'lzma', 'lzo', 'lz4', 'zstd'];

export const uImageSignature: Signature = {
  id: 'uimage',
  magic: MAGIC,
  magicOffset: 0,
  headerBytes: HEADER,
  fields: () => FIELDS,
  validate(header, offset, fileLength) {
    if (header.length < 4 || !MAGIC.every((b, i) => header[i] === b)) return null;
    if (header.length < HEADER) {
      return makeFinding(offset, 'U-Boot uImage', 'low', ['magic matched', 'truncated: uImage header is incomplete'], {});
    }
    const hcrc = u32be(header, 4);
    // Copy: header may be a view into a caller-owned buffer (Buffer.slice is a view in Node).
    const zeroed = new Uint8Array(header.subarray(0, HEADER));
    zeroed[4] = zeroed[5] = zeroed[6] = zeroed[7] = 0;
    const computed = crc32(zeroed) >>> 0;
    const dataSize = u32be(header, 12);
    const dcrc = u32be(header, 24);
    const os = OS[header[28]!] ?? `os ${header[28]}`;
    const arch = ARCH[header[29]!] ?? `arch ${header[29]}`;
    const image = IMAGE[header[30]!] ?? `type ${header[30]}`;
    const compression = COMP[header[31]!] ?? `compression ${header[31]}`;
    const rawName = ascii(header, 32, 64).trim();
    const meta: Record<string, string | number> = {
      dataSize,
      dataCrc: hex32(dcrc),
      loadAddress: hex32(u32be(header, 16)),
      entryPoint: hex32(u32be(header, 20)),
      os,
      architecture: arch,
      imageType: image,
      compression,
      createdAt: u32be(header, 8),
    };
    if (rawName) meta.name = rawName.replace(/[\u0000-\u001f\u007f]/g, '').trim();
    if (computed !== hcrc) {
      return makeFinding(offset, 'U-Boot uImage', 'low', [
        `header CRC32 mismatch (stored ${hex32(hcrc)}, computed ${hex32(computed)})`,
      ], meta);
    }
    const total = HEADER + dataSize;
    const remain = fileLength - offset;
    if (total > remain) {
      return makeFinding(offset, 'U-Boot uImage', 'medium', [
        'header CRC32 ok',
        `truncated: header declares ${total} bytes but only ${remain} remain`,
      ], meta);
    }
    return makeFinding(offset, 'U-Boot uImage', 'high', ['header CRC32 ok', 'declared size fits the file'], meta, total);
  },
  async verifyData(source: ByteSource, finding: Finding, _header, ctx?: VerifyContext): Promise<Finding | null> {
    const dataSize = Number(finding.meta.dataSize ?? 0);
    const stored = parseInt(String(finding.meta.dataCrc ?? '0'), 16) >>> 0;
    let crc = 0;
    let done = 0;
    const start = finding.offset + HEADER;
    const step = 1024 * 1024;
    while (done < dataSize) {
      if (ctx?.cancelled?.()) return null;
      const end = Math.min(dataSize, done + step);
      const chunk = await source.read(start + done, start + end);
      if (!chunk.length) {
        finding.confidence = 'medium';
        finding.reasons = ['header CRC32 ok', 'truncated while reading data for CRC32'];
        return finding;
      }
      crc = crc32(chunk, crc);
      done = end;
    }
    crc = crc >>> 0;
    if (crc === stored) {
      finding.reasons = ['header CRC32 ok', 'data CRC32 ok', 'declared size fits the file'];
    } else {
      finding.confidence = 'medium';
      finding.reasons = ['header CRC32 ok', `data CRC32 mismatch (stored ${hex32(stored)}, computed ${hex32(crc)})`];
    }
    return finding;
  },
};
