/* 旅途 Fluid Travel · 轻量离线壳（缓存静态资源，不缓存地图瓦片） */
/* 改 UI/逻辑后务必 bump CACHE，否则会一直吃到旧页面 */
const CACHE_PREFIX = "fluid-travel-";
const CACHE = "fluid-travel-v30-workspace";
const ASSETS = [
  "./",
  "./index.html",
  "./manifest.webmanifest",
  "./assets/vendor/leaflet/leaflet.css",
  "./assets/vendor/leaflet/leaflet.js",
  "./css/styles.css",
  "./css/modules/ui-overlays.css",
  "./assets/journey.svg",
  "./assets/icons/icon-192.png",
  "./assets/icons/icon-512.png",
  "./assets/icons/apple-touch-icon.png",
  "./js/desktop-mode.js",
  "./js/amap-config.js",
  "./js/city-catalog.js",
  "./js/app.js",
  "./js/modules/workspace.js",
  "./js/modules/mobile-native.js",
  "./css/modules/workspace.css",
  "./js/generator.js",
  "./js/geo-utils.js",
  "./js/map.js",
  "./js/lottie-fx.js",
  "./js/export.js",
  "./js/guide-import.js",
  "./js/modules/local-store.js",
  "./js/modules/photo-spot.js",
  "./js/modules/sync-client.js",
  "./js/modules/intel-ui.js",
  "./js/pack-smart.js",
  "./js/astro.js",
  "./js/gear.js",
  "./js/photo-extra.js",
];

self.addEventListener("install", (event) => {
  event.waitUntil(
    caches
      .open(CACHE)
      .then((cache) => cache.addAll(ASSETS))
      .then(() => self.skipWaiting())
  );
});

self.addEventListener("message", (event) => {
  if (event.data && event.data.type === "SKIP_WAITING") {
    self.skipWaiting();
  }
});

self.addEventListener("activate", (event) => {
  event.waitUntil(
    caches
      .keys()
      .then((keys) =>
        Promise.all(
          keys
            .filter((k) => k.startsWith(CACHE_PREFIX) && k !== CACHE)
            .map((k) => caches.delete(k))
        )
      )
      .then(() => self.clients.claim())
  );
});

self.addEventListener("fetch", (event) => {
  const req = event.request;
  if (req.method !== "GET") return;

  const url = new URL(req.url);
  // 不拦截跨域 API / 瓦片与动态后端接口
  if (url.origin !== self.location.origin) return;
  if (url.pathname.startsWith("/api/") || url.pathname.startsWith("/ws/")) return;

  // HTML / JS / CSS：网络优先，5xx 或断网时回退缓存
  const isAppShell =
    req.mode === "navigate" ||
    url.pathname.endsWith(".html") ||
    url.pathname.endsWith(".js") ||
    url.pathname.endsWith(".css") ||
    url.pathname.endsWith("/") ||
    url.pathname.endsWith("/index.html");

  if (isAppShell) {
    event.respondWith(
      fetch(req)
        .then(async (res) => {
          if (res && res.ok) {
            const clone = res.clone();
            caches.open(CACHE).then((c) => c.put(req, clone));
            return res;
          }
          if (res && res.status >= 500) {
            const cached = await caches.match(req);
            if (cached) return cached;
          }
          return res;
        })
        .catch(() => caches.match(req))
    );
    return;
  }

  event.respondWith(
    caches.match(req).then((cached) => {
      const network = fetch(req)
        .then((res) => {
          if (res && res.ok) {
            const clone = res.clone();
            caches.open(CACHE).then((c) => c.put(req, clone));
          }
          return res;
        })
        .catch(() => cached);
      return cached || network;
    })
  );
});
