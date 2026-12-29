let channel: BroadcastChannel | undefined;

function notifyStolen(): void {
  try {
    channel ??= new BroadcastChannel('xzvac-writer-takeover');
    channel.postMessage({ type: 'stolen' });
  } catch {
    /* BroadcastChannel unavailable; the Web Lock rejection still fires */
  }
}

/**
 * Single-writer lock (section 7.8). The lock is held for the life of the tab by
 * never resolving the request callback. Trying to take it with steal=true makes
 * the old holder's request reject, which we surface as `xz-lock-lost`; a
 * BroadcastChannel message backs that up because stealing does not always notify.
 */
export function acquireWriterLock(steal = false): Promise<boolean> {
  return new Promise((resolve) => {
    const options: LockOptions = steal ? { steal: true } : { ifAvailable: true };
    void navigator.locks
      .request('xzvac-writer', options, (lock) => {
        if (!lock) {
          resolve(false);
          return;
        }
        if (steal) notifyStolen();
        channel ??= new BroadcastChannel('xzvac-writer-takeover');
        channel.onmessage = (ev: MessageEvent) => {
          if ((ev.data as { type?: string })?.type === 'stolen') dispatchEvent(new Event('xz-lock-lost'));
        };
        resolve(true);
        return new Promise<never>(() => {}); // hold for the life of the tab
      })
      .catch(() => dispatchEvent(new Event('xz-lock-lost')));
  });
}
