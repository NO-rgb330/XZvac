/* XZvac merged service worker: cross-origin isolation + precache + offline. */
const VERSION = '__BUILD_HASH__';
const PRECACHE = ['./'];
const CACHE = `xzvac-${VERSION}`;

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches.open(CACHE).then(async (cache) => {
      // Add one by one so a single missing optional file does not fail the whole install.
      await Promise.all(
        PRECACHE.map(async (url) => {
          try {
            const res = await fetch(new Request(url, { cache: 'reload' }));
            if (res.ok) await cache.put(url, res);
          } catch {
            /* offline or missing; the fetch handler will retry at runtime */
          }
        }),
      );
    }),
  );
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    (async () => {
      const keys = await caches.keys();
      await Promise.all(keys.filter((k) => k.startsWith('xzvac-') && k !== CACHE).map((k) => caches.delete(k)));
      await self.clients.claim();
    })(),
  );
});

function isolate(res) {
  if (res.status === 0) return res; // opaque responses cannot be edited
  const headers = new Headers(res.headers);
  headers.set('Cross-Origin-Opener-Policy', 'same-origin');
  headers.set('Cross-Origin-Embedder-Policy', 'require-corp');
  headers.set('Cross-Origin-Resource-Policy', 'same-origin');
  return new Response(res.body, { status: res.status, statusText: res.statusText, headers });
}

function withEvalPolicy(res) {
  if (res.status === 0) return res;
  const headers = new Headers(res.headers);
  headers.set('Content-Security-Policy', "default-src 'none'; script-src 'self' 'unsafe-eval'; connect-src 'none'");
  headers.set('Cross-Origin-Resource-Policy', 'same-origin');
  return new Response(res.body, { status: res.status, statusText: res.statusText, headers });
}

self.addEventListener('fetch', (event) => {
  const req = event.request;
  if (req.method !== 'GET') return;
  const url = new URL(req.url);

  // Network timing probe for `ping`: must never be answered from cache.
  if (url.origin === location.origin && url.searchParams.has('xz-ping')) return;

  // `eval` runs in a worker that needs its own, more permissive script policy.
  if (url.origin === location.origin && url.pathname.endsWith('/eval-worker.js')) {
    event.respondWith((async () => {
      try {
        const res = await fetch(req, { cache: 'no-store' });
        return withEvalPolicy(res);
      } catch {
        const cache = await caches.open(CACHE);
        const hit = await cache.match(req, { ignoreSearch: true, ignoreVary: true });
        return hit ? withEvalPolicy(hit) : Response.error();
      }
    })());
    return;
  }

  if (url.origin !== location.origin) return;

  // Cross-origin model weights and other non-same-origin fetches are never intercepted.

  event.respondWith(
    (async () => {
      const cache = await caches.open(CACHE);
      // ignoreVary: install fetches have no Origin header, while module-script
      // requests send one; preview responses carry Vary: Origin.
      const hit = await cache.match(req, { ignoreSearch: req.mode === 'navigate', ignoreVary: true });
      if (hit) return isolate(hit);
      try {
        const res = await fetch(req);
        if (res.ok && (url.pathname.includes('/assets/') || url.pathname.includes('/shiki/')) && !url.pathname.includes('/llm-')) {
          event.waitUntil(cache.put(req, res.clone()));
        }
        return isolate(res);
      } catch {
        if (req.mode === 'navigate') {
          const shell = await cache.match('./');
          if (shell) return isolate(shell);
        }
        throw new Error('offline');
      }
    })(),
  );
});

self.addEventListener('message', (event) => {
  if (event.data === 'skipWaiting' || event.data?.type === 'skipWaiting') self.skipWaiting();
});
