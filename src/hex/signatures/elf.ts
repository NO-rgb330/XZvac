import { makeFinding, u16be, u16le, u32be, u32le, u64be, u64le, type FieldRange, type Signature } from './types';

const MAGIC = Uint8Array.of(0x7f, 0x45, 0x4c, 0x46);
function at(b: Uint8Array, o: number, size: number, le: boolean): number | undefined {
  if (o + size > b.length) return undefined;
  if (size === 2) return le ? u16le(b, o) : u16be(b, o);
  if (size === 4) return le ? u32le(b, o) : u32be(b, o);
  return undefined;
}
function at64(b: Uint8Array, o: number, le: boolean): bigint | undefined {
  if (o + 8 > b.length) return undefined;
  return le ? u64le(b, o) : u64be(b, o);
}
function fields(header: Uint8Array): FieldRange[] {
  const cls = header[4] === 2 ? 64 : 32;
  const common: FieldRange[] = [
    { name: 'magic', offset: 0, size: 4 },
    { name: 'class', offset: 4, size: 1 },
    { name: 'data encoding', offset: 5, size: 1 },
    { name: 'ident version', offset: 6, size: 1 },
    { name: 'os abi', offset: 7, size: 1 },
    { name: 'type', offset: 16, size: 2 },
    { name: 'machine', offset: 18, size: 2 },
    { name: 'version', offset: 20, size: 4 },
    { name: 'entry', offset: 24, size: cls === 64 ? 8 : 4 },
  ];
  if (cls === 64) {
    return common.concat([
      { name: 'program header offset', offset: 32, size: 8 },
      { name: 'section header offset', offset: 40, size: 8 },
      { name: 'flags', offset: 48, size: 4 },
      { name: 'header size', offset: 52, size: 2 },
      { name: 'program entry size', offset: 54, size: 2 },
      { name: 'program header count', offset: 56, size: 2 },
      { name: 'section entry size', offset: 58, size: 2 },
      { name: 'section header count', offset: 60, size: 2 },
      { name: 'string table index', offset: 62, size: 2 },
    ]);
  }
  return common.concat([
    { name: 'program header offset', offset: 28, size: 4 },
    { name: 'section header offset', offset: 32, size: 4 },
    { name: 'flags', offset: 36, size: 4 },
    { name: 'header size', offset: 40, size: 2 },
    { name: 'program entry size', offset: 42, size: 2 },
    { name: 'program header count', offset: 44, size: 2 },
    { name: 'section entry size', offset: 46, size: 2 },
    { name: 'section header count', offset: 48, size: 2 },
    { name: 'string table index', offset: 50, size: 2 },
  ]);
}

export const elfSignature: Signature = {
  id: 'elf',
  magic: MAGIC,
  magicOffset: 0,
  headerBytes: 64,
  fields,
  validate(header, offset, fileLength) {
    if (header.length < 4 || !MAGIC.every((b, i) => header[i] === b)) return null;
    if (header.length >= 6) {
      const c = header[4]!;
      const d = header[5]!;
      if ((c !== 1 && c !== 2) || (d !== 1 && d !== 2)) return null;
    }
    if (header.length < 16) {
      return makeFinding(offset, 'ELF', 'low', ['magic matched', 'truncated: ELF identification is incomplete'], {});
    }
    const cls = header[4]!;
    const data = header[5]!;
    const bits = cls === 2 ? 64 : 32;
    const le = data === 1;
    const endian = le ? 'little' : 'big';
    const typeName = `ELF ${bits}-bit ${endian}-endian`;
    const need = bits === 64 ? 64 : 52;
    if (header.length < need) {
      return makeFinding(offset, typeName, 'low', ['magic matched', 'truncated: ELF header is incomplete'], {});
    }
    if (header[6] !== 1) return null;
    const etype = at(header, 16, 2, le);
    const machine = at(header, 18, 2, le);
    const version = at(header, 20, 4, le);
    const ehsize = at(header, bits === 64 ? 52 : 40, 2, le);
    const phoff = bits === 64 ? (at64(header, 32, le) ?? 0n) : BigInt(at(header, 28, 4, le) ?? 0);
    const shoff = bits === 64 ? (at64(header, 40, le) ?? 0n) : BigInt(at(header, 32, 4, le) ?? 0);
    const phentsize = at(header, bits === 64 ? 54 : 42, 2, le) ?? 0;
    const phnum = at(header, bits === 64 ? 56 : 44, 2, le) ?? 0;
    const shentsize = at(header, bits === 64 ? 58 : 46, 2, le) ?? 0;
    const shnum = at(header, bits === 64 ? 60 : 48, 2, le) ?? 0;
    if (version !== 1 || ehsize !== need) return null;
    const remain = BigInt(fileLength - offset);
    const meta = {
      class: bits === 64 ? 'ELF64' : 'ELF32',
      endian,
      type: etype ?? 0,
      machine: machine ?? 0,
      programHeaders: phnum,
      sectionHeaders: shnum,
    };
    if (phnum > 0 && (phoff > remain || phoff + BigInt(phentsize) * BigInt(phnum) > remain)) {
      return makeFinding(offset, typeName, 'medium', [
        'ELF class, encoding and version are valid',
        'truncated: program header table extends past end of file',
      ], meta);
    }
    if (shnum > 0 && (shoff > remain || shoff + BigInt(shentsize) * BigInt(shnum) > remain)) {
      return makeFinding(offset, typeName, 'medium', [
        'ELF class, encoding and version are valid',
        'truncated: section header table extends past end of file',
      ], meta);
    }
    if (etype === undefined || machine === undefined) return null;
    return makeFinding(offset, typeName, 'high', [
      'class/data encoding and ELF version are valid',
      'program and section tables fit inside the file',
    ], meta);
  },
};
