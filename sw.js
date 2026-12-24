var CACHE_NAME = 'bridge6-native-v26';
var ASSETS = [
  './',
  './index.html',
  './style.css',
  './app.js',
  './manifest.json',
  './icon-192.png',
  './icon-512.png'
];

self.addEventListener('install', function (event) {
  event.waitUntil(
    caches.open(CACHE_NAME).then(function (cache) {
      return cache.addAll(ASSETS);
    })
  );
  self.skipWaiting();
});

self.addEventListener('activate', function (event) {
  event.waitUntil(
    caches.keys().then(function (keys) {
      return Promise.all(
        keys.map(function (key) {
          if (key !== CACHE_NAME) {
            return caches.delete(key);
          }
          return null;
        })
      );
    })
  );
  self.clients.claim();
});

self.addEventListener('fetch', function (event) {
  var req = event.request;
  var url = req.url || '';

  if (
    req.method !== 'GET' ||
    url.indexOf('supabase.co') !== -1 ||
    url.indexOf('script.google.com') !== -1 ||
    url.indexOf('googleusercontent.com') !== -1
  ) {
    return;
  }

  event.respondWith(
    fetch(req)
      .then(function (networkRes) {
        if (networkRes && networkRes.status === 200 && networkRes.type === 'basic') {
          var copy = networkRes.clone();
          caches.open(CACHE_NAME).then(function (cache) {
            cache.put(req, copy);
          });
        }
        return networkRes;
      })
      .catch(function () {
        return caches.match(req, { ignoreSearch: true }).then(function (cached) {
          return cached || caches.match('./index.html');
        });
      })
  );
});
