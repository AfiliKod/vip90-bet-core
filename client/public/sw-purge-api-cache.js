// Imported by the service worker (vite.config.js, workbox.importScripts).
// Deletes the `api-cache` that service workers before 1.7.1 filled with API
// responses, so no stale balance or player data stays in Cache Storage.
self.addEventListener('activate', (event) => {
  event.waitUntil(caches.delete('api-cache').catch(() => false));
});
