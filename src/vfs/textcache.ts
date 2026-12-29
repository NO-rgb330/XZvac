import { Lru } from '../lib/lru';

/** Recently read small text files (8 MB total, shared by cat, grep, more and notepad). */
export const textCache = new Lru<string, string>(8 * 1024 * 1024);

export const TEXT_CACHE_FILE_LIMIT = 512 * 1024;

export function cacheKey(blobId: string, size: number): string {
  return `${blobId}:${size}`;
}

export function cachePut(key: string, text: string): void {
  // JS strings are UTF-16: count two bytes per code unit.
  textCache.set(key, text, text.length * 2 + 64);
}

export function cacheDelete(blobId: string): void {
  for (const k of [...textCache.keys()]) {
    if (k.startsWith(blobId + ':')) textCache.delete(k);
  }
}
