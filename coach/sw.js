/* Coach v1.1.0 - service worker.
 * Precaches the whole app shell, serves same-origin GETs cache-first, never touches cross-origin requests.
 * A new version waits until the page asks it to take over (the "Update ready" toast posts SKIP_WAITING).
 * All paths are relative to this file, so the app works from any sub-path.
 */
"use strict";
const VERSION = "1.1.0";
const CACHE = "coach-v" + VERSION;
const SHELL = [
  "./",
  "index.html",
  "manifest.webmanifest",
  "css/app.css",
  "js/logic.js",
  "js/store.js",
  "js/app.js",
  "fonts/barlow-400.woff2",
  "fonts/barlow-500.woff2",
  "fonts/barlow-600.woff2",
  "fonts/barlow-condensed-500.woff2",
  "fonts/barlow-condensed-600.woff2",
  "fonts/barlow-condensed-700.woff2",
  "icons/icon-192.png",
  "icons/icon-512.png",
  "icons/icon-maskable-512.png",
  "icons/apple-touch-icon.png",
  "icons/favicon-32.png",
  "icons/favicon-16.png"
];

self.addEventListener("install", event => {
  event.waitUntil(
    caches.open(CACHE).then(cache => cache.addAll(SHELL.map(u => new Request(u, {cache: "reload"}))))
  );
});

// Cache Storage is shared by everything on this origin (on GitHub Pages, by all of a user's project sites), and
// another copy of Coach in a different folder may use an older "coach-v..." cache. So remove only this copy's own
// files from older Coach caches (top-level files and css/ js/ fonts/ icons/ under this scope), and delete a cache
// only once nothing else is left in it.
const OWN = /^(?:[^/]*|(?:css|js|fonts|icons)\/[^/]+)$/;
const isOwn = (url, scope) => url.startsWith(scope) && OWN.test(url.slice(scope.length).split(/[?#]/)[0]);
self.addEventListener("activate", event => {
  event.waitUntil((async () => {
    const scope = self.registration.scope;
    for (const k of await caches.keys()){
      if (!k.startsWith("coach-") || k === CACHE) continue;
      const cache = await caches.open(k);
      const reqs = await cache.keys();
      const mine = reqs.filter(r => isOwn(r.url, scope));
      if (mine.length === reqs.length) await caches.delete(k);
      else await Promise.all(mine.map(r => cache.delete(r)));
    }
    await self.clients.claim();
  })());
});

self.addEventListener("message", event => {
  if (event.data && event.data.type === "SKIP_WAITING") self.skipWaiting();
});

self.addEventListener("fetch", event => {
  const req = event.request;
  if (req.method !== "GET") return;
  const url = new URL(req.url);
  if (url.origin !== self.location.origin) return;                 // never handle or cache cross-origin
  if (req.cache === "only-if-cached" && req.mode !== "same-origin") return;
  event.respondWith((async () => {
    const cache = await caches.open(CACHE);
    const hit = await cache.match(req, {ignoreSearch: true});
    if (hit) return hit;
    try {
      const res = await fetch(req);
      if (res && res.ok && res.type === "basic" && url.href.startsWith(self.registration.scope) && !req.headers.has("range")) {
        cache.put(req, res.clone()).catch(() => {});
      }
      return res;
    } catch (err) {
      if (req.mode === "navigate") {
        const shell = (await cache.match("index.html")) || (await cache.match("./"));
        if (shell) return shell;
      }
      throw err;
    }
  })());
});
