import type { KeyStream, ScreenKind } from '../shell/protocol';

interface Session {
  kind: ScreenKind;
  queue: string[];
  waiter: ((v: string) => void) | null;
}

/**
 * Routes raw terminal key data to a full-screen command (BIOS, pager, nano,
 * matrix) while one is open. The core worker pulls keys through a KeyStream
 * that is proxied back over Comlink.
 */
export class ScreenBridge {
  private cur: Session | null = null;

  get active(): boolean {
    return this.cur !== null;
  }

  get kind(): ScreenKind | null {
    return this.cur?.kind ?? null;
  }

  /** Returns false when no screen is open, so the caller can hand the key to the line editor. */
  push(data: string): boolean {
    const s = this.cur;
    if (!s) return false;
    if (s.waiter) {
      const w = s.waiter;
      s.waiter = null;
      w(data);
    } else {
      if (s.queue.length < 1024) s.queue.push(data);
    }
    return true;
  }

  /** Force any open screen closed (used when the BIOS worker dies mid-screen). */
  dismiss(): void {
    const s = this.cur;
    if (!s) return;
    this.cur = null;
    const w = s.waiter;
    s.waiter = null;
    w?.('');
  }

  enter(kind: ScreenKind): KeyStream {
    const old = this.cur;
    if (old) {
      // A new screen replaces any previous one; release its waiter.
      const w = old.waiter;
      old.waiter = null;
      w?.('');
    }
    const s: Session = { kind, queue: [], waiter: null };
    this.cur = s;
    return {
      next: () => {
        if (s.queue.length) return Promise.resolve(s.queue.shift()!);
        if (this.cur !== s) return Promise.resolve('');
        return new Promise<string>((resolve) => {
          s.waiter = resolve;
        });
      },
      fits: () => Promise.resolve(this.cur === s),
      close: () => {
        if (this.cur === s) this.cur = null;
        const w = s.waiter;
        s.waiter = null;
        w?.('');
      },
    };
  }
}
