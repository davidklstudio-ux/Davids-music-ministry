const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { PcmTransport } = require('../dist/assets/browser-style-audio.js');
const RATE = 44100;
function section(name, hz = 440) {
  const frames = 2 * RATE;
  const samples = new Int16Array(frames * 2);
  for (let i = 0; i < frames; i++) {
    samples[2 * i] = Math.round(14000 * Math.sin(2 * Math.PI * hz * i / RATE));
    samples[2 * i + 1] = -samples[2 * i];
  }
  return { name, sampleRate: RATE, channels: 2, bars: 1, musicalFrames: frames, sourceTempo: 120, samples };
}
function open(sections, rate = RATE) {
  const audio = new PcmTransport(rate);
  audio.load({ tempo: 120, numerator: 4, denominator: 4, sections });
  return audio;
}
function render(audio, frames) {
  const left = new Float32Array(frames), right = new Float32Array(frames);
  audio.render(left, right);
  return [left, right];
}
function pitch(wave, rate) {
  let first = -1, last = -1, crossings = 0;
  for (let i = Math.round(.2 * rate); i < wave.length; i++) {
    if (wave[i - 1] <= 0 && wave[i] > 0) {
      if (first < 0) first = i;
      last = i; crossings++;
    }
  }
  return (crossings - 1) * rate / (last - first);
}
test('source tempo preserves every stereo PCM sample and loops', () => {
  const main = section('Main A');
  const audio = open([main]); audio.start();
  const [l, r] = render(audio, main.musicalFrames + 2048);
  for (let frame = 0; frame < l.length; frame++) {
    const at = (frame % main.musicalFrames) * 2;
    assert.equal(l[frame], main.samples[at] / 32768);
    assert.equal(r[frame], main.samples[at + 1] / 32768);
  }
});
for (const rate of [44100, 48000]) for (const tempo of [86, 155]) {
  test('stretch at ' + tempo + ' BPM and ' + rate + ' Hz preserves pitch and stereo phase', () => {
    const audio = open([section('Main A')], rate); audio.start(); audio.tempo = tempo;
    const [l, r] = render(audio, rate);
    assert.ok(Math.abs(pitch(l, rate) - 440) < 5, 'measured pitch: ' + pitch(l, rate));
    assert.ok(Math.abs(audio.beat - tempo / 60) < 1e-7);
    let energy = 0;
    for (let i = 0; i < l.length; i++) { assert.ok(Math.abs(l[i] + r[i]) < 1e-7); energy += l[i] ** 2; }
    assert.ok(energy / l.length > .04);
  });
}
test('main variations queue for the bar or beat, then use the expected position', () => {
  const a = section('Main A'), b = section('Main B', 330);
  const audio = open([a, b]); audio.start(); render(audio, RATE / 4);
  assert.ok(audio.select('Main B')); assert.equal(audio.state().pendingSection, 'Main B');
  render(audio, RATE); assert.equal(audio.state().section, 'Main A');
  render(audio, RATE); assert.equal(audio.state().section, 'Main B');
  audio.timing = 1;
  assert.ok(audio.select('Main A'));
  render(audio, RATE / 2); assert.equal(audio.state().section, 'Main A');
  assert.equal(audio.startBeat, 4);
  assert.equal(audio.select('Missing'), false);
});
test('Intro and Break return to Main; Ending stops and clears output', () => {
  const audio = open([section('Main A'), section('Intro A'), section('Fill In BA'), section('Ending A')]);
  audio.select('Intro A'); audio.start();
  render(audio, 2 * RATE + 128); assert.equal(audio.state().section, 'Main A');
  audio.select('Break'); assert.equal(audio.state().section, 'Fill In BA');
  render(audio, 2 * RATE + 128); assert.equal(audio.state().section, 'Main A');
  audio.select('Ending A');
  render(audio, 4 * RATE + 256);
  assert.equal(audio.state().playing, false);
  assert.ok(render(audio, 256)[0].every(value => value === 0));
});
test('refuses invalid decoder output instead of reading past PCM', () => {
  const main = section('Main A');
  assert.throws(() => open([{ ...main, channels: 0 }]), /PCM layout/);
  assert.throws(() => open([{ ...main, beatFrames: [0, 55, 55], beatPositions: [0, 1, 4] }]), /nonmonotonic/);
  assert.throws(() => open([main, main]), /PCM layout/);
});
test('browser decoder and renderer play verified real styles together', {
  skip: !fs.existsSync(path.resolve(__dirname, '../../../test-fixtures/research-CanadianRock.aus')),
}, () => {
  require('../dist/assets/browser-aus-decoder.js');
  const fixtureRoot = path.resolve(__dirname, '../../../test-fixtures');
  for (const [file, count] of [['research-CanadianRock.aus', 15], ['research-knjraus.aus', 1]]) {
    const style = globalThis.BrowserAusDecoder.decode(fs.readFileSync(path.join(fixtureRoot, file)), file);
    assert.equal(style.sections.length, count);
    const audio = new PcmTransport(48000); audio.load(style); audio.start(); audio.tempo *= .85;
    const [l, r] = render(audio, 48000);
    assert.equal(audio.state().section, 'Main A');
    assert.ok(l.every(Number.isFinite) && r.every(Number.isFinite));
    assert.ok(l.some(value => Math.abs(value) > .01) && r.some(value => Math.abs(value) > .01));
  }
});
