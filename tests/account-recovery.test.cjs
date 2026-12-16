'use strict';
const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const test = require('node:test');
const vm = require('node:vm');
const tick = () => new Promise(resolve => setImmediate(resolve));
const recoverySource = readFileSync(require.resolve('../dist/assets/account-recovery.js'), 'utf8');
const authSource = readFileSync(require.resolve('../dist/assets/auth.js'), 'utf8');

function browser(source, { session = null, stored = new Map(), hash = '', methods = {} } = {}) {
  const nodes = new Map(), documentEvents = {}, calls = [];
  class Element {
    constructor() {
      this.handlers = {}; this.hidden = false; this.disabled = false; this.value = '';
      this.required = false; this.minLength = 0; this.customValidity = ''; this.attributes = {};
      this.classes = new Set();
      this.classList = { add: value => this.classes.add(value), remove: value => this.classes.delete(value),
        contains: value => this.classes.has(value), toggle: (value, on) => on ? this.classes.add(value) : this.classes.delete(value) };
    }
    set id(value) { this.identifier = value; nodes.set(value, this); }
    get id() { return this.identifier; }
    addEventListener(event, handler) { this.handlers[event] = handler; }
    setAttribute(name, value) { this.attributes[name] = value; }
    getAttribute(name) { return this.attributes[name]; }
    setCustomValidity(text) { this.customValidity = text; }
    querySelector(selector) { return element(selector.replace(/^#/, '')); }
    querySelectorAll(selector) {
      if (selector === '.auth-tab') return tabs;
      if (selector === '.password-toggle') return [];
      return [...nodes.values()];
    }
    closest() { return null; }
    getClientRects() { return this.hidden ? [] : [{}]; }
    focus() { document.activeElement = this; }
    reportValidity() { return ![...nodes.values()].some(node => node.customValidity); }
    append() {}
    prepend() {}
    click(event = {}) { return this.handlers.click?.({ target: this, preventDefault() {}, ...event }); }
    submit() { return this.handlers.submit?.({ preventDefault() {} }); }
  }
  function element(id) {
    if (!nodes.has(id)) { const node = new Element(); node.id = id; }
    return nodes.get(id);
  }
  const tabs = ['signin', 'signup'].map(mode => { const node = element('tab-' + mode); node.dataset = { mode }; return node; });
  const document = {
    activeElement: null,
    body: { style: {}, append() {} },
    createElement: () => new Element(),
    getElementById: element,
    querySelector: selector => selector === '.footer-bottom' ? null : element(selector.replace(/^#/, '')),
    addEventListener: (name, fn) => { documentEvents[name] = fn; }
  };
  let authChanged;
  const auth = {
    getSession: async () => ({ data: { session } }),
    onAuthStateChange: fn => { authChanged = fn; },
    resetPasswordForEmail: async (...args) => { calls.push(['reset', ...args]); return { error: null }; },
    getUser: async () => ({ data: { user: session?.user } }),
    updateUser: async args => { calls.push(['password', args]); return { data: { user: session?.user }, error: null }; },
    signOut: async () => { calls.push(['signout']); return { error: null }; },
    signUp: async args => { calls.push(['signup', args]); return { data: { session: null }, error: null }; },
    ...methods
  };
  const location = { origin: 'https://davids-music-ministry-phi.vercel.app', pathname: '/account-recovery.html', hash };
  const sandbox = {
    document, location, history: { replaceState() { location.hash = ''; } }, URLSearchParams, Date,
    sessionStorage: { getItem: key => stored.get(key) || null, setItem: (key, value) => stored.set(key, value), removeItem: key => stored.delete(key) },
    localStorage: { removeItem: key => stored.delete(key) },
    window: { supabase: { createClient: () => ({ auth, rpc: async () => ({ data: 1 }) }) } }
  };
  vm.runInNewContext(source, sandbox);
  return { element, nodes, calls, documentEvents, stored, emit(event, next) { session = next; authChanged(event, next); } };
}

test('recovery requests use the dedicated callback and do not change a password', async () => {
  const page = browser(recoverySource);
  await tick();
  page.element('recovery-email').value = 'member@example.com';
  await page.element('recovery-request').submit();
  assert.equal(page.calls[0][0], 'reset');
  assert.equal(page.calls[0][1], 'member@example.com');
  assert.equal(page.calls[0][2].redirectTo, 'https://davids-music-ministry-phi.vercel.app/account-recovery.html');
  assert.match(page.element('recovery-message').textContent, /eligible account/);
  assert.equal(page.calls.some(call => call[0] === 'password'), false);
});

test('a recovery-looking fragment or ordinary sign-in cannot unlock password reset', async () => {
  const user = { id: 'member', email: 'member@example.com' };
  const page = browser(recoverySource, { session: { user, expires_at: Date.now() / 1000 + 3600 }, hash: '#type=recovery' });
  await tick();
  assert.equal(page.element('recovery-reset').hidden, true);
  page.element('recovery-password').value = page.element('recovery-confirm').value = 'a new password';
  await page.element('recovery-reset').submit();
  assert.equal(page.calls.some(call => call[0] === 'password'), false);
});

test('different-account recovery grants stay locked and provider failures are visible', async () => {
  const stored = new Map([['dmm-password-recovery', JSON.stringify({ userId: 'someone-else', expiresAt: Date.now() + 60000 })]]);
  const page = browser(recoverySource, {
    stored, session: { user: { id: 'member', email: 'member@example.com' } },
    methods: { resetPasswordForEmail: async () => ({ error: { message: 'Email delivery is unavailable.' } }) }
  });
  await tick();
  assert.equal(page.element('recovery-reset').hidden, true);
  assert.equal(stored.has('dmm-password-recovery'), false);
  await page.element('recovery-request').submit();
  assert.match(page.element('recovery-message').textContent, /delivery is unavailable/);
  assert.equal(page.element('recovery-message').className, 'message error');
});

test('a verified reset session requires matching passwords and clears after success', async () => {
  const page = browser(recoverySource);
  await tick();
  const session = { user: { id: 'member', email: 'member@example.com' }, expires_at: Date.now() / 1000 + 3600 };
  page.emit('PASSWORD_RECOVERY', session);
  assert.equal(page.element('recovery-reset').hidden, false);
  page.element('recovery-password').value = 'a new password';
  page.element('recovery-confirm').value = 'a different password';
  await page.element('recovery-reset').submit();
  assert.equal(page.calls.some(call => call[0] === 'password'), false);
  page.element('recovery-confirm').value = 'a new password';
  await page.element('recovery-reset').submit();
  assert.equal(page.calls.filter(call => call[0] === 'password').length, 1);
  assert.equal(page.element('recovery-reset').hidden, true);
  assert.equal(page.element('recovery-password').value, '');
  assert.equal(page.stored.has('dmm-password-recovery'), false);
  assert.match(page.element('recovery-message').textContent, /password was updated/);
});

test('account creation stays open through backdrop and pending mode or close actions', async () => {
  let finishSignup;
  const page = browser(authSource, { methods: { signUp: () => new Promise(resolve => { finishSignup = resolve; }) } });
  await tick();
  page.element('authButton').click();
  page.element('tab-signup').click();
  page.element('authEmail').value = 'member@example.com';
  page.element('authPassword').value = 'a new password';
  page.element('authConfirm').value = 'a different password';
  await page.element('authForm').submit();
  assert.equal(finishSignup, undefined);
  page.element('authConfirm').value = 'a new password';
  page.element('authModal').click();
  assert.equal(page.element('authModal').classList.contains('open'), true);
  const request = page.element('authForm').submit();
  assert.equal(page.element('closeAuth').disabled, true);
  page.element('closeAuth').click();
  page.element('tab-signin').click();
  page.documentEvents.keydown({ key: 'Escape', preventDefault() {} });
  assert.equal(page.element('authModal').classList.contains('open'), true);
  assert.equal(page.element('authSubmit').textContent, 'Create account');
  finishSignup({ data: { session: null }, error: null });
  await request;
  assert.equal(page.element('authModal').classList.contains('open'), true);
  assert.equal(page.element('closeAuth').disabled, false);
});
