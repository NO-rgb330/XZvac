/** Shared type for the Hex Analyser worker (Comlink proxy). */
export interface HexWorkerApi {
  /**
   * Incremental SHA-256 over a Blob, in the worker. `onProgress` is called at
   * most 10 times a second. Returns '' when the job was cancelled.
   */
  hash(blob: Blob, jobId: number, onProgress?: (done: number, total: number) => void): Promise<string>;
  cancel(jobId: number): void;
}
