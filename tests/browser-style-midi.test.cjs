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
