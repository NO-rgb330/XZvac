/** MBR and GPT partition table inspector. */
import type { ByteSource } from '../source';
import { baseReport, hex, readAt, u32, u64, type BinaryReport, type InfoTable } from './core';

const MBR_TYPES: Record<number, string> = {
  0x01: 'FAT12', 0x04: 'FAT16 <32M', 0x05: 'Extended INT13', 0x06: 'FAT16', 0x07: 'NTFS/exFAT/HPFS',
  0x0b: 'FAT32', 0x0c: 'FAT32 LBA', 0x0e: 'FAT16 LBA', 0x0f: 'Extended LBA', 0x11: 'Hidden FAT12',
  0x27: 'Windows recovery', 0x39: 'Plan 9', 0x42: 'Windows dynamic', 0x82: 'Linux swap', 0x83: 'Linux',
  0x85: 'Linux extended', 0x8e: 'Linux LVM', 0xa5: 'FreeBSD', 0xa6: 'OpenBSD', 0xaf: 'HFS/HFS+',
  0xee: 'GPT protective', 0xef: 'EFI system', 0xfd: 'Linux RAID',
};

function guid(b: Uint8Array, at: number): string {
  const d1 = u32(b, at, true);
  const d2 = b[at + 4]! | (b[at + 5]! << 8);
  const d3 = b[at + 6]! | (b[at + 7]! << 8);
  const rest = Array.from(b.subarray(at + 8, at + 16), (x) => x.toString(16).padStart(2, '0')).join('');
  return `${d1.toString(16).padStart(8, '0')}-${d2.toString(16).padStart(4, '0')}-${d3.toString(16).padStart(4, '0')}-${rest.slice(0, 4)}-${rest.slice(4)}`.toUpperCase();
}

function utf16Name(b: Uint8Array, at: number, maxBytes: number): string {
  let out = '';
  for (let i = 0; i + 2 <= maxBytes; i += 2) {
    const c = b[at + i]! | (b[at + i + 1]! << 8);
    if (!c) break;
    out += c >= 0x20 && c < 0x7f ? String.fromCharCode(c) : '.';
  }
  return out.trim();
}

export async function parsePartitionsInfo(source: ByteSource): Promise<BinaryReport | undefined> {
  if (source.length < 512) return undefined;
  const head = await readAt(source, 0, 512);
  if (head.length < 512) return undefined;
  const hasMbrSig = head[510] === 0x55 && head[511] === 0xaa;
  const gptH = await readAt(source, 512, 92);
  const hasGpt = gptH.length >= 92 && gptH[0] === 0x45 && gptH[1] === 0x46 && gptH[2] === 0x49 && gptH[3] === 0x20 && gptH[4] === 0x50 && gptH[5] === 0x41 && gptH[6] === 0x52 && gptH[7] === 0x54;
  const validMbrEntries = hasMbrSig ? [0, 1, 2, 3].filter((i) => head[446 + i * 16 + 4] !== 0) : [];
  if (!hasGpt && !validMbrEntries.length) return undefined;
  const report = baseReport('Partition table', hasGpt ? 'GPT partition table' : 'MBR partition table');
  report.endian = 'little';
  const mbrRows: InfoTable['rows'] = [];
  const gptRows: InfoTable['rows'] = [];
  if (hasMbrSig) {
    for (let i = 0; i < 4; i++) {
      const at = 446 + i * 16;
      const status = head[at]!;
      const type = head[at + 4]!;
      const start = u32(head, at + 8, true);
      const sectors = u32(head, at + 12, true);
      if (!type && !sectors) continue;
      const off = start * 512;
      const size = sectors * 512;
      mbrRows.push({ cells: [`#${i + 1}`, status === 0x80 ? 'boot' : status === 0 ? '-' : hex(status, 2), `${hex(type, 2)} ${MBR_TYPES[type] ?? 'unknown'}`, String(start), String(sectors), hex(off, 8), hex(size, 8)], offset: off, length: size });
      report.sections.push({ name: `MBR partition ${i + 1} (${MBR_TYPES[type] ?? hex(type, 2)})`, kind: 'partition', offset: off, size: Math.min(size, Math.max(0, source.length - off)), details: `type ${hex(type, 2)}, LBA ${start}, ${sectors} sectors` });
    }
    if (mbrRows.length) report.tables.push({ title: `MBR partitions (${mbrRows.length})`, columns: ['#', 'Boot', 'Type', 'Name', 'Start LBA', 'Sectors', 'Offset', 'Size'], rows: mbrRows });
    const diskSig = hex(u32(head, 440, true), 8);
    report.summary.push({ name: 'MBR signature', value: '55 AA present' }, { name: 'Disk signature', value: diskSig });
  }
  if (hasGpt) {
    report.format = 'GPT';
    report.title = 'GPT partition table';
    const h = gptH;
    const revision = u32(h, 8, true);
    const headerSize = u32(h, 12, true);
    const currentLba = u64(h, 24, true) ?? 0;
    const backupLba = u64(h, 32, true) ?? 0;
    const firstUsable = u64(h, 40, true) ?? 0;
    const lastUsable = u64(h, 48, true) ?? 0;
    const diskGuid = guid(h, 56);
    const entriesLba = u64(h, 72, true) ?? 0;
    const numEntries = u32(h, 80, true);
    const entrySize = u32(h, 84, true);
    const entriesCrc = u32(h, 88, true);
    report.summary.push(
      { name: 'Revision', value: `0x${revision.toString(16)}` },
      { name: 'Header size', value: `${headerSize} bytes` },
      { name: 'Current / backup LBA', value: `${currentLba} / ${backupLba}` },
      { name: 'Usable LBAs', value: `${firstUsable}..${lastUsable}` },
      { name: 'Disk GUID', value: diskGuid },
      { name: 'Partition entries', value: `${numEntries} x ${entrySize} bytes at LBA ${entriesLba}` },
      { name: 'Entries CRC32', value: hex(entriesCrc, 8) },
    );
    if (entrySize < 128 || entrySize > 4096 || numEntries > 4096) {
      report.notes.push('GPT entry count/size is unreasonable; entries were not parsed.');
    } else {
      const entries = await readAt(source, entriesLba * 512, Math.min(numEntries * entrySize, 1024 * 1024));
      const count = Math.min(numEntries, Math.floor(entries.length / entrySize));
      for (let i = 0; i < count; i++) {
        const at = i * entrySize;
        const typeGuid = guid(entries, at);
        if (typeGuid === '00000000-0000-0000-0000-000000000000') continue;
        const uniqueGuid = guid(entries, at + 16);
        const firstLba = u64(entries, at + 32, true) ?? 0;
        const lastLba = u64(entries, at + 40, true) ?? 0;
        const name = utf16Name(entries, at + 56, 72);
        const off = firstLba * 512;
        const size = Math.max(0, lastLba - firstLba + 1) * 512;
        gptRows.push({ cells: [`#${i + 1}`, name || '(unnamed)', typeGuid, uniqueGuid, String(firstLba), String(lastLba), hex(off, 8), hex(size, 8)], offset: off, length: size });
        report.sections.push({ name: `GPT partition ${i + 1}${name ? ` (${name})` : ''}`, kind: 'partition', offset: off, size: Math.min(size, Math.max(0, source.length - off)), details: `type ${typeGuid}, LBA ${firstLba}..${lastLba}` });
      }
      if (gptRows.length) report.tables.push({ title: `GPT partitions (${gptRows.length})`, columns: ['#', 'Name', 'Type GUID', 'Unique GUID', 'First LBA', 'Last LBA', 'Offset', 'Size'], rows: gptRows });
      else report.notes.push('GPT has no non-empty partition entries.');
    }
  }
  return report;
}
