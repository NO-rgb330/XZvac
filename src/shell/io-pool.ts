import { Pool } from '../lib/pool';
import type { IoDevice, BlobInfo } from '../vfs/vfs';
import type { IoRequest } from '../workers/io.worker';

/**
 * I/O pool: min(hardwareConcurrency, 8) workers that own OPFS blob writes via
 * SyncAccessHandle. Spawned lazily on first use; terminate after 60 s idle.
 */
export class IoPool implements IoDevice {
  readonly size: number;
  private readonly pool: Pool<IoRequest, never>;

  constructor(size = Math.min(navigator.hardwareConcurrency || 4, 8)) {
    this.size = Math.max(1, size);
    this.pool = new Pool<IoRequest, never>(
      () => new Worker(new URL('../workers/io.worker.ts', import.meta.url), { type: 'module', name: 'xzvac-io' }),
      this.size,
    );
  }

  write(blobId: string, source: Blob, chunk?: number): Promise<number> {
    const req: IoRequest = chunk !== undefined ? { op: 'write', blobId, source, chunk } : { op: 'write', blobId, source };
    return this.pool.run(req);
  }

  /** Change how many I/O workers may run at once (used by `bench`). */
  resize(n: number): void {
    this.pool.resize(Math.max(1, Math.min(16, Math.floor(n))));
  }

  async remove(blobId: string): Promise<void> {
    await this.pool.run({ op: 'remove', blobId });
  }

  open(blobId: string): Promise<File> {
    return this.pool.run({ op: 'open', blobId });
  }

  exists(blobId: string): Promise<number | undefined> {
    return this.pool.run({ op: 'exists', blobId });
  }

  list(): Promise<BlobInfo[]> {
    return this.pool.run({ op: 'list' });
  }

  releaseIdle(): void {
    this.pool.releaseIdle();
  }
}
