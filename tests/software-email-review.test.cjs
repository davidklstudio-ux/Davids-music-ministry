'use strict';

const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const test = require('node:test');
const vm = require('node:vm');

const script = readFileSync(require.resolve('../dist/assets/software-email-review.js'), 'utf8');
const token = 'a'.repeat(64);
const request = {
  email: 'member@example.com', device_name: 'Website player', platform: 'web',
  created_at: '2026-12-14T09:00:00Z',
};
const preview = { request, expires_at: '2026-12-15T09:00:00Z' };
const reply = (body, status = 200) => ({ ok: status >= 200 && status < 300, status, json: async () => body });
const tick = () => new Promise(resolve => setImmediate(resolve));

async function until(condition) {
  for (let attempt = 0; attempt < 30 && !condition(); attempt++) await tick();
  assert.ok(condition(), 'expected email-review state was not reached');
}

function mount(hash = '#token=' + token, respond = async () => reply(preview)) {
  const elements = new Map();
  const calls = [];
  const replacements = [];
  const location = { hash, pathname: '/software-email-review.html' };
  function element(name) {
    if (!elements.has(name)) elements.set(name, {
      hidden: name === 'details', disabled: true, checked: false, textContent: '', className: '',
      addEventListener(event, handler) { this[event] = handler; },
      set innerHTML(_value) { throw new Error('Request details must use textContent.'); },
    });
    return elements.get(name);
  }
  vm.runInNewContext(script, {
    document: { getElementById: id => element(id.replace(/^email-review-/, '')) },
    location,
    history: { replaceState(_state, _unused, path) { replacements.push(path); location.hash = ''; } },
    URLSearchParams, AbortController, Date,
    setTimeout() { return 1; }, clearTimeout() {},
    async fetch(url, options) {
      calls.push({ url, options, fragmentAtFetch: location.hash });
      return respond(url, options);
    },
    localStorage: { getItem() { throw new Error('Email tokens must not use storage.'); }, setItem() { throw new Error('Email tokens must not use storage.'); } },
    sessionStorage: { getItem() { throw new Error('Email tokens must not use storage.'); }, setItem() { throw new Error('Email tokens must not use storage.'); } },
  });
  return { el: element, calls, replacements, location };
}

test('a missing or malformed email-review token leaves the page locked without an API request', async () => {
  for (const hash of ['', '#token=bad', '#token=' + 'A'.repeat(64)]) {
    const page = mount(hash);
    await tick();
    assert.equal(page.calls.length, 0);
    assert.deepEqual(page.replacements, ['/software-email-review.html']);
    assert.equal(page.el('approve').disabled, true);
    assert.equal(page.el('deny').disabled, true);
    assert.equal(page.el('details').hidden, true);
    assert.match(page.el('message').textContent, /private review link/);
  }
});

test('opening an email link clears its fragment and previews safely without login or a decision', async () => {
  const page = mount();
  await until(() => !page.el('deny').disabled);
  assert.equal(page.calls.length, 1);
  const call = page.calls[0];
  assert.ok(call.url.endsWith('/email-review'));
  assert.equal(call.options.method, 'POST');
  assert.equal(call.options.credentials, 'omit');
  assert.equal(call.options.referrerPolicy, 'no-referrer');
  assert.equal(call.options.cache, 'no-store');
  assert.equal(call.options.headers.Authorization, undefined);
  assert.deepEqual(JSON.parse(call.options.body), { token });
  assert.equal(call.fragmentAtFetch, '');
  assert.equal(page.el('email').textContent, request.email);
  assert.equal(page.el('approve').disabled, true);
  page.el('approve').click();
  await tick();
  assert.equal(page.calls.length, 1);
});

test('approval requires the identity checkbox and an explicit POST, with duplicate actions suppressed', async () => {
  let complete;
  const page = mount(undefined, async url => url.endsWith('/email-review')
    ? reply(preview)
    : new Promise(resolve => { complete = resolve; }));
  await until(() => !page.el('deny').disabled);
  page.el('identity').checked = true;
  page.el('identity').change();
  assert.equal(page.el('approve').disabled, false);
  page.el('approve').click();
  page.el('approve').click();
  await until(() => Boolean(complete));
  assert.equal(page.calls.length, 2);
  assert.ok(page.calls[1].url.endsWith('/email-decision'));
  assert.equal(page.calls[1].options.method, 'POST');
  assert.deepEqual(JSON.parse(page.calls[1].options.body), { token, status: 'approved' });
  assert.equal(page.el('approve').disabled, true);
  assert.equal(page.el('deny').disabled, true);
  complete(reply({ status: 'approved' }));
  await until(() => /Account approved/.test(page.el('message').textContent));
  assert.equal(page.el('details').hidden, true);
  page.el('deny').click();
  await tick();
  assert.equal(page.calls.length, 2);
});

test('a denial needs an explicit action and an expired link cannot make another decision', async () => {
  const page = mount(undefined, async url => url.endsWith('/email-review')
    ? reply(preview)
    : reply({ message: 'This private email review expired.' }, 410));
  await until(() => !page.el('deny').disabled);
  page.el('deny').click();
  await until(() => /expired/.test(page.el('message').textContent));
  assert.deepEqual(JSON.parse(page.calls[1].options.body), { token, status: 'denied' });
  assert.equal(page.el('deny').disabled, true);
  page.el('deny').click();
  await tick();
  assert.equal(page.calls.length, 2);
});

test('an unexpected decision response never reports a confirmed approval', async () => {
  const page = mount(undefined, async url => url.endsWith('/email-review')
    ? reply(preview)
    : reply({ status: 'denied' }));
  await until(() => !page.el('deny').disabled);
  page.el('identity').checked = true;
  page.el('identity').change();
  page.el('approve').click();
  await until(() => /could not be confirmed/.test(page.el('message').textContent));
  assert.equal(page.el('details').hidden, false);
  assert.doesNotMatch(page.el('message').textContent, /Account approved/);
});
