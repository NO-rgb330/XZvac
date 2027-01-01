/// <reference lib="webworker" />
/** Binary diff worker: same-offset and aligned (anchors + Myers) comparison. */
import * as Comlink from 'comlink';
import { diffArrays, MAX_DIFF_FILE_BYTES, type DiffMode, type DiffWorkerApi } from '../hex/diff';

const MAX_LABEL = `${MAX_DIFF_FILE_BYTES / (1024 * 1024)} MB`;

const api: DiffWorkerApi = {
  async compare(blobA: Blob, blobB: Blob, mode: DiffMode) {
    if (blobA.size > MAX_DIFF_FILE_BYTES || blobB.size > MAX_DIFF_FILE_BYTES) {
      throw new Error(`Diff supports files up to ${MAX_LABEL} each; this pair is too large.`);
    }
    const [ab, bb] = await Promise.all([blobA.arrayBuffer(), blobB.arrayBuffer()]);
    return diffArrays(new Uint8Array(ab), new Uint8Array(bb), mode === 'aligned' ? 'aligned' : 'same');
  },
};

Comlink.expose(api);
