import { XzError } from '../shell/errors';
import { formatBytes } from '../shell/format';

export const CAP = 20 * 1024 ** 3;
/** Keep 50 MB in reserve so the journal and metadata can always be written. */
export const RESERVE = 50 * 1024 * 1024;

export interface Estimate {
  usage: number;
  quota: number;
}

export class Quota {
  private baseUsage = 0;
  private localDelta = 0;
  private reserved = 0;
  limit = CAP;
  browserQuota = 0;
  cap = CAP;

  constructor(private readonly estimateFn: () => Promise<Estimate>, cap = CAP) {
    this.cap = cap;
    this.limit = cap;
  }

  /** Re-read the browser estimate. Writes made since the last estimate are kept as a delta. */
  async refresh(): Promise<void> {
    try {
      const { usage = 0, quota = 0 } = await this.estimateFn();
      this.baseUsage = usage;
      this.localDelta = 0;
      this.browserQuota = quota;
      this.limit = Math.min(this.cap, quota > 0 ? quota : this.cap);
    } catch {
      /* keep the last known numbers */
    }
  }

  /** Account for bytes removed from OPFS since the last estimate. */
  noteFreed(bytes: number): void {
    this.localDelta = Math.max(-this.baseUsage, this.localDelta - bytes);
  }

  get used(): number {
    return Math.max(0, this.baseUsage + this.localDelta);
  }

  get reservedBytes(): number {
    return this.reserved;
  }

  get free(): number {
    return Math.max(0, this.limit - this.used - this.reserved - RESERVE);
  }

  /** Returns a release function. Call it with the bytes actually written. */
  reserve(bytes: number): (written: number) => void {
    if (bytes > this.free) throw new XzError('noSpace', formatBytes(this.free));
    this.reserved += bytes;
    let released = false;
    return (written: number) => {
      if (released) return;
      released = true;
      this.reserved -= bytes;
      this.localDelta += written;
    };
  }
}
