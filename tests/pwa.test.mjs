import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';

const read = (file) => fs.readFileSync(new URL('../dist/' + file, import.meta.url));

test('the standalone manifest launches the ministry home and its player shortcut exists', () => {
  const manifest = JSON.parse(read('manifest.webmanifest'));
  assert.equal(manifest.start_url, '/');
  assert.equal(manifest.scope, '/');
  assert.equal(manifest.display, 'standalone');
  assert.equal(manifest.shortcuts[0].url, '/software-access.html#web-player');
  assert.ok(read(new URL(manifest.shortcuts[0].url, 'https://ministry.example').pathname.slice(1)).length > 0);
  for (const icon of manifest.icons) {
    const bytes = read(icon.src.slice(1));
    assert.equal(bytes.toString('hex', 0, 8), '89504e470d0a1a0a');
    assert.equal(bytes.readUInt32BE(16) + 'x' + bytes.readUInt32BE(20), icon.sizes);
  }
  assert.ok(manifest.icons.some(icon => icon.sizes === '192x192'));
  assert.ok(manifest.icons.some(icon => icon.sizes === '512x512' && icon.purpose.includes('maskable')));
});

function worker() {
  const handlers = {};
  const origin = 'https://ministry.example';
  const state = { online: true, status: 200, redirectAt: '', assets: new Map(), calls: [], claimed: false, activated: false };
  const contentType = pathname => pathname.endsWith('.css') ? 'text/css' : pathname.endsWith('.png') ? 'image/png' : pathname.endsWith('.js') ? 'text/javascript' : 'text/html';
  vm.runInNewContext(read('service-worker.js').toString(), {
    URL, Response,
    self: {
      location: { origin }, addEventListener: (name, handler) => { handlers[name] = handler; },
      clients: { claim: async () => { state.claimed = true; } },
      skipWaiting: async () => { state.activated = true; }
    },
    fetch: async (request, options) => {
      const url = typeof request === 'string' ? request : request.url;
      state.calls.push({ url, options });
      if (!state.online) throw Error('offline');
      const { pathname } = new URL(url);
      if (pathname === state.redirectAt) throw Error('redirect blocked');
      const text = pathname === '/offline-player.html' ? '<main data-offline-shell>Player</main>' : pathname === '/software-access.html' ? 'protected live page' : pathname;
      return new Response(text, { status: state.status, headers: { 'Content-Type': contentType(pathname) } });
    },
    caches: {
      open: async key => ({ put: async (url, response) => state.assets.set(key + ':' + url, response) }),
      keys: async () => ['dmm-player-shell-old', 'dmm-player-shell-1', 'dmm-player-shell-2', 'dmm-player-shell-3', 'dmm-player-shell-4', 'unrelated'],
      delete: async key => { (state.deleted ??= []).push(key); },
      match: async (url, { cacheName }) => state.assets.get(cacheName + ':' + url)?.clone()
    }
  });
  const event = (type, data) => {
    let promise;
    handlers[type]({ ...data, waitUntil(value) { promise = value; }, respondWith(value) { promise = value; } });
    return promise;
  };
  const respond = (path, mode = 'navigate', method = 'GET') => event('fetch', { request: { url: new URL(path, origin).href, mode, method } });
  return { state, event, respond };
}

test('worker caches only the offline shell and its static dependencies, then claims clients', async () => {
  const { state, event } = worker();
  await event('install');
  await event('activate');
  assert.equal(state.activated, true);
  assert.equal(state.claimed, true);
  assert.deepEqual(state.deleted.sort(), ['dmm-player-shell-1', 'dmm-player-shell-2', 'dmm-player-shell-3', 'dmm-player-shell-old']);
  assert.equal(state.assets.size, 14);
  for (const { url, options } of state.calls) {
    assert.match(new URL(url).pathname, /^\/(offline-player\.html$|assets\/)/);
    assert.equal(options.redirect, 'error');
    assert.equal(options.credentials, 'same-origin');
  }
});

test('offline shell uses cached static assets without the authentication or review UI', async () => {
  const { state, event } = worker();
  await event('install');
  const shell = read('offline-player.html').toString();
  assert.match(shell, /id="web-player"[^>]*data-offline-shell/);
  assert.match(shell, /id="web-controls" hidden/);
  assert.doesNotMatch(shell, /software-access\.js|approval-panel|<form\b|(?:src|href)="https?:/i);
  const cachedPaths = state.calls.map(({ url }) => new URL(url).pathname);
  for (const [, asset] of shell.matchAll(/(?:src|href)="(\/assets\/[^\"]+)"/g)) {
    assert.ok(cachedPaths.includes(asset), 'Not available offline: ' + asset);
    assert.ok(read(asset.slice(1)).length > 0);
  }
});

test('worker rejects precaching redirected or unauthorized assets', async () => {
  const redirect = worker();
  redirect.state.redirectAt = '/offline-player.html';
  await assert.rejects(redirect.event('install'), /redirect blocked/);
  assert.equal(redirect.state.assets.size, 0);
  const unauthorized = worker();
  unauthorized.state.status = 403;
  await assert.rejects(unauthorized.event('install'), /Could not cache/);
  assert.equal(unauthorized.state.assets.size, 0);
});

test('worker forwards live access errors and uses the offline shell only for player and home launch', async () => {
  const { state, event, respond } = worker();
  await event('install');
  const player = '/software-access.html?request=private';
  assert.equal(await (await respond(player)).text(), 'protected live page');
  assert.equal(state.calls.at(-1).options.cache, 'no-store');
  state.status = 403;
  assert.equal((await respond(player)).status, 403);
  state.online = false;
  for (const path of ['/', '/index.html', player]) assert.match(await (await respond(path)).text(), /data-offline-shell/);
  const offline = await respond('/collections.html');
  assert.equal(offline.status, 503);
  assert.match(await offline.text(), /Connection needed/);
  assert.equal((await respond('/offline-player.html')).status, 503);
  assert.equal(await (await respond('/assets/browser-aus-worker.js', 'same-origin')).text(), '/assets/browser-aus-worker.js');
  assert.equal(respond(player, 'navigate', 'POST'), undefined);
  assert.equal(respond('/assets/browser-aus-worker.js?v=private', 'same-origin'), undefined);
  assert.equal(respond('/assets/software-access.js', 'same-origin'), undefined);
  assert.equal(respond('https://auth.example/', 'cors'), undefined);
});

test('install button provides the iOS route and consumes the Chromium install prompt once', async () => {
  const handlers = {}, alerts = [];
  const button = { addEventListener(name, handler) { handlers[name] = handler; } };
  const note = { hidden: true };
  vm.runInNewContext(read('assets/install-app.js').toString(), {
    document: { querySelectorAll: selector => selector === '[data-install-app]' ? [button] : [note], createElement: () => ({ style: {}, setAttribute() {} }) },
    window: { matchMedia: () => ({ matches: false }), alert: message => alerts.push(message), addEventListener: (name, handler) => { handlers[name] = handler; } },
    navigator: { userAgent: 'iPhone Safari' }
  });
  await handlers.click();
  assert.match(alerts[0], /Safari.*Share.*Add to Home Screen/);
  assert.match(alerts[0], /homepage/);
  assert.match(alerts[0], /24 hours/);
  let prompted = 0, prevented = false;
  handlers.beforeinstallprompt({ preventDefault() { prevented = true; }, async prompt() { prompted++; } });
  await handlers.click();
  await handlers.click();
  assert.equal(prevented, true);
  assert.equal(prompted, 1);
  handlers.appinstalled();
  assert.equal(button.hidden, true);
  assert.equal(note.hidden, false);
  assert.match(note.textContent, /styles can play offline/);
});

test('an open native install prompt prevents repeated install actions', async () => {
  const handlers = {}, alerts = [];
  const button = { addEventListener(name, handler) { handlers[name] = handler; } };
  vm.runInNewContext(read('assets/install-app.js').toString(), {
    document: { querySelectorAll: selector => selector === '[data-install-app]' ? [button] : [], createElement: () => ({ style: {}, setAttribute() {} }) },
    window: { matchMedia: () => ({ matches: false }), alert: message => alerts.push(message), addEventListener: (name, handler) => { handlers[name] = handler; } },
    navigator: { userAgent: 'Chrome' }
  });
  let finish;
  handlers.beforeinstallprompt({ preventDefault() {}, prompt: () => new Promise(resolve => { finish = resolve; }) });
  const waiting = handlers.click();
  assert.equal(button.disabled, true);
  await handlers.click();
  assert.equal(alerts.length, 0);
  finish();
  await waiting;
  assert.equal(button.disabled, false);
});
