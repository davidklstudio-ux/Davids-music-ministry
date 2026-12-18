const test = require('node:test');
const assert = require('node:assert/strict');
const { BrowserStyleMidi } = require('../dist/assets/browser-style-midi.js');

function midiEvent(type, properties) {
  const event = new Event(type);
  for (const [name, value] of Object.entries(properties)) Object.defineProperty(event, name, { value });
  return event;
}

class Input extends EventTarget {
  constructor(id) {
    super();
    this.id = id;
    this.name = 'Yamaha ' + id;
    this.type = 'input';
    this.state = 'connected';
    this.connection = 'closed';
  }

  async open() { this.connection = 'open'; }
  async close() { this.connection = 'closed'; }
  send(data, timeStamp = 0) {
    this.dispatchEvent(midiEvent('midimessage', { data: Uint8Array.from(data), timeStamp }));
  }
}

function mockAccess(t, ...ports) {
  const access = new EventTarget();
  access.inputs = new Map(ports.map(port => [port.id, port]));
  access.sysexEnabled = true;
  const calls = [];
  Object.defineProperty(globalThis.navigator, 'requestMIDIAccess', {
    configurable: true,
    value: options => { calls.push(options); return Promise.resolve(access); }
  });
  t.after(() => delete globalThis.navigator.requestMIDIAccess);
  return { access, calls };
}

test('MIDI permission is opt-in and only the selected connected input sends messages', async t => {
  const first = new Input('first');
  const second = new Input('second');
  const { access, calls } = mockAccess(t, first, second);
  const sections = [], inputLists = [];
  const midi = new BrowserStyleMidi({ onSection: section => sections.push(section), onInputs: inputs => inputLists.push(inputs) });
  t.after(() => midi.disconnect());
  assert.deepEqual(calls, []);
  assert.deepEqual(await midi.connect({ sysex: true }), {
    inputs: [{ id: 'first', name: 'Yamaha first' }, { id: 'second', name: 'Yamaha second' }], sysexEnabled: true
  });
  assert.deepEqual(calls, [{ sysex: true }]);
  assert.equal(first.connection, 'closed');
  assert.equal(await midi.selectInput('second'), true);

  first.send([0xf0, 0x43, 0x7e, 0, 0x08, 0x7f, 0xf7]);
  second.send([0xf0, 0x43, 0x7e, 0, 0x01, 0x7f, 0xf7]); // Intro 2
  second.send([0xf0, 0x43, 0x7e, 0, 0x18, 0x7f, 0xf7]); // Break
  second.send([0xf0, 0x43, 0x7e, 0, 0x22, 0x7f, 0xf7]); // Ending 3
  second.send([0xf0, 0x43, 0x7e, 0, 0x08, 0, 0xf7]); // Switch off
  second.send([0xf0, 0x43, 0x7e, 0, 0x77, 0x7f, 0xf7]); // Unknown switch
  second.send([0xf0, 0x43, 0x7e, 1, 0x08, 0x7f, 0xf7]); // Other Yamaha command
  assert.deepEqual(sections, ['Intro B', 'Fill In BA', 'Ending C']);

  second.state = 'disconnected';
  access.dispatchEvent(midiEvent('statechange', { port: second }));
  assert.deepEqual(inputLists.at(-1), [{ id: 'first', name: 'Yamaha first' }]);
  assert.equal(second.connection, 'closed');
  await assert.rejects(() => midi.selectInput('second'), /connected MIDI input/);
  second.send([0xf0, 0x43, 0x7e, 0, 0x09, 0x7f, 0xf7]);
  assert.equal(sections.length, 3);
});

test('clock derives BPM from 24 pulses per beat and keyboard transport follows the first clock', async t => {
  const port = new Input('keyboard');
  mockAccess(t, port);
  const tempos = [], transport = [];
  let clockLost = 0;
  const midi = new BrowserStyleMidi({
    onTempo: tempo => tempos.push(tempo),
    onTransport: event => transport.push(event),
    onClockLost: () => clockLost++
  });
  t.after(() => midi.disconnect());
  await midi.connect();
  await midi.selectInput(port.id);
  port.send([0xfa]);
  assert.deepEqual(transport, []);
  const clock = (time, bpm, count) => {
    for (let index = 0; index < count; index++) {
      time += 60000 / (24 * bpm);
      port.send([0xf8], time);
    }
    return time;
  };
  let time = clock(0, 120, 26);
  assert.deepEqual(tempos, [120]);
  assert.deepEqual(transport, ['start']);
  time = clock(time, 96, 30);
  assert.equal(tempos.at(-1), 96);
  port.send([0xfc]);
  port.send([0xfb]);
  assert.deepEqual(transport, ['start', 'stop']);
  clock(time, 96, 1);
  assert.deepEqual(transport, ['start', 'stop', 'continue']);
  midi.disconnect();
  assert.equal(clockLost, 1);
  assert.equal(port.connection, 'closed');
});

test('disconnect invalidates a permission request that finishes after access is cleared', async t => {
  const port = new Input('keyboard');
  let resolve;
  Object.defineProperty(globalThis.navigator, 'requestMIDIAccess', {
    configurable: true, value: () => new Promise(yes => { resolve = yes; })
  });
  t.after(() => delete globalThis.navigator.requestMIDIAccess);
  let updates = 0;
  const midi = new BrowserStyleMidi({ onInputs: () => updates++ });
  const permission = midi.connect();
  midi.disconnect();
  resolve({ inputs: new Map([[port.id, port]]), sysexEnabled: true });
  assert.deepEqual(await permission, { inputs: [], sysexEnabled: false });
  assert.equal(updates, 0);
  assert.deepEqual(midi.inputs(), []);
});
const vm = require('node:vm');
const fs = require('node:fs');
function scheduler() {
  let now = 1000, id = 0; const timers = new Map(), sent = [];
  const output = { id: 'out', name: 'Yamaha Out', type: 'output', state: 'connected', connection: 'open',
    send(data, time) { sent.push({ data: [...data], time }); }, clear() { this.clears = (this.clears || 0) + 1; },
    async open() { this.connection = 'open'; }, async close() { this.connection = 'closed'; } };
  const sandbox = { module: { exports: {} }, performance: { now: () => now },
    setTimeout(fn, delay) { timers.set(++id, { fn, at: now + delay }); return id; }, clearTimeout(key) { timers.delete(key); } };
  vm.runInNewContext(fs.readFileSync(require.resolve('../dist/assets/browser-style-midi.js'), 'utf8'), sandbox);
  const listeners = new Set(), errors = [], midi = new sandbox.module.exports.BrowserStyleMidi({ onClockError: message => errors.push(message) });
  midi.output = output; midi.setClockMode('internal');
  const audio = { tempo: 120, playing: true, running: true, startAt: 1100, deadline: Infinity,
    clockSnapshot() { return { beat: Math.max(0, (now - this.startAt) * this.tempo / 60000), startBeat: 0,
      startTime: now <= this.startAt ? this.startAt / 1000 : undefined, playing: this.playing && now >= this.startAt,
      running: this.running, deadline: this.deadline }; },
    contextTimeToPerformance: time => time * 1000,
    clockTimeForBeat(beat) { return this.startAt + beat * 60000 / this.tempo; },
    addClockListener(fn) { listeners.add(fn); return () => listeners.delete(fn); }
  };
  const advance = value => { now = value; const due = [...timers].filter(([,timer]) => timer.at <= now); for (const [key,timer] of due) { if (timers.delete(key)) timer.fn(); } };
  return { midi, audio, output, sent, errors, advance, timers, listeners, now: () => now };
}

test('internal master sends Start and exactly 24 timestamped pulses per beat from the audio timeline', () => {
  const s = scheduler();
  assert.equal(s.midi.startClock({ audio: s.audio }), true);
  for (let at = 1020; at <= 1620; at += 20) s.advance(at);
  const clocks = s.sent.filter(event => event.data[0] === 0xf8 && event.time < 1600 - 1e-6);
  assert.equal(clocks.length, 24);
  assert.deepEqual(s.sent.find(event => event.data[0] === 0xfa).data, [0xfa]);
  assert.equal(s.sent.find(event => event.data[0] === 0xfa).time, 1100);
  for (let i = 0; i < clocks.length; i++) assert.ok(Math.abs(clocks[i].time - (1100 + i * 60000 / 120 / 24)) < 1e-7);
  s.midi.stopClock();
  assert.equal(s.sent.at(-1).data[0], 0xfc); assert.equal(s.output.clears, 1);
  assert.equal(s.timers.size, 0); assert.equal(s.listeners.size, 0);
});

test('a delayed scheduler never sends a burst of stale pulses and reports clock interruption', () => {
  const s = scheduler(); s.midi.startClock({ audio: s.audio }); s.advance(1040);
  const count = s.sent.length; s.advance(1400);
  assert.equal(s.midi.clockRunning, false);
  assert.equal(s.sent.length, count + 1); assert.equal(s.sent.at(-1).data[0], 0xfc);
  assert.match(s.errors[0], /interrupted/); assert.equal(s.timers.size, 0);
});

test('clock stops and clears pending output on suspension, license expiry, ending and External mode', () => {
  for (const reason of ['suspend','expire','ending','mode']) {
    const s = scheduler(); s.midi.startClock({ audio: s.audio }); s.advance(1120);
    if (reason === 'suspend') s.audio.running = false;
    if (reason === 'expire') s.audio.deadline = s.now();
    if (reason === 'ending') s.audio.playing = false;
    if (reason === 'mode') s.midi.setClockMode('external'); else s.advance(1140);
    assert.equal(s.midi.clockRunning, false, reason);
    assert.equal(s.sent.at(-1).data[0], 0xfc, reason); assert.ok(s.output.clears > 0, reason);
  }
});

test('master never queues pulses beyond its signed access deadline', () => {
  const s = scheduler(); s.audio.deadline = 1230; s.midi.startClock({ audio: s.audio });
  for (let at = 1020; at <= 1240; at += 20) s.advance(at);
  assert.ok(s.sent.filter(event => event.data[0] === 0xf8).every(event => event.time < 1230));
  assert.equal(s.midi.clockRunning, false);
});

test('external clock preserves pulse phase and fractional tempo; Internal ignores returned clock', async t => {
  const port = new Input('keyboard'); mockAccess(t, port);
  const pulses = [], tempos = [], sections = [];
  const midi = new BrowserStyleMidi({ onClock: event => pulses.push(event), onTempo: value => tempos.push(value), onSection: section => sections.push(section) });
  t.after(() => midi.disconnect()); await midi.connect(); await midi.selectInput(port.id);
  port.send([0xfa]);
  for (let i = 0; i < 50; i++) port.send([0xf8], 100 + i * 60000 / (123.456 * 24));
  assert.equal(pulses[0].beat, 0); assert.equal(pulses[24].beat, 1);
  assert.ok(Math.abs(tempos.at(-1) - 123.456) < 1e-5);
  assert.ok(pulses.every(pulse => pulse.running));
  midi.setClockMode('internal'); const count = pulses.length;
  port.send([0xf8], 2000); port.send([0xfa], 2001);
  assert.equal(pulses.length, count);
  port.send([0xf0,0x43,0x7e,0,0x08,0x7f,0xf7]); assert.deepEqual(sections, ['Main A']);
});

test('output port selection rejects stale opens and disconnect closes the selected output', async t => {
  const { access } = mockAccess(t);
  const output = { id: 'out', name: 'MIDI out', state: 'connected', connection: 'closed',
    async open() { this.connection = 'open'; }, async close() { this.connection = 'closed'; }, clear() {}, send() {} };
  access.outputs = new Map([[output.id, output]]);
  const midi = new BrowserStyleMidi(); t.after(() => midi.disconnect()); await midi.connect();
  assert.deepEqual(midi.outputs(), [{ id: 'out', name: 'MIDI out' }]);
  assert.equal(await midi.selectOutput('out'), true); assert.equal(output.connection, 'open');
  await midi.selectOutput(''); assert.equal(output.connection, 'closed');
  let resolve; output.open = () => new Promise(yes => { resolve = yes; });
  const opening = midi.selectOutput('out'); midi.disconnect(); resolve();
  assert.equal(await opening, false); assert.equal(midi.output, null);
});

test('a live tempo change stays beyond committed clock packets and has no duplicate or missing pulse', () => {
  const { BrowserStyleAudio } = require('../dist/assets/browser-style-audio.js');
  const s = scheduler(), audio = new BrowserStyleAudio();
  audio.context = { get currentTime() { return (s.now() - 1000) / 1000; }, state: 'running',
    getOutputTimestamp() { return { contextTime: this.currentTime, performanceTime: s.now() }; } };
  audio.node = { port: { postMessage() {} } };
  audio.clockBase = { at: 0, playing: false, beat: 0, tempo: 120 };
  audio.scheduleClock({ type: 'start', at: .1, beat: 0 });
  s.midi.startClock({ audio });
  let boundary;
  for (let at = 1020; at <= 301000; at += 20) {
    s.advance(at);
    if (at === 1320) {
      audio.setTempo(96); s.midi.setTempo(96);
      boundary = audio.clockEvents.find(event => event.type === 'tempo').at * 1000 + 1000;
      assert.ok(boundary > at + s.midi.masterLookahead);
    }
  }
  const clocks = s.sent.filter(event => event.data[0] === 0xf8);
  const changeBeat = (boundary - 1100) * 120 / 60000;
  assert.ok(clocks.length > 11000, 'five-minute virtual run');
  for (let pulse = 0; pulse < clocks.length; pulse++) {
    const beat = pulse / 24;
    const expected = beat < changeBeat ? 1100 + beat * 60000 / 120 : boundary + (beat - changeBeat) * 60000 / 96;
    assert.ok(Math.abs(clocks[pulse].time - expected) < 1e-6, 'pulse ' + pulse + ' time ' + clocks[pulse].time + ' expected ' + expected);
  }
  assert.equal(s.errors.length, 0); s.midi.stopClock();
});

test('natural ending keeps valid pulses and sends Stop at audible end even with output latency', () => {
  const { BrowserStyleAudio } = require('../dist/assets/browser-style-audio.js');
  const s = scheduler(), audio = new BrowserStyleAudio();
  audio.context = { get currentTime() { return (s.now() - 1000) / 1000; }, state: 'running',
    getOutputTimestamp() { return { contextTime: this.currentTime - .17, performanceTime: s.now() }; } };
  audio.clockBase = { at: 0, playing: false, beat: 0, tempo: 120 };
  audio.scheduleClock({ type: 'start', at: .1, beat: 0 });
  s.midi.startClock({ audio });
  for (let at = 1020; at <= 1320; at += 20) s.advance(at);
  audio.scheduleClock({ type: 'stop', at: .32 });
  const before = s.sent.length; s.midi.stopClock();
  const ending = s.sent.slice(before);
  assert.equal(s.midi.clockRunning, false);
  assert.ok(Math.abs(ending.at(-1).time - 1490) < 1e-7); assert.equal(ending.at(-1).data[0], 0xfc);
  const clocks = ending.filter(event => event.data[0] === 0xf8);
  assert.ok(clocks.length > 6); assert.ok(clocks.every(event => event.time >= 1320 && event.time < 1490));
  assert.ok(clocks.at(-1).time > 1470, 'pulses extend beyond the former 90ms queue to the actual ending');
  // A subsequent explicit stop cancels the pending natural-ending queue.
  s.midi.stopClock({ time: s.now() }); assert.equal(s.sent.at(-1).time, s.now());
});
