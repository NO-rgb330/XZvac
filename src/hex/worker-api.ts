import type { HexSearchRequest, HexSearchResponse } from './search';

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
  cancel(jobId: number): void;
}
