import { Lru } from '../lib/lru';

export interface CachedText {
  text: string;
  eol: '\n' | '\r\n';
  bom: boolean;
  validUtf8: boolean;
}

/** Recently read small text files (8 MB total, shared by cat, grep, more and notepad). */
export const textCache = new Lru<string, CachedText>(8 * 1024 * 1024);

export const TEXT_CACHE_FILE_LIMIT = 512 * 1024;

export function cacheKey(blobId: string, size: number): string {
  return `${blobId}:${size}`;
}

export function cachePut(key: string, file: CachedText): void {
  // JS strings are UTF-16: count two bytes per code unit.
  textCache.set(key, file, file.text.length * 2 + 128);
}

export function cacheDelete(blobId: string): void {
  for (const k of [...textCache.keys()]) {
    if (k.startsWith(blobId + ':')) textCache.delete(k);
  }
}
