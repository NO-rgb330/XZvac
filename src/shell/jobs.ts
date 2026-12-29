export interface Job {
  id: number;
  label: string;
  ctl: AbortController;
  done: number;
  total: number;
  startedAt: number;
}

/** Background jobs (section 14.4). Jobs live in the core worker. */
export class Jobs {
  private next = 1;
  private map = new Map<number, Job>();

  start(label: string): Job {
    const job: Job = { id: this.next++, label, ctl: new AbortController(), done: 0, total: 0, startedAt: Date.now() };
    this.map.set(job.id, job);
    return job;
  }

  finish(id: number): void {
    this.map.delete(id);
  }

  kill(id: number): boolean {
    const job = this.map.get(id);
    if (!job) return false;
    job.ctl.abort();
    return true;
  }

  abortAll(reason = 'Cancelled.'): void {
    for (const job of this.map.values()) {
      if (!job.ctl.signal.aborted) job.ctl.abort(reason);
    }
  }

  list(): Job[] {
    return [...this.map.values()];
  }

  get size(): number {
    return this.map.size;
  }
}

export const jobs = new Jobs();
