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

// Rebuild a file that split.html cut into pieces. Returns null if it wasn't split.
async function join(url) {
  const base = url.origin + url.pathname;
  const list = await fetch(base + ".parts.json", { cache: "no-cache" });
  if (!list.ok) return null;
  const { parts, size } = await list.json();
  let next = 1, reader = null, got = 0;
  const body = new ReadableStream({
    async pull(controller) {
      while (true) {
        if (!reader) {
          if (next > parts) {
            // A short or stale piece must not end up in the cache.
            if (got !== size) throw new Error(base + ": got " + got + " bytes, expected " + size);
            controller.close();
            return;
          }
          const res = await fetch(base + ".part" + next + ".bin");
          if (!res.ok) throw new Error(base + ": missing part " + next);
          next++;
          reader = res.body.getReader();
        }
        const { done, value } = await reader.read();
        if (done) { reader = null; continue; }
        got += value.byteLength;
        controller.enqueue(value);
        return;
      }
    },
  });
  return new Response(body, { headers: {
    "Content-Type": url.pathname.endsWith(".wasm") ? "application/wasm" : "application/octet-stream",
    "Content-Length": String(size),
  } });
}

// Pass the file through, telling the page how many bytes have gone by.
function track(event, response, url, cached) {
  if (!response.body || response.status !== 200) return response;
  const name = url.pathname.split("/").pop();
  // A compressed download's Content-Length won't match the bytes counted here.
  const total = response.headers.has("content-encoding")
    ? 0 : Number(response.headers.get("content-length")) || 0;
  let loaded = 0, last = 0, client = null;
  const send = async (done) => {
    try {
      client = client || await self.clients.get(event.clientId);
      if (client) client.postMessage({ type: "file", name, loaded, total, cached, done });
    } catch (e) {}
  };
  const counter = new TransformStream({
    transform(chunk, controller) {
      controller.enqueue(chunk);
      loaded += chunk.byteLength;
      if (Date.now() - last > 100) { last = Date.now(); send(false); }
    },
    flush() { return send(true); },
  });
  return new Response(response.body.pipeThrough(counter), {
    status: response.status, statusText: response.statusText, headers: response.headers,
  });
}

self.addEventListener("fetch", (event) => {
  const req = event.request;
  const url = new URL(req.url);
  if (req.method !== "GET" || req.headers.has("range")) return;
  if (url.origin !== self.location.origin) return;
  if (!url.pathname.startsWith(ROOT)) return;
  // Cache game files only, never index.html or this worker.
  const path = url.pathname.slice(ROOT.length);
  const streaming = path.startsWith("StreamingAssets/");
  if (path === "sw.js" || (!streaming && !/\.(data|wasm|js|json|bundle)$/.test(path))) return;

  const result = (async () => {
    let cache = null;
    try {
      cache = await caches.open(CACHE);
      const hit = await cache.match(req, { ignoreVary: true });
      if (hit) return { response: track(event, hit, url, true) };
    } catch (e) {
      console.warn("[cache] read failed", e);
    }
    let response = await fetch(req);
    if (response.status === 404) response = (await join(url)) || response;
    // No StreamingAssets folder on the site: look for the file next to index.html.
    if (response.status === 404 && streaming) {
      const flat = new URL(ROOT + path.split("/").pop(), url.origin);
      response = await fetch(flat.href);
      if (response.status === 404) response = (await join(flat)) || response;
    }
    let saved;
    if (cache && response.status === 200) {
      saved = cache.put(req, response.clone())
        .catch((e) => console.warn("[cache] could not store", req.url, e));
    }
    return { response: track(event, response, url, false), saved };
  })();

  event.respondWith(result.then((r) => r.response));
  // Keep the worker alive until the file is fully written.
  event.waitUntil(result.then((r) => r.saved, () => {}));
});
