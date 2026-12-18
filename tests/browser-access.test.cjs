'use strict';
const { readFileSync } = require('node:fs');
const { webcrypto } = require('node:crypto');
const assert = require('node:assert/strict');
const test = require('node:test');
const vm = require('node:vm');
const { createVerifier, publicKey } = require('../dist/assets/browser-access-license.js');
const { BrowserStyleAudio } = require('../dist/assets/browser-style-audio.js');

const backendKey = require('../supabase/license-public-key.json');
const controller = readFileSync(require.resolve('../dist/assets/web-player.js'), 'utf8');
const account = { id: '9b8c31d5-a327-4175-8ba4-429fa1914432', email: 'member@example.com' };
const device = '19cf918caf46f436f0eb43fddc71b92e';
const leaseKey = 'dmm-web-offline-lease';
const clock = Math.floor(Date.now() / 1000);
const tick = () => new Promise(resolve => setImmediate(resolve));
async function until(condition) {
  for (let i = 0; i < 30 && !condition(); i++) await new Promise(resolve => setTimeout(resolve, 10));
  assert.ok(condition(), 'expected player state was not reached');
}
const pair = (async () => {
  const { createLicenseSigner, LEASE_SECONDS } = await import('../supabase/functions/software-access/logic.mjs');
  const algorithm = { name: 'RSASSA-PKCS1-v1_5', hash: 'SHA-256', modulusLength: 2048, publicExponent: new Uint8Array([1,0,1]) };
  const keys = await webcrypto.subtle.generateKey(algorithm, true, ['sign', 'verify']);
  const privateJwk = await webcrypto.subtle.exportKey('jwk', keys.privateKey);
  const testJwk = await webcrypto.subtle.exportKey('jwk', keys.publicKey);
  const issue = createLicenseSigner(JSON.stringify(privateJwk), webcrypto);
  return { issue, verify: createVerifier({ ...testJwk, kid: publicKey.kid }, webcrypto), seconds: LEASE_SECONDS };
})();

test('browser verifies backend-issued licenses only for the intended account, browser and time', async () => {
  assert.deepEqual(publicKey, backendKey);
  const { issue, verify, seconds } = await pair;
  const token = await issue(account, device, clock);
  assert.deepEqual(await verify(token, device, account, clock), { expiresAt: (clock + seconds) * 1000 });
  assert.equal(await verify(token, device, account, clock + seconds), null);
  assert.equal(await verify(token, device, account, clock - 31), null);
  assert.equal(await verify(token, 'f'.repeat(32), account, clock), null);
  assert.equal(await verify(token, device, { ...account, email: 'changed@example.com' }, clock), null);
  const [header, body, signature] = token.split('.');
  const changed = { ...JSON.parse(Buffer.from(body, 'base64url')), exp: clock + seconds * 2 };
  assert.equal(await verify([header, Buffer.from(JSON.stringify(changed)).toString('base64url'), signature].join('.'), device, account, clock), null);
  const badSignature = (signature[0] === 'A' ? 'B' : 'A') + signature.slice(1);
  assert.equal(await verify([header, body, badSignature].join('.'), device, account, clock), null);
});

function mount({ offline = false, pathname = '/software-access.html', store = new Map(), verify, online = !offline,
  audio = function () {}, worker = function () {}, midi } = {}) {
  const elements = new Map(), events = {}, local = store;
  const element = key => {
    if (!elements.has(key)) elements.set(key, {
      textContent: '', hidden: true, addEventListener(event, handler) { this[event] = handler; },
      replaceChildren() {}, append() {}, removeAttribute() {}, setAttribute() {}, querySelectorAll: () => [],
      dataset: {}, hasAttribute: () => offline,
    });
    return elements.get(key);
  };
  const location = { pathname, reload() { this.reopened = true; }, replace(url) { this.reopened = url; } };
  const navigator = { onLine: online };
  if (midi) navigator.requestMIDIAccess = () => {};
  const window = {
    BrowserStyleAudio: audio, BrowserStyleMidi: midi, AudioContext() {}, AudioWorkletNode() {}, Worker: worker, crypto: webcrypto,
    verifyBrowserAccessLicense: verify, addEventListener(name, fn) { events[name] = fn; },
  };
  const sandbox = {
    document: { getElementById: element, querySelector: () => null, createElement: () => ({ append() {}, setAttribute() {}, dataset: {} }) },
    window, location, navigator, crypto: webcrypto, performance, URL, Worker: worker,
    setInterval() {},
    localStorage: { getItem: key => local.get(key) ?? null, setItem: (key, value) => local.set(key, value), removeItem: key => local.delete(key) },
  };
  vm.runInNewContext(controller, sandbox);
  return { app: window.MinistryWebPlayer, el: name => element('web-' + name), events, location, navigator, store };
}

test('approval gates online controls, prepares offline playback and clears on sign-out', async () => {
  const { issue, verify } = await pair;
  const browser = mount({ verify });
  const firstCheck = await new Promise(resolve => browser.app.setAccount({ user: account }, path => {
    resolve(path);
    return { status: 'not_requested' };
  }));
  await tick();
  assert.equal(browser.el('controls').hidden, true);
  assert.equal(browser.el('request').hidden, false);
  const issuedDevice = new URL(firstCheck, 'https://example.com').searchParams.get('device_id');
  const token = await issue(account, issuedDevice, clock);
  browser.app.setAccount({ user: account }, path => {
    assert.equal(path, firstCheck);
    return { status: 'approved', license: token };
  });
  const ready = new Promise(resolve => browser.app.setAccount({ user: account }, async path => {
    assert.equal(path, firstCheck);
    resolve();
    return { status: 'approved', license: token };
  }));
  browser.el('check').click();
  await ready;
  await until(() => !browser.el('controls').hidden);
  assert.equal(browser.store.get(leaseKey), token);
  assert.equal(browser.el('badge').textContent, 'Lifetime access');
  assert.match(browser.el('access-validity').textContent, /no scheduled expiry.*Offline access must be renewed/);

  const offline = mount({ offline: true, store: browser.store, verify });
  await until(() => !offline.el('controls').hidden);
  assert.match(offline.el('badge').textContent, /offline/);
  const direct = mount({ offline: true, pathname: '/offline-player.html', store: browser.store, verify });
  await tick();
  assert.equal(direct.el('controls').hidden, true);
  offline.events.online();
  assert.equal(offline.location.reopened, true);

  browser.app.signOut();
  assert.equal(browser.el('controls').hidden, true);
  assert.equal(browser.store.has(leaseKey), false);
  offline.events.storage({ key: leaseKey });
  assert.equal(offline.el('controls').hidden, true);
});

test('request details go into the account Gmail draft and clear when the account changes', async () => {
  const browser = mount({ verify: async () => null });
  const draft = new URL('https://mail.google.com/mail/');
  draft.searchParams.set('view', 'cm');
  draft.searchParams.set('to', 'davidklstudio@gmail.com');
  draft.searchParams.set('authuser', account.email);
  draft.searchParams.set('body', 'Account email: ' + account.email);
  let requests = 0;
  const api = async (path, options) => {
    if (path !== '/request') return { status: 'not_requested' };
    requests++;
    assert.equal(options.body.platform, 'web');
    assert.equal(options.body.email, undefined);
    return { status: 'pending', notification_status: 'not_configured', gmail_compose_url: draft.href };
  };
  browser.app.setAccount({ user: account }, api);
  await tick();
  browser.el('request-name').value = 'A musician';
  browser.el('request-model').value = 'Yamaha PSR-SX920';
  browser.el('request-note').value = 'Sunday worship\nChurch keyboard team';
  browser.el('request').click();
  await until(() => !browser.el('gmail').hidden);
  const email = new URL(browser.el('gmail').href);
  assert.equal(email.searchParams.get('to'), 'davidklstudio@gmail.com');
  assert.equal(email.searchParams.get('authuser'), account.email);
  assert.match(email.searchParams.get('body'), /Name: A musician/);
  assert.match(email.searchParams.get('body'), /Keyboard model: Yamaha PSR-SX920/);
  assert.match(email.searchParams.get('body'), /Message: Sunday worship\nChurch keyboard team/);
  assert.match(browser.el('message').textContent, /Request saved.*press Send/);
  assert.equal(browser.el('controls').hidden, true);
  browser.el('request-name').value = 'x'.repeat(101);
  browser.el('request').click();
  await tick();
  assert.equal(requests, 1);
  assert.match(browser.el('message').textContent, /up to 100 characters/);
  browser.app.setAccount({ user: { ...account, email: 'someone@example.com' } }, api);
  await tick();
  assert.equal(browser.el('request-name').value, '');
  assert.equal(browser.el('request-model').value, '');
  assert.equal(browser.el('request-note').value, '');
  assert.equal(browser.el('gmail').hidden, true);
});

test('approved loaded styles route keyboard tempo, section and transport, then disconnect on revoke', async () => {
  const { issue, verify } = await pair;
  let driver, currentAudio, revoked = false;
  class Audio {
    constructor() { currentAudio = this; this.calls = []; }
    load() {}
    close() { this.calls.push('close'); }
    connect() { this.calls.push('connect'); }
    state() { return {}; }
    start({ resume }) { this.calls.push(resume ? 'continue' : 'start'); }
    stop() { this.calls.push('stop'); }
    select(name) { this.calls.push(name); }
    setTempo(value) { this.calls.push(value); }
    setVolume() {}
    setEqualizer() {}
    setReverb() {}
    setSectionTiming() {}
    setAccessDeadline() {}
  }
  class Worker {
    terminate() {}
    postMessage() {
      this.onmessage({ data: { style: { name: 'Example', tempo: 120, numerator: 4, denominator: 4, sections: [{ name: 'Main A' }] } } });
    }
  }
  class Midi {
    constructor(callbacks) { driver = this; this.callbacks = callbacks; }
    connect() { return { inputs: [{ id: 'keyboard', name: 'Keyboard' }], sysexEnabled: true }; }
    selectInput(id) { this.selected = id; return true; }
    disconnect() { this.disconnected = true; }
  }
  const browser = mount({ verify, audio: Audio, worker: Worker, midi: Midi });
  const file = { name: 'example.aus', size: 1, arrayBuffer: async () => new ArrayBuffer(1) };
  assert.equal(browser.app.loadFile(file), false);
  browser.app.setAccount({ user: account }, async path => {
    if (revoked) return { status: 'revoked' };
    const id = new URL(path, 'https://example.com').searchParams.get('device_id');
    return { status: 'approved', license: await issue(account, id, clock) };
  });
  await until(() => !browser.el('controls').hidden);
  browser.el('clock-mode').value = 'external';
  browser.el('clock-mode').change();
  assert.equal(browser.app.loadFile(file), true);
  await until(() => !browser.el('midi-connect').disabled);
  assert.equal(browser.el('now-name').textContent, 'example.aus');
  assert.equal(browser.el('now-meter').textContent, '4/4 time');
  await browser.el('midi-connect').click();
  await until(() => driver.selected === 'keyboard' && /Keyboard ready/.test(browser.el('midi-status').textContent));
  driver.callbacks.onTempo(125);
  driver.callbacks.onSection('Main B');
  driver.callbacks.onTransport('start');
  driver.callbacks.onTransport('stop');
  driver.callbacks.onTransport('continue');
  assert.deepEqual(currentAudio.calls, [120, 'connect', 125, 'Main B', 'start', 'stop', 'continue']);
  assert.equal(browser.el('tempo').disabled, true);
  driver.callbacks.onClockLost();
  assert.equal(currentAudio.calls.at(-1), 'stop');
  assert.equal(browser.el('tempo').disabled, true, 'external mode keeps keyboard as tempo authority even when clock is missing');
  const firstAudio = currentAudio;
  browser.el('volume').value = 64; browser.el('volume').input();
  assert.equal(browser.app.loadFile({ ...file, name: 'Favorite beat.aus' }), true);
  await until(() => browser.el('now-name').textContent === 'Favorite beat.aus');
  assert.equal(currentAudio, firstAudio, 'style loading retains the armed audio context');
  assert.equal(driver.disconnected, undefined, 'style loading retains the MIDI connection');
  assert.equal(driver.selected, 'keyboard');
  assert.equal(browser.el('clock-mode').value, 'external');
  assert.equal(browser.el('volume').value, 64);
  driver.callbacks.onTempo(138.456);
  assert.equal(browser.el('tempo-value').value, '138');
  assert.match(browser.el('now-tempo').textContent, /138 BPM.*External clock/);
  assert.equal(currentAudio.calls.at(-1), 138.456, 'clock precision is retained in audio while UI shows whole BPM');
  revoked = true;
  browser.el('check').click();
  await until(() => browser.el('controls').hidden);
  assert.equal(driver.disconnected, true);
  assert.equal(currentAudio.calls.at(-1), 'close');
  driver.callbacks.onTransport('start');
  assert.equal(currentAudio.calls.at(-1), 'close');
  assert.equal(browser.store.has(leaseKey), false);
});

test('internal clock sends player transport to the selected output and restores user settings', async () => {
  const { issue, verify } = await pair;
  let driver, currentAudio;
  class Audio {
    constructor() { currentAudio = this; this.calls = []; this.playing = false; }
    load() { this.playing = false; }
    close() {}
    connect() {}
    state() { return { playing: this.playing }; }
    start() { this.playing = true; this.calls.push('start'); return true; }
    stop() { this.playing = false; this.calls.push('stop'); }
    select(name) { this.calls.push(name); }
    setTempo(value) { this.calls.push(value); }
    setVolume() {}
    setEqualizer() {}
    setReverb() {}
    setSectionTiming() {}
    setAccessDeadline() {}
  }
  class Worker {
    terminate() {}
    postMessage() { this.onmessage({ data: { style: { name: 'Imported style', tempo: 96, numerator: 6, denominator: 8, sections: [{ name: 'Main A' }] } } }); }
  }
  class Midi {
    constructor(callbacks) { driver = this; this.callbacks = callbacks; this.starts = []; }
    connect() { return { inputs: [{ id: 'in', name: 'Keyboard input' }], outputs: [{ id: 'out', name: 'Keyboard output' }] }; }
    selectInput(id) { this.input = id; return true; }
    selectOutput(id) { this.output = id; return true; }
    setClockMode(mode) { this.mode = mode; }
    setTempo(value) { this.tempo = value; }
    startClock(options) { this.starts.push(options); }
    stopClock(options) { (this.stopOptions ??= []).push(options); this.stops = (this.stops || 0) + 1; }
    disconnect() {}
  }
  const browser = mount({ verify, audio: Audio, worker: Worker, midi: Midi });
  browser.app.setAccount({ user: account }, async path => {
    const id = new URL(path, 'https://example.com').searchParams.get('device_id');
    return { status: 'approved', license: await issue(account, id, clock) };
  });
  await until(() => !browser.el('controls').hidden);
  browser.app.loadFile({ name: 'Worship 6-8.aus', size: 1, arrayBuffer: async () => new ArrayBuffer(1) });
  await until(() => !browser.el('midi-connect').disabled);
  assert.equal(browser.el('now-name').textContent, 'Worship 6-8.aus');
  assert.equal(browser.el('now-meter').textContent, '6/8 time');
  await browser.el('midi-connect').click();
  assert.equal(driver.mode, 'internal');
  assert.equal(driver.input, 'in'); assert.equal(driver.output, 'out');
  browser.el('plus').click();
  assert.equal(driver.tempo, 97);
  driver.callbacks.onTempo(141.12); driver.callbacks.onTransport('start');
  assert.equal(currentAudio.calls.at(-1), 97, 'incoming keyboard clock cannot overwrite Internal mode');
  browser.el('play').click(); await tick();
  assert.equal(driver.starts.length, 1);
  assert.equal(driver.starts[0].audio, currentAudio);
  const stopCalls = driver.stopOptions?.length || 0;
  browser.el('stop').click();
  assert.ok(Number.isFinite(driver.stopOptions[stopCalls].time), 'explicit Stop overrides any queued natural-ending timestamp');
  assert.equal(currentAudio.calls.at(-1), 'stop');
  browser.el('timing').value = '1'; browser.el('timing').change();
  browser.el('reverb').value = 28; browser.el('reverb').input();
  const firstDriver = driver, firstAudio = currentAudio;
  const beforeReload = driver.starts.length;
  browser.app.loadFile({ name: 'Favorite worship.aus', size: 1, arrayBuffer: async () => new ArrayBuffer(1) });
  await until(() => browser.el('now-name').textContent === 'Favorite worship.aus');
  assert.equal(currentAudio, firstAudio);
  assert.equal(driver, firstDriver);
  assert.equal(driver.output, 'out'); assert.equal(driver.input, 'in');
  assert.equal(driver.mode, 'internal'); assert.equal(driver.tempo, 97);
  assert.equal(driver.starts.length, beforeReload, 'a style load stops playback without silently sending a new Start');
  assert.equal(currentAudio.playing, false);
  assert.equal(browser.el('reverb').value, 28);
  driver.callbacks.onSection('Main B');
  assert.equal(currentAudio.calls.at(-1), 'Main B', 'section controls retain the same active engine');
  const restored = mount({ verify, store: browser.store, audio: Audio, worker: Worker, midi: Midi });
  assert.equal(restored.el('clock-mode').value, 'internal');
  assert.equal(restored.el('timing').value, 1);
  assert.equal(restored.el('reverb').value, 28);
  const saved = JSON.parse(browser.store.get('dmm-web-player-settings'));
  assert.equal(saved.tempo, 97); assert.equal(saved.input, 'in'); assert.equal(saved.output, 'out');
});

test('offline playback stays locked for absent, invalid and expired approvals', async () => {
  const { issue, verify, seconds } = await pair;
  const expired = await issue(account, device, clock - seconds - 1);
  for (const token of [null, 'unsigned', expired]) {
    const store = new Map([['dmm-web-device', device], [leaseKey, token]]);
    const browser = mount({ offline: true, verify, store });
    await tick();
    assert.equal(browser.el('controls').hidden, true);
  }
});

test('audio output is scheduled to mute independently of a UI timer', () => {
  const audio = new BrowserStyleAudio();
  const calls = [];
  audio.context = { currentTime: 3 };
  audio.accessGate = { gain: {
    cancelScheduledValues: at => calls.push(['cancel', at]),
    setValueAtTime: (value, at) => calls.push(['gain', value, at]),
  } };
  audio.setAccessDeadline(performance.now() + 5000);
  assert.deepEqual(calls.slice(0, 2), [['cancel', 3], ['gain', 1, 3]]);
  assert.equal(calls[2][1], 0);
  assert.ok(calls[2][2] > 7.8 && calls[2][2] <= 8);
  audio.setAccessDeadline(performance.now() - 1);
  assert.deepEqual(calls.slice(-2), [['cancel', 3], ['gain', 0, 3]]);
});


async function clockController({ inputs = [], outputs = [{ id: 'out', name: 'Keyboard output' }], connect } = {}) {
  const { issue, verify } = await pair;
  const rig = { driver: null, audio: null, sounds: 0 };
  class Audio {
    constructor() { rig.audio = this; rig.sounds++; this.playing = false; this.stops = 0; }
    load() { this.playing = false; }
    close() { this.closed = true; }
    connect() {}
    state() { return { playing: this.playing }; }
    start() { this.playing = true; return true; }
    stop() { this.playing = false; this.stops++; }
    select() {}
    setTempo() {}
    setVolume() {}
    setEqualizer() {}
    setReverb() {}
    setSectionTiming() {}
    setAccessDeadline() {}
  }
  class Worker {
    terminate() {}
    postMessage() { this.onmessage({ data: { style: { tempo: 120, numerator: 4, denominator: 4, sections: [{ name: 'Main A' }] } } }); }
  }
  class Midi {
    constructor(callbacks) { rig.driver = this; this.callbacks = callbacks; this.starts = 0; this.stops = 0; }
    connect() { return connect ? connect(this) : { inputs, outputs, sysexEnabled: true }; }
    selectInput(id) { this.input = id; return true; }
    selectOutput(id) { this.output = id; return true; }
    setClockMode(mode) { this.mode = mode; }
    setTempo() {}
    startClock() { this.starts++; }
    stopClock() { this.stops++; }
    disconnect() { this.disconnected = true; }
  }
  rig.browser = mount({ verify, audio: Audio, worker: Worker, midi: Midi });
  rig.browser.app.setAccount({ user: account }, async path => {
    const id = new URL(path, 'https://example.com').searchParams.get('device_id');
    return { status: 'approved', license: await issue(account, id, clock) };
  });
  await until(() => !rig.browser.el('controls').hidden);
  rig.load = async name => {
    rig.browser.app.loadFile({ name, size: 1, arrayBuffer: async () => new ArrayBuffer(1) });
    await until(() => rig.browser.el('now-name').textContent === name);
  };
  await rig.load('Clock fixture.aus');
  return rig;
}

test('Internal master works with output only and input/output loss does not reset standalone audio or settings', async () => {
  const rig = await clockController();
  const { browser } = rig;
  await browser.el('midi-connect').click();
  assert.equal(rig.driver.input, undefined);
  assert.equal(rig.driver.output, 'out');
  browser.el('play').click(); await tick();
  assert.equal(rig.driver.starts, 1, 'a MIDI input is not required to send master clock');
  assert.equal(rig.audio.playing, true);
  rig.driver.callbacks.onInputs([]);
  assert.equal(rig.audio.playing, true);
  const stops = rig.driver.stops;
  rig.driver.callbacks.onOutputs([]);
  assert.ok(rig.driver.stops > stops);
  assert.equal(rig.audio.playing, true, 'losing a MIDI output does not stop standalone audio');
  assert.equal(JSON.parse(browser.store.get('dmm-web-player-settings')).output, 'out', 'the saved port survives a temporary disconnect');
  assert.equal(browser.el('clock-mode').value, 'internal');
  rig.driver.callbacks.onClockError(new Error('MIDI timing interrupted. Press Play to restart.'));
  assert.equal(rig.audio.playing, false);
  assert.match(browser.el('midi-status').textContent, /MIDI timing interrupted/);
  assert.equal(browser.el('clock-mode').value, 'internal');
});

test('a pending MIDI permission result cannot reconnect or open ports after sign-out', async () => {
  let finish;
  const rig = await clockController({ connect: () => new Promise(resolve => { finish = resolve; }) });
  const pending = rig.browser.el('midi-connect').click();
  await until(() => Boolean(finish));
  const oldDriver = rig.driver;
  rig.browser.app.signOut();
  finish({ inputs: [{ id: 'private-input', name: 'Keyboard' }], outputs: [{ id: 'private-output', name: 'Keyboard' }], sysexEnabled: true });
  await pending;
  assert.equal(oldDriver.disconnected, true);
  assert.equal(oldDriver.input, undefined); assert.equal(oldDriver.output, undefined);
  assert.equal(rig.audio.closed, true);
  assert.equal(rig.browser.el('controls').hidden, true);
  oldDriver.callbacks.onTempo(144);
  oldDriver.callbacks.onTransport('start');
  assert.equal(rig.audio.playing, false);
  assert.equal(rig.browser.store.has(leaseKey), false);
});
