import { Pool } from '../lib/pool';
import type { ImageDims, ImageRequest } from '../workers/image.worker';

/** Pool sizes follow section 5.5: megapixel-dependent, spawned lazily, released when idle. */
export function imagePoolSize(width: number, height: number): number {
  const mp = (width * height) / 1_000_000;
  const cores = navigator.hardwareConcurrency || 4;
  if (mp < 2) return Math.max(1, Math.min(cores, 8));
  if (mp <= 8) return 4;
  return 2;
}

let pool: Pool<ImageRequest, never> | null = null;

function getPool(): Pool<ImageRequest, never> {
  pool ??= new Pool<ImageRequest, never>(
    () => new Worker(new URL('../workers/image.worker.ts', import.meta.url), { type: 'module', name: 'xzvac-image' }),
    Math.max(1, Math.min(navigator.hardwareConcurrency || 4, 8)),
  );
  return pool;
}

export function setImagePoolSize(n: number): void {
  if (pool) pool.resize(Math.max(1, Math.min(8, n)));
  else {
    // The pool does not exist yet; create it at the requested size so the first job honours it.
    pool = new Pool<ImageRequest, never>(
      () => new Worker(new URL('../workers/image.worker.ts', import.meta.url), { type: 'module', name: 'xzvac-image' }),
      Math.max(1, Math.min(8, n)),
    );
  }
}

export function releaseImagePool(): void {
  pool?.releaseIdle();
}

export async function imageEncode(
  source: Blob,
  type: 'image/webp' | 'image/jpeg' | 'image/png',
  quality: number,
  maxDim: number,
  dims?: { width: number; height: number },
): Promise<Blob> {
  if (dims) setImagePoolSize(imagePoolSize(dims.width, dims.height));
  return getPool().run({ op: 'encode', source, type, quality, maxDim });
}

export async function imageThumbnail(source: Blob, size: number): Promise<Blob> {
  return getPool().run({ op: 'thumbnail', source, size });
}

export async function imageRotate(source: Blob, degrees: 90 | 180 | 270): Promise<Blob> {
  return getPool().run({ op: 'rotate', source, degrees });
}

export async function imageAscii(source: Blob, cols: number): Promise<string> {
  return getPool().run({ op: 'ascii', source, cols });
}

export async function imageDimensions(source: Blob): Promise<ImageDims> {
  return getPool().run({ op: 'dimensions', source });
}
