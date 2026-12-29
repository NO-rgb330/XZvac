import type { Terminal } from '@xterm/xterm';

/** Convert lone \n to \r\n in one place. Strings already using \r\n are left alone. */
export function normalizeNewlines(s: string): string {
  return s.replace(/\r?\n/g, '\r\n');
}

/**
 * Batched writer: one term.write per animation frame (section 9.2).
 * - Falls back to a timer in hidden tabs, where requestAnimationFrame pauses.
 * - Applies backpressure above 1 MB instead of letting the queue grow forever.
 */
export class FrameWriter {
  private parts: string[] = [];
  private scheduled = false;
  private timer: ReturnType<typeof setTimeout> | undefined;
  private inFlight = false;
  private queuedBytes = 0;
  private waiting: Array<() => void> = [];
  private lastPaintAt = 0;

  constructor(private readonly term: Terminal) {}

  write(s: string): void {
    if (!s) return;
    const text = normalizeNewlines(s);
    this.parts.push(text);
    this.queuedBytes += text.length;
    this.schedule();
  }

  /** For command output that is complete at once: flush without waiting for a frame. */
  writeNow(s: string): void {
    this.write(s);
    this.flush();
  }

  private schedule(): void {
    if (this.scheduled) return;
    this.scheduled = true;
    if (typeof document !== 'undefined' && document.hidden) {
      this.timer = setTimeout(() => this.flush(), 16);
    } else {
      requestAnimationFrame(() => this.flush());
    }
  }

  private clearScheduled(): void {
    this.scheduled = false;
    if (this.timer !== undefined) {
      clearTimeout(this.timer);
      this.timer = undefined;
    }
  }

  flush(): void {
    this.clearScheduled();
    if (!this.parts.length) return;
    if (this.inFlight || this.queuedBytes > 2 * 1024 * 1024) {
      // Wait for the terminal to digest the previous 1 MB before sending more.
      if (!this.inFlight) {
        this.inFlight = true;
        this.pumpOne();
      }
      this.scheduled = true;
      this.timer = setTimeout(() => this.flush(), 16);
      return;
    }
    this.pumpOne();
  }

  private pumpOne(): void {
    if (!this.parts.length) {
      this.inFlight = false;
      this.resolveWaiters();
      return;
    }
    // Send up to 1 MB per term.write when the queue is large; otherwise everything.
    let batch = this.parts.join('');
    this.parts.length = 0;
    if (batch.length > 1024 * 1024) {
      this.parts.push(batch.slice(1024 * 1024));
      batch = batch.slice(0, 1024 * 1024);
      this.schedule();
    }
    this.queuedBytes = Math.max(0, this.queuedBytes - batch.length);
    this.inFlight = true;
    this.term.write(batch, () => {
      this.lastPaintAt = performance.now();
      this.inFlight = false;
      if (this.parts.length) this.flush();
      else this.resolveWaiters();
    });
  }

  private resolveWaiters(): void {
    if (this.inFlight || this.parts.length) return;
    for (const w of this.waiting.splice(0)) w();
  }

  /** Resolves when everything written so far has been handed to xterm and parsed. */
  whenIdle(): Promise<void> {
    if (!this.parts.length && !this.inFlight) return Promise.resolve();
    return new Promise((resolve) => {
      this.waiting.push(resolve);
      if (!this.scheduled && !this.inFlight) this.flush();
    });
  }

  /** Resolves after the terminal has painted (write callback + one animation frame). */
  whenPainted(): Promise<void> {
    return this.whenIdle().then(
      () =>
        new Promise<void>((resolve) => {
          if (typeof document !== 'undefined' && document.hidden) setTimeout(resolve, 20);
          else requestAnimationFrame(() => requestAnimationFrame(() => resolve()));
        }),
    );
  }

  get lastPaint(): number {
    return this.lastPaintAt;
  }

  get pendingChars(): number {
    return this.queuedBytes;
  }
}
