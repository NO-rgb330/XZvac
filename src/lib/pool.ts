export interface PoolReply<Res> {
  ok: boolean;
  value?: Res;
  error?: { name: string; message: string };
}

interface Job<Req, Res> {
  req: Req;
  transfer: Transferable[];
  res: (v: Res) => void;
  rej: (e: Error) => void;
}

/**
 * A small worker pool. One job per worker at a time. Callers bound the queue by
 * limiting how many run() calls are outstanding (see mapLimit).
 */
export class Pool<Req, Res> {
  private idle: Worker[] = [];
  private queue: Job<Req, Res>[] = [];
  private disposed = false;

  constructor(
    private readonly make: () => Worker,
    private size: number,
  ) {
    this.size = Math.max(1, size);
  }

  get workerCount(): number {
    return this.size;
  }

  get busy(): number {
    return this.size - this.idle.length;
  }

  private ensureWorkers(): void {
    while (this.idle.length < this.size) this.idle.push(this.make());
  }

  run(req: Req, transfer: Transferable[] = []): Promise<Res> {
    if (this.disposed) return Promise.reject(new Error('The worker pool was released while idle.'));
    this.ensureWorkers();
    return new Promise<Res>((res, rej) => {
      this.queue.push({ req, transfer, res, rej });
      this.pump();
    });
  }

  private pump(): void {
    while (this.queue.length && this.idle.length) {
      const worker = this.idle.pop()!;
      const job = this.queue.shift()!;
      let settled = false;
      worker.onmessage = (e: MessageEvent<PoolReply<Res>>) => {
        if (settled) return;
        settled = true;
        this.idle.push(worker);
        const data = e.data;
        if (data.ok) job.res(data.value as Res);
        else {
          const err = new Error(data.error?.message ?? 'Worker failed');
          if (data.error?.name) err.name = data.error.name;
          job.rej(err);
        }
        this.pump();
      };
      worker.onerror = (e) => {
        if (settled) return;
        settled = true;
        try {
          worker.terminate();
        } catch {
          /* already gone */
        }
        if (!this.disposed) this.idle.push(this.make());
        job.rej(new Error(e.message || 'A worker crashed.'));
        this.pump();
      };
      try {
        worker.postMessage(job.req, job.transfer);
      } catch (e) {
        settled = true;
        this.idle.push(worker);
        job.rej(e instanceof Error ? e : new Error(String(e)));
        this.pump();
      }
    }
  }

  /** Terminate every worker and reject queued work (used by the idle governor). */
  dispose(): void {
    this.disposed = true;
    for (const w of this.idle.splice(0)) {
      try {
        w.terminate();
      } catch {
        /* ignore */
      }
    }
    for (const job of this.queue.splice(0)) job.rej(new Error('The worker pool was released while idle.'));
  }

  /** Terminate idle workers to give memory back (idle governor). The pool stays usable. */
  releaseIdle(): void {
    for (const w of this.idle.splice(0)) {
      try {
        w.terminate();
      } catch {
        /* already gone */
      }
    }
  }

  /** Reduce the pool size for the next lazily-created workers. */
  resize(size: number): void {
    this.size = Math.max(1, size);
    while (this.idle.length > this.size) this.idle.pop()?.terminate();
  }
}
