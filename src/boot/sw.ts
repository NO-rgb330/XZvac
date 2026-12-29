let registration: ServiceWorkerRegistration | undefined;
let updateReady = false;
const updateListeners = new Set<() => void>();

function noteWaiting(reg: ServiceWorkerRegistration): void {
  if (!reg.waiting) return;
  if (navigator.serviceWorker.controller) {
    updateReady = true;
    for (const cb of updateListeners) cb();
  }
}

export function onUpdateReady(cb: () => void): () => void {
  updateListeners.add(cb);
  if (updateReady) cb();
  return () => updateListeners.delete(cb);
}

export function isUpdateReady(): boolean {
  return updateReady;
}

/**
 * Registers the merged service worker. If this document is not yet controlled
 * (first visit), reload once while the splash is showing so the worker can add
 * the COOP/COEP headers. Guarded against reload loops with sessionStorage.
 */
export async function ensureIsolated(): Promise<boolean> {
  if (!('serviceWorker' in navigator)) return false;
  if (location.protocol === 'file:') return false;
  try {
    const reg = await navigator.serviceWorker.register('./sw.js', { scope: './' });
    registration = reg;
    await navigator.serviceWorker.ready;
    noteWaiting(reg);
    if (reg.waiting) {
      if (navigator.serviceWorker.controller) {
        updateReady = true;
        for (const cb of updateListeners) cb();
      }
    }
    reg.addEventListener('updatefound', () => {
      const installing = reg.installing;
      installing?.addEventListener('statechange', () => {
        if (installing.state === 'installed') noteWaiting(reg);
      });
    });
  } catch {
    return false;
  }

  if (self.crossOriginIsolated) {
    sessionStorage.removeItem('xz-reloaded');
    return true;
  }
  if (!sessionStorage.getItem('xz-reloaded')) {
    sessionStorage.setItem('xz-reloaded', '1');
    location.reload();
    return new Promise<never>(() => {}); // the page is going away
  }
  return false; // run without threads; `check` reports WARN
}

/** Ask the browser to look for a new service worker (called at idle). */
export async function checkForUpdate(): Promise<void> {
  try {
    await registration?.update();
  } catch {
    /* offline or throttled */
  }
}

/** Apply a waiting version: skipWaiting, wait for controllerchange, reload. */
export async function applyUpdate(): Promise<boolean> {
  const waiting = registration?.waiting ?? (await navigator.serviceWorker.getRegistration())?.waiting;
  if (!waiting) return false;
  const changed = new Promise<void>((resolve) => {
    const done = () => resolve();
    navigator.serviceWorker.addEventListener('controllerchange', done, { once: true });
    setTimeout(done, 1500);
  });
  waiting.postMessage('skipWaiting');
  await changed;
  location.reload();
  return true;
}
