const CACHE_NAME = "worldcall-v66";
const APP_SHELL = ["/", "/style.css?v=63", "/app.js?v=66", "/manifest.webmanifest", "/icon.svg", "/assets/worldcall-gaming-backdrop.jpg", "/socket.io/socket.io.js"];

self.addEventListener("install", event => {
  event.waitUntil(caches.open(CACHE_NAME).then(cache => cache.addAll(APP_SHELL)));
  self.skipWaiting();
});

self.addEventListener("activate", event => {
  event.waitUntil(
    caches.keys().then(keys => Promise.all(
      keys.filter(key => key !== CACHE_NAME).map(key => caches.delete(key))
    ))
  );
  self.clients.claim();
});

self.addEventListener("fetch", event => {
  const request = event.request;
  const url = new URL(request.url);

  if (request.method !== "GET" || url.origin !== self.location.origin) return;

  // Keep the Socket.IO browser client available to an installed PWA.
  // The app shell can be served from cache while Render is waking; without
  // this file, app.js stops at io() and even the welcome-card buttons fail.
  if (url.pathname === "/socket.io/socket.io.js") {
    event.respondWith(caches.open(CACHE_NAME).then(async cache => {
      const cached = await cache.match(request);
      if (cached) {
        fetch(request).then(response => {
          if (response.ok) cache.put(request, response.clone());
        }).catch(() => {});
        return cached;
      }
      const response = await fetch(request);
      if (response.ok) await cache.put(request, response.clone());
      return response;
    }));
    return;
  }

  // Never intercept API, the remaining Socket.IO traffic, or third-party requests.
  if (url.pathname.startsWith("/api/") || url.pathname.startsWith("/socket.io/") ||
      url.pathname.startsWith("/voice/")) return;

  if (request.mode === "navigate") {
    event.respondWith(
      fetch(request).then(response => {
        const copy = response.clone();
        caches.open(CACHE_NAME).then(cache => cache.put("/", copy));
        return response;
      }).catch(() => caches.match("/"))
    );
    return;
  }

  event.respondWith(
    caches.match(request).then(cached => cached || fetch(request).then(response => {
      if (response.ok) {
        const copy = response.clone();
        caches.open(CACHE_NAME).then(cache => cache.put(request, copy));
      }
      return response;
    }))
  );
});