import type { HexSearchRequest, HexSearchResponse } from './search';
import type { EntropyMapData } from './entropy';
import type { HexString } from './strings';
import type { Finding } from './signatures/types';

export interface HexEntropyRequest {
  windowSize: number;
  bins: number;
}

export type HexEntropyResponse =
  | { ok: true; map: EntropyMapData; cancelled: boolean; scanned: number; total: number }
  | { ok: false; error: string };

export interface HexStringsRequest {
  minLength: number;
  maxStrings: number;
}

export type HexStringsResponse =
  | {
      ok: true;
      strings: HexString[];
      truncated: boolean;
      cancelled: boolean;
      scanned: number;
      total: number;
      minLength: number;
    }
  | { ok: false; error: string };

export interface HexSignaturesRequest {
  /** 1 = any offset, otherwise only structure starts aligned to this byte count. */
  align: number;
  /** Raw JSON of the editable signature file, when present. */
  customText?: string;
}

export type HexSignaturesResponse =
  | {
      ok: true;
      findings: Finding[];
      truncated: boolean;
      cancelled: boolean;
      scanned: number;
      total: number;
      align: number;
    }
  | { ok: false; error: string };

/** Shared type for the Hex Analyser worker (Comlink proxy). */
export interface HexWorkerApi {
  /**
   * Incremental SHA-256 over a Blob, in the worker. `onProgress` is called at
   * most 10 times a second. Returns '' when the job was cancelled.
   */
  hash(blob: Blob, jobId: number, onProgress?: (done: number, total: number) => void): Promise<string>;
  /**
   * Search a Blob in streaming chunks with overlap. Progress is reported at most
   * 10 times a second; cancellation stops at the next chunk boundary.
   */
  search(
    blob: Blob,
    jobId: number,
    request: HexSearchRequest,
    onProgress?: (done: number, total: number, count: number) => void,
  ): Promise<HexSearchResponse>;
  /** Progressive whole-file entropy / byte-class map; onMap is called at most 10 times a second. */
  entropy(
    blob: Blob,
    jobId: number,
    request: HexEntropyRequest,
    onProgress?: (done: number, total: number, computed: number) => void,
    onMap?: (map: EntropyMapData, final: boolean) => void,
  ): Promise<HexEntropyResponse>;
  /** Streaming strings scan for ASCII/UTF-8/UTF-16 LE/BE. */
  strings(
    blob: Blob,
    jobId: number,
    request: HexStringsRequest,
    onProgress?: (done: number, total: number, count: number) => void,
  ): Promise<HexStringsResponse>;
  /** Tier 1 signature scan with optional alignment and full-data verification. */
  signatures(
    blob: Blob,
    jobId: number,
    request: HexSignaturesRequest,
    onProgress?: (done: number, total: number, count: number) => void,
  ): Promise<HexSignaturesResponse>;
  cancel(jobId: number): void;
}
