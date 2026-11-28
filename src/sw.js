// The service worker (vite.config.ts fills in the version and the built files): the app shell
// cached at install; the page and hand.config.json from the network first (fresh when online; the
// cache after 3 s, so a weak signal doesn't hold the app), everything else from the cache first
// (hashed names: a new build means new files). A new one takes over at once (skipWaiting); the
// open page then offers a reload (main.tsx).
const CACHE = "brazo-__VERSION__";
const SHELL = __FILES__;

self.addEventListener("install", (e) => {
  e.waitUntil(caches.open(CACHE).then((c) => c.addAll(SHELL)).then(() => self.skipWaiting()));
});

self.addEventListener("activate", (e) => {
  e.waitUntil(
    caches.keys()
      .then((keys) => Promise.all(keys.filter((k) => k.startsWith("brazo-") && k !== CACHE).map((k) => caches.delete(k))))
      .then(() => self.clients.claim()),
  );
});

self.addEventListener("fetch", (e) => {
  const r = e.request;
  const url = new URL(r.url);
  if (r.method !== "GET" || url.origin !== location.origin) return;
  const fresh = r.mode === "navigate" || url.pathname.endsWith(".json");
  // ignoreVary: the shell was cached without the Origin header its module scripts are fetched with.
  const fromCache = () => caches.match(r, { ignoreSearch: r.mode === "navigate", ignoreVary: true })
    .then((m) => m ?? (r.mode === "navigate" ? caches.match("./") : undefined));
  const fromNetwork = () => fetch(r).then((res) => {
    if (res.ok) {
      const copy = res.clone();
      caches.open(CACHE).then((c) => c.put(r, copy));
    }
    return res;
  });
  if (!fresh) return e.respondWith(fromCache().then((m) => m ?? fromNetwork()));
  const net = fromNetwork();
  const slow = new Promise((_, fail) => setTimeout(fail, 3000));
  e.respondWith(Promise.race([net, slow]).catch(() => fromCache().then((m) => m ?? net)));
});
