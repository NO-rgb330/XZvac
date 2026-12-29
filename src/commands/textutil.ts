import { CliError } from '../shell/errors';
import type { Inode } from '../vfs/types';
import { decodeTextBytes } from '../vfs/text';
import { cacheKey, cachePut, TEXT_CACHE_FILE_LIMIT, textCache } from '../vfs/textcache';
import { describeMime, looksBinary } from '../media/sniff';
import type { Vfs } from '../vfs/vfs';

export interface TextFile {
  text: string;
  eol: '\n' | '\r\n';
  bom: boolean;
  validUtf8: boolean;
}

export function binaryMessage(name: string): string {
  return `'${name}' isn't a text file. Try 'start ${name}' to preview it.`;
}

export function notTextError(name: string, mime: string): CliError {
  return new CliError(`'${name}' isn't a text file${mime ? ` (${describeMime(mime)})` : ''}. Try 'start ${name}' to preview it.`);
}

/** True when the first 4 KB look binary. */
export async function looksBinaryFile(vfs: Vfs, node: Inode): Promise<boolean> {
  if (node.type !== 'file' || !node.blobId) return false;
  if (node.size === 0) return false;
  const file = await vfs.openBlob(node);
  const head = new Uint8Array(await file.slice(0, 4096).arrayBuffer());
  return looksBinary(head);
}

/** Read and decode a whole text file under a size limit, using the 8 MB shared text cache. */
export async function loadText(
  vfs: Vfs,
  node: Inode,
  opts: { maxBytes?: number; maxBytesMessage?: string } = {},
): Promise<TextFile> {
  if (node.type !== 'file' || !node.blobId) throw notTextError(node.name, node.mime);
  const maxBytes = opts.maxBytes ?? 8 * 1024 * 1024;
  if (node.size > maxBytes) {
    throw new CliError(opts.maxBytesMessage ?? `'${node.name}' is too big to open as text here (${node.size} bytes).`);
  }
  const key = cacheKey(node.blobId, node.size);
  const cached = textCache.get(key);
  if (cached !== undefined) {
    return { text: cached, eol: cached.includes('\r\n') ? '\r\n' : '\n', bom: false, validUtf8: true };
  }
  const file = await vfs.openBlob(node);
  const bytes = new Uint8Array(await file.arrayBuffer());
  const dec = decodeTextBytes(bytes);
  if (dec.binary) throw notTextError(node.name, node.mime);
  if (node.size <= TEXT_CACHE_FILE_LIMIT) cachePut(key, dec.text);
  return { text: dec.text, eol: dec.eol, bom: dec.bom, validUtf8: dec.validUtf8 };
}

/** Split into display lines (no trailing empty line for a final newline). */
export function splitLines(text: string): string[] {
  if (text === '') return [];
  const lines = text.split(/\r?\n/);
  if (lines.at(-1) === '') lines.pop();
  return lines;
}

/**
 * Read only the first `wanted` lines of a blob, growing the slice 64 KB → 256 KB → 1 MB → 4 MB.
 * Never reads the whole file unless needed. Mirrors the section 26.2 fast path.
 */
export async function readFirstLines(
  file: Blob,
  wanted: number,
): Promise<{ lines: string[]; more: boolean; sliceLimited: boolean }> {
  let bytes = 64 * 1024;
  let last: { lines: string[]; more: boolean; sliceLimited: boolean } = { lines: [], more: file.size > 0, sliceLimited: false };
  for (;;) {
    const end = Math.min(bytes, file.size);
    const text = await file.slice(0, end).text();
    const whole = end >= file.size;
    const lines = text.split(/\r?\n/);
    if (whole && lines.at(-1) === '') lines.pop();
    if (!whole) lines.pop(); // the last line may be cut in half
    last = {
      lines: lines.slice(0, wanted),
      more: !whole || lines.length > wanted,
      sliceLimited: !whole && lines.length < wanted,
    };
    if (whole || lines.length >= wanted || bytes >= 4 * 1024 * 1024) return last;
    bytes *= 4;
  }
}

export function countWords(text: string): number {
  const m = text.match(/\S+/g);
  return m ? m.length : 0;
}
