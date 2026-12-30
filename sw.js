// Keeps a copy of Greddle on the phone so it works offline.
// Always asks for the newest version first when online.
const VERSION = 'greddle-v1.1.2';
const FILES = ['./', './index.html', './app.css', './db.js', './folders.js', './engine.js', './media.js', './soundtouch.js', './app.js', './advimport.js', './editclip.js', './record.js', './recordings.js', './export.js', './mixer.js', './notes.js', './manifest.webmanifest', './icon-192.png', './icon-512.png'];

self.addEventListener('install', e => {
  e.waitUntil(caches.open(VERSION).then(c => c.addAll(FILES)).then(() => self.skipWaiting()));
});
self.addEventListener('activate', e => {
  e.waitUntil(caches.keys().then(keys => Promise.all(keys.filter(k => k !== VERSION).map(k => caches.delete(k)))).then(() => self.clients.claim()));
});
self.addEventListener('fetch', e => {
  if (e.request.method !== 'GET') return;
  e.respondWith(
    fetch(e.request, { cache: 'no-cache' }).then(r => {
      const copy = r.clone();
      caches.open(VERSION).then(c => c.put(e.request, copy));
      return r;
    }).catch(() => caches.match(e.request).then(r => r || caches.match('./index.html')))
  );
});
