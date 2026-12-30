// ULTRAKILL file cache. Put this next to index.html.
// Replaced any game files? Bump VERSION, or players keep the old copies.
const PREFIX = "ultrakill-files-";
const VERSION = "1";
const CACHE = PREFIX + VERSION;
const ROOT = new URL("./", self.location.href).pathname;

self.addEventListener("install", () => self.skipWaiting());

self.addEventListener("activate", (event) => {
  event.waitUntil((async () => {
    for (const key of await caches.keys()) {
      if (key.startsWith(PREFIX) && key !== CACHE) await caches.delete(key);
    }
    await self.clients.claim();
  })());
});

// After a hard reload the page asks to be taken over again.
self.addEventListener("message", (event) => {
  if (event.data === "claim") event.waitUntil(self.clients.claim());
});

self.addEventListener("fetch", (event) => {
  const req = event.request;
  const url = new URL(req.url);
  if (req.method !== "GET" || req.headers.has("range")) return;
  if (url.origin !== self.location.origin) return;
  if (!url.pathname.startsWith(ROOT + "Build/") &&
      !url.pathname.startsWith(ROOT + "StreamingAssets/")) return;

  const result = (async () => {
    let cache = null;
    try {
      cache = await caches.open(CACHE);
      const hit = await cache.match(req, { ignoreVary: true });
      if (hit) return { response: hit };
    } catch (e) {
      console.warn("[cache] read failed", e);
    }
    const response = await fetch(req);
    let saved;
    if (cache && response.status === 200) {
      saved = cache.put(req, response.clone())
        .catch((e) => console.warn("[cache] could not store", req.url, e));
    }
    return { response, saved };
  })();

  event.respondWith(result.then((r) => r.response));
  // Keep the worker alive until the file is fully written.
  event.waitUntil(result.then((r) => r.saved, () => {}));
});
