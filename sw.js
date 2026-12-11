// Service worker: tiene l'app in cache così si apre anche senza internet.
// Cambia VERSION a ogni rilascio per far scaricare i file nuovi.
const VERSION = 'v10';
const CACHE = 'manga-reader-' + VERSION;
const FILES = [
  './', 'index.html', 'manifest.webmanifest', 'css/app.css',
  'js/presets.js', 'js/sources.js', 'js/library.js', 'js/app.js',
  'vendor/pdf.min.js', 'vendor/pdf.worker.min.js',
  'vendor/libarchive/libarchive.js', 'vendor/libarchive/worker-bundle.js', 'vendor/libarchive/libarchive.wasm',
  'icons/icon.svg', 'icons/icon-192.png', 'icons/icon-512.png', 'icons/maskable-512.png', 'icons/apple-touch-icon.png',
];

self.addEventListener('message', e => { if (e.data === 'version' && e.source) e.source.postMessage({ version: VERSION }); });

self.addEventListener('install', e => {
  // cache: 'reload' = scarica davvero i file nuovi, non quelli vecchi rimasti nella cache del browser
  e.waitUntil(caches.open(CACHE).then(c => c.addAll(FILES.map(f => new Request(f, { cache: 'reload' })))).then(() => self.skipWaiting()));
});
self.addEventListener('activate', e => {
  e.waitUntil(caches.keys()
    .then(keys => Promise.all(keys.filter(k => k.startsWith('manga-reader-') && k !== CACHE).map(k => caches.delete(k))))
    .then(() => self.clients.claim()));
});
// "Condividi → Manga" da un'altra app (es. Telegram su Android): il file arriva qui in POST,
// lo parcheggio in una cache e apro l'app che lo prende da lì.
async function receiveShare(req) {
  try {
    const form = await req.formData();
    const files = form.getAll('file').filter(f => f && typeof f !== 'string');
    const c = await caches.open('manga-share');
    for (const k of await c.keys()) await c.delete(k);
    let i = 0;
    for (const f of files) {
      await c.put(new Request('shared/' + (i++)), new Response(f, { headers: {
        'content-type': f.type || 'application/octet-stream', 'x-name': encodeURIComponent(f.name || 'condiviso') } }));
    }
  } catch (err) { console.warn(err); }
  return Response.redirect(new URL('./?shared=1', self.registration.scope).href, 303);
}

// prima la cache, poi la rete (e aggiorna la cache con quello che arriva)
self.addEventListener('fetch', e => {
  const req = e.request;
  if (req.method === 'POST' && new URL(req.url).pathname.endsWith('/share')) { e.respondWith(receiveShare(req)); return; }
  if (req.method !== 'GET' || new URL(req.url).origin !== location.origin) return;
  e.respondWith(
    caches.match(req, { ignoreSearch: true }).then(hit => hit || fetch(req).then(res => {
      if (res.ok) { const copy = res.clone(); caches.open(CACHE).then(c => c.put(req, copy)); }
      return res;
    }).catch(() => req.mode === 'navigate' ? caches.match('index.html') : Response.error()))
  );
});
