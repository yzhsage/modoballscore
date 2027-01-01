/* 多多與球球記分本 service worker：離線可開殼。
   導覽與程式（index.html / app.js）用 network-first，避免舊版卡住；
   圖示與 manifest 用 cache-first；React CDN 與字型 runtime 快取供離線使用。 */
const CACHE_NAME = 'modoballscore-shell-v1';
const SHELL_ASSETS = [
  './',
  './index.html',
  './app.js',
  './manifest.webmanifest',
  './modoball-score-icon.svg',
  './modoball-score-icon-180.png',
  './modoball-score-icon-192.png',
  './modoball-score-icon-512.png',
];

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches.open(CACHE_NAME)
      .then((cache) => cache.addAll(SHELL_ASSETS))
      .then(() => self.skipWaiting()),
  );
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches.keys()
      .then((keys) => Promise.all(keys.filter((key) => key !== CACHE_NAME).map((key) => caches.delete(key))))
      .then(() => self.clients.claim()),
  );
});

function isShellCode(url) {
  return url.pathname.endsWith('/') || url.pathname.endsWith('/index.html') || url.pathname.endsWith('/app.js');
}
function isIcon(url) {
  return /\.(png|svg|webmanifest)$/.test(url.pathname);
}

self.addEventListener('fetch', (event) => {
  const { request } = event;
  if (request.method !== 'GET') return;
  const url = new URL(request.url);

  // 資料庫與登入請求不經快取。
  if (url.hostname.endsWith('firebasedatabase.app') || url.hostname === 'identitytoolkit.googleapis.com' || url.hostname === 'securetoken.googleapis.com') return;

  if (request.mode === 'navigate' || (url.origin === self.location.origin && isShellCode(url))) {
    // network-first：有網路永遠拿最新版，離線才用快取殼。
    event.respondWith(
      fetch(request)
        .then((res) => {
          const copy = res.clone();
          caches.open(CACHE_NAME).then((cache) => cache.put(request, copy));
          return res;
        })
        .catch(() => caches.match(request).then((cached) => cached || caches.match('./index.html'))),
    );
    return;
  }

  if ((url.origin === self.location.origin && isIcon(url)) || url.hostname === 'cdnjs.cloudflare.com' || url.hostname === 'fonts.gstatic.com' || url.hostname === 'fonts.googleapis.com') {
    // cache-first：圖示與 CDN 函式庫很少變。
    event.respondWith(
      caches.match(request).then((cached) => cached || fetch(request).then((res) => {
        const copy = res.clone();
        caches.open(CACHE_NAME).then((cache) => cache.put(request, copy));
        return res;
      })),
    );
  }
});
