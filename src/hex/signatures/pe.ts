import { makeFinding, u16le, u32le, type FieldRange, type Signature } from './types';

const MAGIC = Uint8Array.of(0x4d, 0x5a);
const PE_SIG = [0x50, 0x45, 0x00, 0x00];
const MACHINES: Record<number, string> = {
  0x14c: 'x86', 0x8664: 'x86-64', 0x1c0: 'ARM', 0x1c4: 'ARMv7', 0xaa64: 'ARM64', 0x200: 'IA64',
};

function lfanew(header: Uint8Array): number | undefined {
  if (header.length < 0x40) return undefined;
  const value = u32le(header, 0x3c);
  return value >= 0x40 ? value : undefined;
}

function fields(header: Uint8Array): FieldRange[] {
  const out: FieldRange[] = [
    { name: 'MZ signature', offset: 0, size: 2 },
    { name: 'PE header offset (e_lfanew)', offset: 0x3c, size: 4 },
  ];
  const pe = lfanew(header);
  if (pe !== undefined) {
    out.push(
      { name: 'PE signature', offset: pe, size: 4 },
      { name: 'machine', offset: pe + 4, size: 2 },
      { name: 'number of sections', offset: pe + 6, size: 2 },
      { name: 'time date stamp', offset: pe + 8, size: 4 },
      { name: 'optional header size', offset: pe + 20, size: 2 },
      { name: 'characteristics', offset: pe + 22, size: 2 },
    );
  }
  return out;
}

export const peSignature: Signature = {
  id: 'pe',
  magic: MAGIC,
  magicOffset: 0,
  headerBytes: 2048,
  fields,
  validate(header, offset, fileLength) {
    if (header.length < 2 || header[0] !== 0x4d || header[1] !== 0x5a) return null;
    if (header.length < 0x40) return makeFinding(offset, 'PE executable', 'low', ['MZ magic matched', 'truncated: DOS header is incomplete'], {});
    const pe = lfanew(header);
    if (pe === undefined) return null;
    const remain = fileLength - offset;
    if (pe + 24 > remain) {
      return makeFinding(offset, 'PE executable', 'low', ['MZ magic matched', 'truncated: PE header extends past end of file'], {});
    }
    if (pe + 24 > header.length) return null;
    if (!PE_SIG.every((b, i) => header[pe + i] === b)) return null;
    const machine = u16le(header, pe + 4);
    const sections = u16le(header, pe + 6);
    const optionalSize = u16le(header, pe + 20);
    if (sections < 1 || sections > 96 || machine === 0) return null;
    const optEnd = pe + 24 + optionalSize;
    const tableEnd = optEnd + sections * 40;
    const kind = optionalSize >= 2 && pe + 26 <= header.length && optEnd <= remain;
    let optionalMagic = 0;
    if (kind) optionalMagic = u16le(header, pe + 24);
    const bitness = optionalMagic === 0x20b ? 'PE32+' : optionalMagic === 0x10b ? 'PE32' : 'PE';
    const typeName = `${bitness} executable`;
    const meta = {
      machine: MACHINES[machine] ?? `0x${machine.toString(16)}`,
      sections,
      optionalHeaderSize: optionalSize,
      optionalMagic: `0x${optionalMagic.toString(16)}`,
    };
    if (tableEnd > remain || optEnd > remain) {
      return makeFinding(offset, typeName, 'medium', ['MZ and PE signatures agree', 'sane section count', 'truncated: section table extends past end of file'], meta);
    }
    return makeFinding(offset, typeName, 'high', ['MZ and PE signatures agree', 'sane section count', 'optional header and section table fit inside the file'], meta);
  },
};
