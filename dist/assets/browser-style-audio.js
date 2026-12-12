/* Local-only Audio Style transport; this same script runs in the AudioWorklet. */
(() => {
  'use strict';
  const SOURCE_RATE = 44100, WINDOW = 1024, HOP = 256, NAME = 'david-style-pcm';
  const clamp = (value, lo, hi) => Math.max(lo, Math.min(hi, value));
  const wrap = (value, length) => ((value % length) + length) % length;
  const key = name => name.toLowerCase();
  const isMain = name => /^main /i.test(name);
  const isEnding = name => /^ending /i.test(name);
  const isOneShot = name => /^(intro |fill |break$)/i.test(name);
  const ramp = new Float64Array(WINDOW);
  for (let i = 0; i < WINDOW; i++) ramp[i] = .5 - .5 * Math.cos(2 * Math.PI * (i + .5) / WINDOW);

  function sourcePosition(section, beat) {
    const frames = section.beatFrames, beats = section.beatPositions;
    if (!frames) return beat / section.beats * section.musicalFrames;
    let lo = 0, hi = beats.length - 1;
    while (hi - lo > 1) {
      const mid = (lo + hi) >> 1;
      if (beats[mid] <= beat) lo = mid; else hi = mid;
    }
    return frames[lo] + (frames[hi] - frames[lo]) * (beat - beats[lo]) / (beats[hi] - beats[lo]);
  }

  function prepare(style) {
    const meter = style?.numerator * 4 / style?.denominator;
    const tempo = style?.tempo;
    if (!Number.isFinite(meter) || meter <= 0 || !Number.isFinite(tempo) || tempo < 5 || tempo > 500 || !style.sections?.length) {
      throw new Error('Open a supported Audio Style with a valid tempo and sections.');
    }
    const sections = new Map();
    for (const source of style.sections) {
      const total = source.samples?.length / source.channels;
      const musicalFrames = source.musicalFrames || total;
      const beats = source.bars * meter;
      if (typeof source.name !== 'string' || !source.name || sections.has(key(source.name)) ||
          !(source.samples instanceof Int16Array) || ![1, 2].includes(source.channels) ||
          !Number.isInteger(total) || !Number.isInteger(musicalFrames) || musicalFrames <= 0 || musicalFrames > total ||
          source.sampleRate !== SOURCE_RATE || !Number.isFinite(beats) || beats <= 0) {
        throw new Error('A decoded style section has an unsupported PCM layout.');
      }
      const section = { ...source, musicalFrames, beats, main: isMain(source.name) };
      const frames = source.beatFrames, positions = source.beatPositions;
      let linear = source.sourceTempo > 0 ? source.sourceTempo : beats * SOURCE_RATE * 60 / musicalFrames;
      if (frames != null || positions != null) {
        if (!frames || !positions || frames.length !== positions.length || frames.length < 2 ||
            frames[0] !== 0 || positions[0] !== 0) throw new Error('A style section has an invalid beat map.');
        for (let i = 1; i < frames.length; i++) {
          if (!Number.isFinite(positions[i]) || positions[i] <= positions[i - 1] ||
              !Number.isInteger(frames[i]) || frames[i] <= frames[i - 1] || frames[i] > total) {
            throw new Error('A style section has a nonmonotonic beat map.');
          }
          if (Math.abs(frames[i] - positions[i] * SOURCE_RATE * 60 / linear) > 1.000001) linear = 0;
        }
        if (positions[positions.length - 1] + 1e-8 < beats || Math.abs(sourcePosition(section, beats) - musicalFrames) > 1) {
          throw new Error('A style section has an invalid musical endpoint.');
        }
      }
      section.linear = linear;
      sections.set(key(source.name), section);
    }
    return { meter, tempo, sections };
  }

  function lookup(sections, name) {
    const lower = key(name);
    return sections.get(lower) || (lower === 'break' ? sections.get('fill in ba') : lower === 'fill in ba' ? sections.get('break') : null);
  }

  // Dry renderer shares the Android player's beat-mapped, stereo-correlated WSOLA model.
  // Original-speed linear sections play directly; a different hardware rate uses linear resampling.
  class PcmTransport {
    constructor(rate) {
      this.rate = rate; this.ratio = SOURCE_RATE / rate;
      this.sections = new Map(); this.current = null; this.main = null; this.pending = null;
      this.playing = false; this.tempo = 120; this.beat = 0; this.startBeat = 0; this.timing = 0;
      this.grainPositions = new Float64Array(4); this.grainAges = new Int32Array(4);
      this.referenceL = new Float64Array(48); this.referenceR = new Float64Array(48);
      this.lastL = this.lastR = this.joinL = this.joinR = this.joinFrames = this.stopFrames = 0;
      this.resetGrains();
    }
    load(style) {
      const { meter, tempo, sections } = prepare(style);
      this.sections = sections; this.meter = meter; this.tempo = tempo;
      this.main = [...sections.values()].find(section => section.main) || null;
      this.current = this.main || sections.values().next().value;
      this.pending = null; this.playing = false; this.beat = this.startBeat = 0;
      this.lastL = this.lastR = this.joinFrames = this.stopFrames = 0; this.resetGrains();
    }
    resetGrains() { this.count = 0; this.hop = 0; this.direct = false; this.directFrame = 0; }
    start() {
      if (!this.current) return;
      this.pending = null; this.playing = true; this.beat = this.startBeat = 0;
      this.lastL = this.lastR = this.joinFrames = this.stopFrames = 0; this.resetGrains();
    }
    resume() {
      if (!this.current || this.playing) return;
      this.playing = true; this.stopFrames = 0; this.joinL = this.joinR = 0; this.joinFrames = 128;
      this.resetGrains();
    }
    stop() {
      if (this.playing) this.stopFrames = 128;
      this.playing = false; this.pending = null; this.resetGrains();
    }
    select(name) {
      const section = lookup(this.sections, name);
      if (!section) return false;
      if (section.main) this.main = section;
      if (!this.playing) {
        if (section !== this.current) this.startBeat = Math.floor(this.beat / this.meter) * this.meter;
        this.current = section; this.pending = null; this.resetGrains(); return true;
      }
      if (section.main && section === this.current) { this.pending = null; return true; }
      if (/^(fill |break$)/i.test(section.name)) {
        this.switchTo(section, Math.floor((this.beat + 1e-8) / this.meter) * this.meter);
        this.pending = null; return true;
      }
      this.pending = section;
      this.switchBeat = section.main && this.timing === 1
        ? Math.floor(this.beat + 1e-8) + 1
        : (Math.floor((this.beat + 1e-8) / this.meter) + 1) * this.meter;
      this.pendingStart = Math.floor((this.switchBeat + 1e-8) / this.meter) * this.meter;
      return true;
    }
    switchTo(section, startBeat) {
      this.joinL = this.lastL; this.joinR = this.lastR; this.joinFrames = 128;
      this.current = section; this.startBeat = startBeat; this.resetGrains();
    }
    advance() {
      if (this.pending && this.beat + 1e-8 >= this.switchBeat) {
        this.switchTo(this.pending, this.pendingStart); this.pending = null; return;
      }
      if (this.current.main || this.beat - this.startBeat + 1e-8 < this.current.beats) return;
      if (isEnding(this.current.name)) this.stop();
      else if (isOneShot(this.current.name)) {
        if (this.main) this.switchTo(this.main, this.startBeat + this.current.beats);
        else this.stop();
      }
    }
    raw(frame, channel) {
      const section = this.current, n = section.musicalFrames;
      if (frame < 0 || frame >= n) {
        if (!section.main) return 0;
        frame = wrap(frame, n);
      }
      return section.samples[frame * section.channels + (section.channels === 1 ? 0 : channel)] / 32768;
    }
    sample(frame, channel) {
      const at = Math.floor(frame), base = this.raw(at, channel);
      return frame === at ? base : base + (this.raw(at + 1, channel) - base) * (frame - at);
    }
    match(nominal) {
      const last = this.count - 1, start = this.grainPositions[last] + this.grainAges[last] * this.ratio;
      let a2 = 1e-9, best = -Infinity, chosen = nominal;
      for (let i = 0; i < 48; i++) {
        const at = Math.floor(start + i * 8 * this.ratio);
        const l = this.raw(at, 0), r = this.raw(at, 1);
        this.referenceL[i] = l; this.referenceR[i] = r; a2 += l * l + r * r;
      }
      for (let offset = -128; offset <= 128; offset++) {
        let cross = 0, b2 = 1e-9;
        for (let i = 0; i < 48; i++) {
          const at = nominal + offset + Math.floor(i * 8 * this.ratio);
          const l = this.raw(at, 0), r = this.raw(at, 1);
          cross += this.referenceL[i] * l + this.referenceR[i] * r; b2 += l * l + r * r;
        }
        const score = cross / Math.sqrt(a2 * b2) - Math.abs(offset) * .00001;
        if (score > best) { best = score; chosen = nominal + offset; }
      }
      return chosen;
    }
    newGrain() {
      const local = Math.max(0, this.beat - this.startBeat);
      const nominal = Math.round(sourcePosition(this.current, wrap(local, this.current.beats)));
      if (!this.count) {
        for (let age = WINDOW - HOP; age > 0; age -= HOP) {
          this.grainAges[this.count] = age;
          this.grainPositions[this.count++] = nominal - age * this.ratio;
        }
      }
      this.grainPositions[this.count] = this.match(nominal); this.grainAges[this.count++] = 0; this.hop = HOP;
    }
    render(left, right) {
      const step = this.tempo / 60 / this.rate;
      for (let frame = 0; frame < left.length; frame++) {
        let l = 0, r = 0;
        if (this.playing) this.advance();
        if (this.playing) {
          const source = this.current;
          const direct = source.linear > 0 && Math.abs(this.tempo / source.linear - 1) < 1e-8;
          if (direct) {
            if (!this.direct) {
              this.resetGrains(); this.direct = true;
              this.directFrame = Math.round(sourcePosition(source, wrap(Math.max(0, this.beat - this.startBeat), source.beats)));
            }
            l = this.sample(this.directFrame, 0); r = this.sample(this.directFrame, 1); this.directFrame += this.ratio;
            if (source.main && this.directFrame >= source.musicalFrames) this.directFrame = wrap(this.directFrame, source.musicalFrames);
          } else {
            if (this.direct) this.resetGrains();
            if (this.hop <= 0) this.newGrain();
            let total = 0, remaining = 0;
            for (let i = 0; i < this.count; i++) {
              const age = this.grainAges[i], position = this.grainPositions[i], weight = ramp[age], at = position + age * this.ratio;
              l += weight * this.sample(at, 0); r += weight * this.sample(at, 1); total += weight;
              if (age + 1 < WINDOW) { this.grainPositions[remaining] = position; this.grainAges[remaining++] = age + 1; }
            }
            this.count = remaining; this.hop--;
            if (total > 1e-9) { l /= total; r /= total; }
          }
          if (this.joinFrames > 0) {
            const fade = this.joinFrames-- / 128;
            l += (this.joinL - l) * fade; r += (this.joinR - r) * fade;
          }
          this.lastL = l; this.lastR = r; this.beat += step;
        } else if (this.stopFrames > 0) {
          const fade = --this.stopFrames / 128; l = this.lastL * fade; r = this.lastR * fade;
        }
        left[frame] = l; right[frame] = r;
      }
    }
    state() {
      return { playing: this.playing, section: this.current?.name || null, pendingSection: this.pending?.name || null, tempo: this.tempo, beat: this.beat };
    }
  }

  if (typeof AudioWorkletProcessor !== 'undefined' && typeof registerProcessor === 'function') {
    class StyleProcessor extends AudioWorkletProcessor {
      constructor() {
        super();
        this.pcm = new PcmTransport(sampleRate);
        this.reportFrames = 0; this.lastPlaying = false; this.revision = 0;
        this.port.onmessage = ({ data }) => {
          try {
            const pcm = this.pcm;
            if (data.type === 'load') { this.revision = data.revision; pcm.load(data.style); }
            else if (data.revision !== this.revision) return;
            else if (data.type === 'start') pcm.start();
            else if (data.type === 'resume') pcm.resume();
            else if (data.type === 'stop') pcm.stop();
            else if (data.type === 'select') pcm.select(data.name);
            else if (data.type === 'tempo') pcm.tempo = data.value;
            else if (data.type === 'timing') pcm.timing = data.value;
            this.report();
          } catch (error) {
            this.pcm.stop();
            this.port.postMessage({ revision: this.revision, error: error.message || 'The style audio could not be played.' });
          }
        };
      }
      report() {
        this.lastPlaying = this.pcm.playing; this.reportFrames = 0;
        this.port.postMessage({ revision: this.revision, state: this.pcm.state() });
      }
      process(_inputs, outputs) {
        const output = outputs[0];
        if (!output || output.length < 2) return true;
        if (this.pcm.playing || this.pcm.stopFrames > 0) this.pcm.render(output[0], output[1]);
        this.reportFrames += output[0].length;
        if (this.pcm.playing !== this.lastPlaying || (this.pcm.playing && this.reportFrames >= sampleRate / 12)) this.report();
        return true;
      }
    }
    registerProcessor(NAME, StyleProcessor);
    return;
  }

  const workletUrl = typeof document !== 'undefined' && document.currentScript?.src
    ? document.currentScript.src : '/assets/browser-style-audio.js';
  class BrowserStyleAudio {
    constructor({ onState = () => {}, onError = () => {} } = {}) {
      this.onState = onState; this.onError = onError; this.volume = .8; this.eq = [0, 0, 0];
      this.reverb = 0; this.room = .5; this.roomApplied = -1; this.timing = 0;
      this.revision = 0; this.action = 0; this.closed = false; this.accessDeadline = Infinity;
      this.view = { playing: false, section: null, pendingSection: null, tempo: 120, beat: 0 };
    }
    state() { return { ...this.view }; }
    load(style) {
      if (this.closed) throw new Error('This player has been closed.');
      this.prepared = prepare(style); this.style = style;
      ++this.action; ++this.revision;
      const section = [...this.prepared.sections.values()].find(item => item.main) || this.prepared.sections.values().next().value;
      this.view = { playing: false, section: section.name, pendingSection: null, tempo: style.tempo, beat: 0 };
      this.send('load', { style }); this.send('timing', { value: this.timing }); this.onState(this.state());
    }
    send(type, extra) { this.node?.port.postMessage({ type, revision: this.revision, ...extra }); }
    select(name) {
      if (typeof name !== 'string' || !this.prepared) return false;
      const section = lookup(this.prepared.sections, name);
      if (!section) return false;
      if (!this.view.playing) { this.view.section = section.name; this.view.pendingSection = null; }
      this.send('select', { name: section.name });
      if (!this.node) this.onState(this.state());
      return true;
    }
    setTempo(value) {
      if (!Number.isFinite(value)) return;
      this.view.tempo = clamp(value, 5, 500); this.send('tempo', { value: this.view.tempo });
      if (!this.node) this.onState(this.state());
    }
    setSectionTiming(mode) { this.timing = mode === 1 ? 1 : 0; this.send('timing', { value: this.timing }); }
    setAccessDeadline(deadline) {
      this.accessDeadline = deadline;
      this.applyAccessDeadline();
    }
    applyAccessDeadline() {
      if (!this.accessGate || this.closed) return;
      const at = this.context.currentTime;
      const remaining = (this.accessDeadline - performance.now()) / 1000;
      const gain = this.accessGate.gain;
      gain.cancelScheduledValues(at);
      gain.setValueAtTime(remaining > 0 ? 1 : 0, at);
      if (Number.isFinite(remaining) && remaining > 0) gain.setValueAtTime(0, at + remaining);
    }
    setVolume(value) { if (Number.isFinite(value)) this.volume = clamp(value, 0, 1); this.applyMixer(); }
    setEqualizer(low, mid, high) {
      if (![low, mid, high].every(Number.isFinite)) return;
      this.eq = [low, mid, high].map(db => clamp(db, -12, 12)); this.applyMixer();
    }
    setReverb(level, room = this.room) {
      if (!Number.isFinite(level) || !Number.isFinite(room)) return;
      this.reverb = clamp(level, 0, 1); this.room = clamp(room, 0, 1); this.applyMixer();
    }
    applyMixer() {
      if (!this.master) return;
      const at = this.context.currentTime;
      const target = (param, value) => { param.cancelScheduledValues(at); param.setTargetAtTime(value, at, .015); };
      const room = Math.round(this.room * 10) / 10;
      if (this.reverb > 0 && this.roomApplied !== room) {
        const rate = this.context.sampleRate, length = Math.ceil(rate * (.2 + 2 * room));
        const impulse = this.context.createBuffer(2, length, rate);
        let seed = 297042;
        for (let channel = 0; channel < 2; channel++) {
          const samples = impulse.getChannelData(channel);
          for (let i = 0; i < length; i++) {
            seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
            samples[i] = (seed / 2147483648 - 1) * (1 - i / length) ** 3 * .035;
          }
        }
        this.convolver.buffer = impulse; this.roomApplied = room;
      }
      this.filters.forEach((filter, i) => target(filter.gain, this.eq[i]));
      const headroom = 10 ** (-this.eq.reduce((sum, db) => sum + Math.max(db, 0), 0) / 20);
      target(this.master.gain, this.volume * headroom);
      target(this.wet.gain, .55 * this.reverb);
      target(this.dry.gain, 1 - .55 * this.reverb);
    }
    async connect() {
      if (!this.context || this.context.state === 'closed') {
        const AudioContextType = globalThis.AudioContext || globalThis.webkitAudioContext;
        if (!AudioContextType) throw new Error('This browser does not support local style audio.');
        try { this.context = new AudioContextType({ sampleRate: SOURCE_RATE, latencyHint: 'playback' }); }
        catch { this.context = new AudioContextType({ latencyHint: 'playback' }); }
        this.context.addEventListener('statechange', () => this.applyAccessDeadline());
      }
      const context = this.context;
      if (!context.audioWorklet || !globalThis.AudioWorkletNode) throw new Error('This browser needs HTTPS and AudioWorklet support to play styles.');
      // Request resume before the first await so it still belongs to the Play gesture.
      const resumed = context.state === 'running' ? Promise.resolve() : context.resume();
      if (!this.connection) this.connection = context.audioWorklet.addModule(workletUrl).then(() => {
        if (this.closed) return;
        const player = new AudioWorkletNode(context, NAME, { numberOfInputs: 0, numberOfOutputs: 1, outputChannelCount: [2] });
        this.node = player;
        this.filters = ['lowshelf', 'peaking', 'highshelf'].map((type, i) => {
          const node = context.createBiquadFilter(); node.type = type; node.frequency.value = [250, 1000, 4000][i]; return node;
        });
        this.master = context.createGain(); this.master.gain.value = 0;
        this.accessGate = context.createGain(); this.applyAccessDeadline();
        this.dry = context.createGain(); this.wet = context.createGain(); this.wet.gain.value = 0;
        this.convolver = context.createConvolver(); this.roomApplied = -1;
        player.connect(this.filters[0]); this.filters[0].connect(this.filters[1]); this.filters[1].connect(this.filters[2]);
        this.filters[2].connect(this.dry); this.filters[2].connect(this.convolver); this.convolver.connect(this.wet);
        this.dry.connect(this.master); this.wet.connect(this.master); this.master.connect(this.accessGate); this.accessGate.connect(context.destination);
        player.port.onmessage = ({ data }) => {
          if (this.closed || data.revision !== this.revision) return;
          if (data.error) { this.view.playing = false; this.onState(this.state()); this.onError(data.error); }
          else if (data.state) { this.view = data.state; this.onState(this.state()); }
        };
        player.onprocessorerror = () => {
          if (this.closed) return;
          player.disconnect(); this.node = null; this.connection = null; this.view.playing = false; this.view.pendingSection = null;
          this.onState(this.state()); this.onError('Audio processing stopped. Press Play to try again.');
        };
        this.applyMixer();
        if (this.style) {
          this.send('load', { style: this.style }); this.send('select', { name: this.view.section });
          this.send('tempo', { value: this.view.tempo }); this.send('timing', { value: this.timing });
        }
      }).catch(error => { this.connection = null; throw error; });
      await Promise.all([resumed, this.connection]);
    }
    async start({ resume = false } = {}) {
      if (this.closed || !this.style) throw new Error('Open an Audio Style first.');
      const ticket = ++this.action;
      await this.connect();
      if (this.closed || ticket !== this.action) return false;
      this.applyAccessDeadline();
      this.send(resume ? 'resume' : 'start'); return true;
    }
    stop() {
      ++this.action; this.view.playing = false; this.view.pendingSection = null;
      this.send('stop'); this.onState(this.state());
    }
    close() {
      if (this.closed) return;
      this.stop(); this.closed = true;
      this.node?.disconnect(); this.context?.close().catch(() => {});
      this.node = this.style = this.prepared = null;
    }
  }
  globalThis.BrowserStyleAudio = BrowserStyleAudio;
  // Node regression tests use the identical renderer loaded by the worklet.
  if (typeof module !== 'undefined' && module.exports) module.exports = { PcmTransport, BrowserStyleAudio };
})();
