/// <reference lib="webworker" />
import * as Comlink from 'comlink';
import { Sha256 } from '../lib/sha256';
import type { HexWorkerApi } from '../hex/worker-api';
import { BlobSource } from '../hex/source';
import { searchSource } from '../hex/search';
import { computeEntropyMap } from '../hex/entropy';
import { scanStrings } from '../hex/strings';
import { scanSignatures } from '../hex/signatures/scan';
import { parseCustomSignatureText } from '../hex/signatures/custom';

const HASH_CHUNK = 4 * 1024 * 1024;
const SEARCH_CHUNK = 2 * 1024 * 1024;
const cancelled = new Set<number>();

const api: HexWorkerApi = {
  cancel(jobId: number): void {
    cancelled.add(jobId);
  },

  async hash(blob: Blob, jobId: number, onProgress?: (done: number, total: number) => void): Promise<string> {
    const sha = new Sha256();
    let lastProgress = 0;
    try {
      for (let offset = 0; offset < blob.size; offset += HASH_CHUNK) {
        if (cancelled.delete(jobId)) return '';
        const end = Math.min(blob.size, offset + HASH_CHUNK);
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

  async search(blob: Blob, jobId: number, request, onProgress?: (done: number, total: number, count: number) => void) {
    let lastProgress = 0;
    try {
      const source = new BlobSource(blob);
      const outcome = await searchSource(source, request, {
        chunkSize: SEARCH_CHUNK,
        cancelled: () => cancelled.has(jobId),
        onProgress: (done, total, count) => {
          const now = performance.now();
          if (onProgress && (done >= total || now - lastProgress >= 100)) {
            lastProgress = now;
            onProgress(done, total, count);
          }
        },
      });
      cancelled.delete(jobId);
      return { ok: true as const, ...outcome };
    } catch (error) {
      cancelled.delete(jobId);
      return { ok: false as const, error: (error as Error)?.message ?? String(error) };
    }
  },

  async entropy(blob: Blob, jobId: number, request, onProgress?, onMap?) {
    let lastProgress = 0;
    try {
      const source = new BlobSource(blob);
      const outcome = await computeEntropyMap(source, {
        windowSize: request.windowSize,
        bins: request.bins,
        chunkSize: SEARCH_CHUNK,
        cancelled: () => cancelled.has(jobId),
        onProgress: (done, total, computed) => {
          const now = performance.now();
          if (onProgress && (done >= total || now - lastProgress >= 100)) {
            lastProgress = now;
            onProgress(done, total, computed);
          }
        },
        onMap: (map, final) => {
          if (onMap) onMap(map, final);
        },
      });
      cancelled.delete(jobId);
      return {
        ok: true as const,
        map: outcome.map,
        cancelled: outcome.cancelled,
        scanned: outcome.scanned,
        total: outcome.total,
      };
    } catch (error) {
      cancelled.delete(jobId);
      return { ok: false as const, error: (error as Error)?.message ?? String(error) };
    }
  },

  async strings(blob: Blob, jobId: number, request, onProgress?: (done: number, total: number, count: number) => void) {
    let lastProgress = 0;
    try {
      const source = new BlobSource(blob);
      const outcome = await scanStrings(source, {
        minLength: request.minLength,
        maxStrings: request.maxStrings,
        chunkSize: SEARCH_CHUNK,
        cancelled: () => cancelled.has(jobId),
        onProgress: (done, total, count) => {
          const now = performance.now();
          if (onProgress && (done >= total || now - lastProgress >= 100)) {
            lastProgress = now;
            onProgress(done, total, count);
          }
        },
      });
      cancelled.delete(jobId);
      return { ok: true as const, ...outcome };
    } catch (error) {
      cancelled.delete(jobId);
      return { ok: false as const, error: (error as Error)?.message ?? String(error) };
    }
  },

  async signatures(blob: Blob, jobId: number, request, onProgress?: (done: number, total: number, count: number) => void) {
    let lastProgress = 0;
    try {
      const custom = request.customText ? parseCustomSignatureText(request.customText) : undefined;
      const outcome = await scanSignatures(new BlobSource(blob), {
        align: request.align,
        chunkSize: SEARCH_CHUNK,
        ...(custom?.ok && custom.signatures.length ? { extraSignatures: custom.signatures } : {}),
        cancelled: () => cancelled.has(jobId),
        onProgress: (done, total, count) => {
          const now = performance.now();
          if (onProgress && (done >= total || now - lastProgress >= 100)) {
            lastProgress = now;
            onProgress(done, total, count);
          }
        },
      });
      cancelled.delete(jobId);
      return { ok: true as const, ...outcome };
    } catch (error) {
      cancelled.delete(jobId);
      return { ok: false as const, error: (error as Error)?.message ?? String(error) };
    }
  },
};

Comlink.expose(api);
