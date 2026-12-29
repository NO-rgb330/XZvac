import { describe, expect, it } from 'vitest';
import {
  ZipError,
  methodFor,
  readZipDirectory,
  readZipEntry,
  safeEntry,
  writeZip,
  type ZipInput,
} from '../../src/lib/zip';

const enc = new TextEncoder();
const dec = new TextDecoder();

async function zipToBlob(entries: ZipInput[]): Promise<Blob> {
  const parts: Uint8Array[] = [];
  await writeZip(entries, (chunk) => {
    // Copy: the writer may reuse buffers even though the current implementation does not.
    parts.push(new Uint8Array(chunk));
  });
  return new Blob(parts as unknown as BlobPart[], { type: 'application/zip' });
}

const sampleText = Array.from({ length: 200 }, (_, i) => `line ${i + 1}: the quick brown fox jumps over the lazy dog`).join('\n');

describe('safeEntry', () => {
  it('accepts ordinary relative paths and normalises backslashes', () => {
    expect(safeEntry('home/user/notes.txt')).toEqual(['home', 'user', 'notes.txt']);
    expect(safeEntry('home\\user\\a b.txt')).toEqual(['home', 'user', 'a b.txt']);
  });

  it('rejects traversal, absolute paths, drive letters and control characters', () => {
    expect(safeEntry('../etc/passwd')).toBeNull();
    expect(safeEntry('home/../../x')).toBeNull();
    expect(safeEntry('/home/user/a.txt')).toEqual(['home', 'user', 'a.txt']);
    expect(safeEntry('C:\\Windows\\system.ini')).toBeNull();
    expect(safeEntry('C:evil.txt')).toBeNull();
    expect(safeEntry('bad\u0001name.txt')).toBeNull();
    expect(safeEntry('bad\u0000name.txt')).toBeNull();
    expect(safeEntry('')).toBeNull();
    expect(safeEntry('///')).toBeNull();
  });
});

describe('methodFor', () => {
  it('stores already-compressed media and deflates text', () => {
    expect(methodFor('photo.jpg')).toBe(0);
    expect(methodFor('clip.mp4')).toBe(0);
    expect(methodFor('archive.zip')).toBe(0);
    expect(methodFor('blob.bin', 'image/png')).toBe(0);
    expect(methodFor('notes.txt')).toBe(8);
    expect(methodFor('data.json')).toBe(8);
    expect(methodFor('noext')).toBe(8);
  });
});

describe('writeZip / readZipDirectory / readZipEntry', () => {
  it('round-trips stored and deflated entries', async () => {
    const text = enc.encode(sampleText);
    const binary = new Uint8Array(256);
    for (let i = 0; i < binary.length; i++) binary[i] = i;
    const blob = await zipToBlob([
      { name: 'notes.txt', file: new Blob([text as unknown as BlobPart]), method: 8, date: new Date(2026, 0, 2, 3, 4, 6) },
      { name: 'folder/pic.bin', file: new Blob([binary as unknown as BlobPart]), method: 0 },
      { name: 'empty.txt', file: new Blob([]), method: 8 },
    ]);

    const entries = await readZipDirectory(blob);
    expect(entries.map((e) => e.name)).toEqual(['notes.txt', 'folder/pic.bin', 'empty.txt']);
    expect(entries[0]!.method).toBe(8);
    expect(entries[0]!.uncompressedSize).toBe(text.length);
    expect(entries[0]!.compressedSize).toBeLessThan(text.length);
    expect(entries[1]!.method).toBe(0);
    expect(entries[2]!.uncompressedSize).toBe(0);
    expect(entries.some((e) => e.isDir)).toBe(false);

    const back = await readZipEntry(blob, entries[0]!);
    expect(dec.decode(back)).toBe(sampleText);
    const backBin = await readZipEntry(blob, entries[1]!);
    expect([...backBin]).toEqual([...binary]);
    expect(await readZipEntry(blob, entries[2]!)).toEqual(new Uint8Array(0));
  });

  it('reports progress and includes directory entries as directories', async () => {
    const progress: Array<[number, number]> = [];
    const parts: Uint8Array[] = [];
    await writeZip(
      [
        { name: 'dir/', file: new Blob([]), method: 0 },
        { name: 'dir/a.txt', file: new Blob(['hello']), method: 0 },
      ],
      (c) => {
        parts.push(new Uint8Array(c));
      },
      { onProgress: (done, total) => progress.push([done, total]) },
    );
    expect(progress.at(-1)).toEqual([5, 5]);
    const blob = new Blob(parts as unknown as BlobPart[]);
    const entries = await readZipDirectory(blob);
    expect(entries[0]!.isDir).toBe(true);
    expect(entries[0]!.name).toBe('dir/');
  });

  it('rejects a non-zip and a truncated archive', async () => {
    await expect(readZipDirectory(new Blob(['not a zip file at all, definitely not']))).rejects.toBeInstanceOf(ZipError);
    const blob = await zipToBlob([{ name: 'a.txt', file: new Blob(['hello world']), method: 8 }]);
    const cut = blob.slice(0, blob.size - 10);
    await expect(readZipDirectory(cut)).rejects.toBeInstanceOf(ZipError);
  });

  it('refuses an entry that expands past its declared size or the caller limit', async () => {
    const blob = await zipToBlob([{ name: 'big.txt', file: new Blob([sampleText]), method: 8 }]);
    const entries = await readZipDirectory(blob);
    await expect(readZipEntry(blob, entries[0]!, 10)).rejects.toThrow(/too large to unpack/);

    // Declare a smaller uncompressed size than the compressed stream really expands to.
    const tampered = {
      ...entries[0]!,
      uncompressedSize: entries[0]!.uncompressedSize - 10,
    };
    await expect(readZipEntry(blob, tampered)).rejects.toThrow(/larger than its header says/);
  });

  it('detects a corrupted payload through the checksum', async () => {
    const stored = new Blob(['hello world', 'hello world']);
    const parts: Uint8Array[] = [];
    await writeZip([{ name: 'a.txt', file: stored, method: 0 }], (c) => {
      parts.push(new Uint8Array(c));
    });
    const blob = new Blob(parts as unknown as BlobPart[]);
    const entries = await readZipDirectory(blob);
    const bytes = new Uint8Array(await blob.arrayBuffer());
    const dataStart = 30 + enc.encode('a.txt').length;
    bytes[dataStart] = bytes[dataStart]! ^ 0x20;
    const broken = new Blob([bytes as unknown as BlobPart]);
    await expect(readZipEntry(broken, entries[0]!)).rejects.toThrow(/checksum/);
  });

  it('refuses an unsupported compression method', async () => {
    const blob = await zipToBlob([{ name: 'a.txt', file: new Blob(['x']), method: 0 }]);
    const [entry] = await readZipDirectory(blob);
    await expect(readZipEntry(blob, { ...entry!, method: 12 })).rejects.toThrow(/unsupported compression/);
  });
});

describe('ZIP64', () => {
  it('writes and reads an archive with 65,540 entries using ZIP64 end records', async () => {
    const count = 65540;
    const parts: Uint8Array[] = [];
    const entries: ZipInput[] = Array.from({ length: count }, (_, i) => ({
      name: `e${i}`,
      file: new Blob([]),
      method: 0,
    }));
    await writeZip(entries, (c) => {
      parts.push(new Uint8Array(c));
    });
    const blob = new Blob(parts as unknown as BlobPart[], { type: 'application/zip' });
    const back = await readZipDirectory(blob);
    expect(back).toHaveLength(count);
    expect(back[0]!.name).toBe('e0');
    expect(back[count - 1]!.name).toBe(`e${count - 1}`);
    expect(back.every((e) => e.uncompressedSize === 0)).toBe(true);
  }, 30_000);
});
