/// <reference lib="webworker" />
import * as Comlink from 'comlink';
import { Sha256 } from '../lib/sha256';
import type { HexWorkerApi } from '../hex/worker-api';

const CHUNK = 4 * 1024 * 1024;
const cancelled = new Set<number>();

const api: HexWorkerApi = {
  cancel(jobId: number): void {
    cancelled.add(jobId);
  },

  async hash(blob: Blob, jobId: number, onProgress?: (done: number, total: number) => void): Promise<string> {
    const sha = new Sha256();
    let lastProgress = 0;
    try {
      for (let offset = 0; offset < blob.size; offset += CHUNK) {
        if (cancelled.delete(jobId)) return '';
        const end = Math.min(blob.size, offset + CHUNK);
        const bytes = new Uint8Array(await blob.slice(offset, end).arrayBuffer());
        if (cancelled.delete(jobId)) return '';
        sha.update(bytes);
        const now = performance.now();
        if (onProgress && (end >= blob.size || now - lastProgress >= 100)) {
          lastProgress = now;
          onProgress(end, blob.size);
        }
      }
      if (cancelled.delete(jobId)) return '';
      return sha.hex();
    } catch (error) {
      cancelled.delete(jobId);
      throw error;
    }
  },
};

Comlink.expose(api);
