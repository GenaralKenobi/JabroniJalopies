// Keeps a copy of the website on the phone so it opens with no signal. Built into /sw.js by
// vite.config.ts, which fills in the two lists below; a new build makes a new copy.
//
// The website always opens from the saved copy (fast on a weak signal too). When there's an
// update, the browser saves it in the background and it's used the next time the site is opened.
// Fleet data and photos aren't handled here: see src/data/firebase.ts and src/data/savedPhotos.ts.

const VERSION = '__VERSION__';
const FILES = __FILES__;
const CACHE = `jalopies-site-${VERSION}`;
const CONFIG = '/__/firebase/init.json';

const isHtml = (response) => (response.headers.get('content-type') ?? '').includes('text/html');
const isJson = (response) => (response.headers.get('content-type') ?? '').includes('json');

self.addEventListener('install', (event) => {
  event.waitUntil((async () => {
    const cache = await caches.open(CACHE);
    await Promise.all(FILES.map(async (path) => {
      // Files with a hash in their name never change, so reuse the previous version's copy.
      const saved = path.startsWith('/assets/') ? await caches.match(path) : undefined;
      const response = saved ?? await fetch(path, { cache: 'reload' });
      // Firebase Hosting answers unknown addresses with the home page: don't save that as code.
      if (!response.ok || (path !== '/' && isHtml(response))) throw new Error(`Couldn't save ${path}`);
      await cache.put(path, response);
    }));
    // The project's settings, which the website needs to start. Missing outside Firebase Hosting.
    const config = await fetch(CONFIG, { cache: 'reload' });
    if (config.ok && isJson(config)) await cache.put(CONFIG, config);
  })());
});

// A new version normally waits until the website is fully closed. The page also asks for it when
// it goes off screen (src/data/offline.ts), never while it's in use: switching versions during a
// page load can leave the page blank.
self.addEventListener('message', (event) => {
  if (event.data === 'use-new-version') self.skipWaiting();
});

self.addEventListener('activate', (event) => {
  event.waitUntil((async () => {
    for (const name of await caches.keys()) {
      if (name.startsWith('jalopies-site-') && name !== CACHE) await caches.delete(name);
    }
  })());
});

self.addEventListener('fetch', (event) => {
  const { request } = event;
  const url = new URL(request.url);
  if (request.method !== 'GET' || url.origin !== self.location.origin) return;

  if (url.pathname === CONFIG) {
    // Use the saved settings, and refresh them for next time.
    const fresh = fetch(request).then(async (response) => {
      if (response.ok && isJson(response)) await (await caches.open(CACHE)).put(CONFIG, response.clone());
      return response;
    });
    event.waitUntil(fresh.catch(() => undefined));
    event.respondWith(caches.match(CONFIG).then((saved) => saved ?? fresh));
    return;
  }
  // Firebase's own pages, such as confirming an email or resetting a password.
  if (url.pathname.startsWith('/__/')) return;

  // Every page of the website is the same file; addresses ending in .txt and so on are real files.
  const isPage = request.mode === 'navigate' && !/\.[a-z0-9]+$/i.test(url.pathname);
  if (isPage || FILES.includes(url.pathname)) {
    event.respondWith(caches.match(isPage ? '/' : url.pathname).then((saved) => saved ?? fetch(request)));
  }
});
