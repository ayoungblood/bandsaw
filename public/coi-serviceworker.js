// Cross-origin isolation for hosts that can't set response headers (GitHub Pages). bandsaw's multithreaded WASM stem
// separation needs SharedArrayBuffer, which needs COOP `same-origin` + COEP on the page and its workers. As a script tag it
// registers itself; as a service worker it adds the headers to same-origin responses. `credentialless` (rather than
// `require-corp`) keeps cross-origin Google Fonts, jsDelivr and Hugging Face working. Safari doesn't support it and stays
// non-isolated, so separation runs single-threaded there.
if (typeof window === 'undefined') {
  self.addEventListener('install', () => self.skipWaiting());
  self.addEventListener('activate', (event) => event.waitUntil(self.clients.claim()));
  self.addEventListener('fetch', (event) => {
    const request = event.request;
    if (request.cache === 'only-if-cached' && request.mode !== 'same-origin') return;
    if (new URL(request.url).origin !== self.location.origin) return;
    event.respondWith(
      fetch(request).then((response) => {
        if (response.status === 0) return response;
        const headers = new Headers(response.headers);
        headers.set('Cross-Origin-Opener-Policy', 'same-origin');
        headers.set('Cross-Origin-Embedder-Policy', 'credentialless');
        return new Response(response.body, { status: response.status, statusText: response.statusText, headers });
      }),
    );
  });
} else if (!window.crossOriginIsolated && window.isSecureContext && 'serviceWorker' in navigator) {
  const reload = () => {
    // Once per tab session, so a browser that ignores the headers (Safari) can't loop.
    try {
      if (sessionStorage.getItem('coi-reloaded')) return;
      sessionStorage.setItem('coi-reloaded', '1');
    } catch {
      return;
    }
    window.location.reload();
  };
  navigator.serviceWorker.register(document.currentScript.src).then(
    (registration) => {
      // First visit: the worker installs and claims this page, but only a fresh load gets the headers.
      const check = () => { if (registration.active && !navigator.serviceWorker.controller) reload(); };
      registration.addEventListener('updatefound', () => registration.installing?.addEventListener('statechange', check));
      check();
      navigator.serviceWorker.addEventListener('controllerchange', reload);
    },
    (error) => console.error('coi-serviceworker failed to register', error),
  );
}
