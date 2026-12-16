'use strict';

const CACHE_PREFIX = 'dmm-player-shell-';
const CACHE = CACHE_PREFIX + '3';
const SHELL = '/offline-player.html';
const launchPaths = new Set(['/', '/index.html', '/software-access.html']);
const javascript = /^(text|application)\/(x-)?javascript\b/i;
const staticFiles = new Map([
  [SHELL, /^text\/html\b/i],
  ['/assets/software-access.css', /^text\/css\b/i],
  ['/assets/david-ministry-logo.png', /^image\/png\b/i],
  ['/assets/app-icon-192.png', /^image\/png\b/i],
  ['/assets/app-icon-512.png', /^image\/png\b/i],
  ['/assets/app-icon-180.png', /^image\/png\b/i],
  ['/assets/app-icon-maskable-512.png', /^image\/png\b/i],
  ['/assets/browser-access-license.js', javascript],
  ['/assets/browser-style-audio.js', javascript],
  ['/assets/browser-aus-worker.js', javascript],
  ['/assets/browser-aus-decoder.js', javascript],
  ['/assets/browser-style-midi.js', javascript],
  ['/assets/browser-style-library.js', javascript],
  ['/assets/web-player.js', javascript]
]);
const absolute = path => new URL(path, self.location.origin).href;

// Cache only the account-neutral offline shell and its static dependencies.
async function prepareShell() {
  const files = await Promise.all([...staticFiles].map(async ([path, mime]) => {
    const url = absolute(path);
    const response = await fetch(url, { cache: 'reload', credentials: 'same-origin', redirect: 'error' });
    if (!response.ok || !mime.test(response.headers.get('Content-Type') || '')) throw Error('Could not cache ' + path);
    if (path === SHELL && !(await response.clone().text()).includes('data-offline-shell')) throw Error('Invalid offline player shell');
    return [url, response];
  }));
  const cache = await caches.open(CACHE);
  try { await Promise.all(files.map(([url, response]) => cache.put(url, response))); }
  catch (error) { await caches.delete(CACHE); throw error; }
}

self.addEventListener('install', event => event.waitUntil(prepareShell().then(() => self.skipWaiting())));
self.addEventListener('activate', event => event.waitUntil((async () => {
  const old = (await caches.keys()).filter(key => key.startsWith(CACHE_PREFIX) && key !== CACHE);
  await Promise.all(old.map(key => caches.delete(key)));
  await self.clients.claim();
})()));

async function offlineFile(path) {
  try { return await caches.match(absolute(path), { cacheName: CACHE }); } catch { return undefined; }
}

function connectionNeeded() {
  return new Response(
    '<!doctype html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Connection needed</title><main style="max-width:35rem;margin:4rem auto;padding:1rem;font:1rem/1.6 system-ui"><h1>Connection needed</h1><p>Reconnect to open David’s Music Ministry and check your access.</p><p><a href="/">Try again</a></p></main></html>',
    { status: 503, headers: { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' } }
  );
}

self.addEventListener('fetch', event => {
  const request = event.request;
  const url = new URL(request.url);
  if (request.method !== 'GET' || url.origin !== self.location.origin) return;
  if (request.mode === 'navigate') {
    event.respondWith(fetch(request, { cache: 'no-store' }).catch(async () => {
      const shell = launchPaths.has(url.pathname) && await offlineFile(SHELL);
      return shell || connectionNeeded();
    }));
  } else if (!url.search && url.pathname !== SHELL && staticFiles.has(url.pathname)) {
    event.respondWith(fetch(request).catch(async error => {
      const asset = await offlineFile(url.pathname);
      if (asset) return asset;
      throw error;
    }));
  }
});
