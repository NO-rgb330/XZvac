import { makeFinding, u32be, type FieldRange, type Signature } from './types';

const MAGIC = Uint8Array.of(0xd0, 0x0d, 0xfe, 0xed);
const HEADER = 40;
const FIELDS: FieldRange[] = [
  { name: 'magic', offset: 0, size: 4 },
  { name: 'total size', offset: 4, size: 4 },
  { name: 'structure block offset', offset: 8, size: 4 },
  { name: 'strings block offset', offset: 12, size: 4 },
  { name: 'memory reserve map offset', offset: 16, size: 4 },
  { name: 'version', offset: 20, size: 4 },
  { name: 'last compatible version', offset: 24, size: 4 },
  { name: 'boot cpu phys id', offset: 28, size: 4 },
  { name: 'strings block size', offset: 32, size: 4 },
  { name: 'structure block size', offset: 36, size: 4 },
];

export const dtbSignature: Signature = {
  id: 'dtb',
  magic: MAGIC,
  magicOffset: 0,
  headerBytes: HEADER,
  fields: () => FIELDS,
  validate(header, offset, fileLength) {
    if (header.length < 4 || !MAGIC.every((b, i) => header[i] === b)) return null;
    if (header.length < HEADER) {
      return makeFinding(offset, 'Device Tree Blob (DTB)', 'low', ['DTB magic matched', 'truncated: DTB header is incomplete'], {});
    }
    const totalSize = u32be(header, 4);
    const offStruct = u32be(header, 8);
    const offStrings = u32be(header, 12);
    const offRsv = u32be(header, 16);
    const version = u32be(header, 20);
    const lastComp = u32be(header, 24);
    const sizeStrings = u32be(header, 32);
    const sizeStruct = u32be(header, 36);
    if (totalSize < HEADER || version < 16 || lastComp > version) return null;
    if (offStruct < HEADER || offStrings < HEADER || offRsv < HEADER) return null;
    if (offStruct + sizeStruct > totalSize || offStrings + sizeStrings > totalSize || offRsv + 8 > totalSize) return null;
    const meta = { totalSize, version, lastCompatibleVersion: lastComp, structureOffset: offStruct, stringsOffset: offStrings };
    if (totalSize > fileLength - offset) {
      return makeFinding(offset, 'Device Tree Blob (DTB)', 'medium', [
        'header offsets fit the declared total size',
        'truncated: total size exceeds the remaining file',
      ], meta);
    }
    return makeFinding(offset, 'Device Tree Blob (DTB)', 'high', ['DTB magic matched', 'total size and offsets fit the file'], meta, totalSize);
  },
};
