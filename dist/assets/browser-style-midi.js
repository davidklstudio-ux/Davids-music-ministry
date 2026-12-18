/* Yamaha section commands, external clock follow and timestamped master MIDI clock. */
(() => {
  'use strict';
  const CLOCK = 0xf8, START = 0xfa, CONTINUE = 0xfb, STOP = 0xfc;
  const CLOCK_TIMEOUT = 1500;
  // Yamaha PSR-S670 and PSR-SX920 MIDI Data Format, Style Section Control.
  const SECTIONS = new Map([
    [0x00, 'Intro A'], [0x01, 'Intro B'], [0x02, 'Intro C'], [0x03, 'Intro D'],
    [0x08, 'Main A'], [0x09, 'Main B'], [0x0a, 'Main C'], [0x0b, 'Main D'],
    [0x10, 'Fill In AA'], [0x11, 'Fill In BB'], [0x12, 'Fill In CC'], [0x13, 'Fill In DD'], [0x18, 'Fill In BA'],
    [0x20, 'Ending A'], [0x21, 'Ending B'], [0x22, 'Ending C'], [0x23, 'Ending D']
  ]);

  function readSection(data) {
    if (data.length !== 7 || data[0] !== 0xf0 || data[1] !== 0x43 || data[2] !== 0x7e ||
        data[3] !== 0 || data[5] !== 0x7f || data[6] !== 0xf7) return null;
    return SECTIONS.get(data[4]) ?? null;
  }

  class BrowserStyleMidi {
    constructor({ onInputs = () => {}, onOutputs = () => {}, onTempo = () => {}, onTransport = () => {},
      onSection = () => {}, onClockLost = () => {}, onClock = () => {}, onClockError = () => {} } = {}) {
      Object.assign(this, { onInputs, onOutputs, onTempo, onTransport, onSection, onClockLost, onClock, onClockError });
      this.access = this.input = this.output = null;
      this.outputSelection = 0; this.clockMode = 'external'; this.clockRunning = false; this.pulse = 0; this.externalRunning = false;
      this.clockTempo = 120; this.masterTimer = 0; this.masterAudio = null; this.masterNextPulse = 0; this.masterSent = false;
      this.masterLookahead = 90; this.masterLastPump = 0; this.masterUnsubscribe = null; this.masterQueue = []; this.masterPendingEnd = 0;
      this.generation = 0;
      this.selection = 0;
      this.intervals = [];
      this.lastTick = this.lastTempo = null;
      this.clockTimer = this.lastArrival = 0;
      this.transport = null;
      this.ticksSinceTempo = 0;
      this.handleMessage = event => this.receive(event);
      this.handleState = event => {
        if (event.port.type === 'input') {
          if (this.input?.state === 'disconnected') this.releaseInput();
          this.onInputs(this.inputs());
        } else if (event.port.type === 'output') {
          if (this.output?.state === 'disconnected') this.releaseOutput();
          this.onOutputs(this.outputs());
        }
      };
    }

    inputs() {
      return [...(this.access?.inputs.values() ?? [])]
        .filter(port => port.state === 'connected')
        .map(port => ({ id: port.id, name: port.name || port.manufacturer || 'MIDI input' }));
    }
    outputs() {
      return [...(this.access?.outputs?.values() ?? [])].filter(port => port.state === 'connected')
        .map(port => ({ id: port.id, name: port.name || port.manufacturer || 'MIDI output' }));
    }

    async connect({ sysex = true } = {}) {
      if (typeof globalThis.navigator?.requestMIDIAccess !== 'function') {
        throw new Error('This browser does not support keyboard MIDI. The on-screen player is available.');
      }
      this.disconnect();
      const generation = this.generation;
      const access = await globalThis.navigator.requestMIDIAccess({ sysex });
      if (generation !== this.generation) return { inputs: [], sysexEnabled: false };
      this.access = access;
      access.addEventListener('statechange', this.handleState);
      const inputs = this.inputs();
      this.onInputs(inputs); this.onOutputs(this.outputs());
      return { inputs, sysexEnabled: access.sysexEnabled === true };
    }

    async selectInput(id) {
      const input = this.access?.inputs.get(id);
      if (input?.state !== 'connected') throw new Error('Choose a connected MIDI input.');
      if (this.input === input && input.connection === 'open') return true;
      this.releaseInput();
      this.input = input;
      const selection = this.selection;
      try {
        await input.open();
        if (selection !== this.selection) { if (this.input !== input) input.close().catch(() => {}); return false; }
        if (input.state !== 'connected' || input.connection !== 'open') throw new Error('The MIDI input could not be opened.');
        input.addEventListener('midimessage', this.handleMessage);
        return true;
      } catch (error) {
        if (selection !== this.selection) { if (this.input !== input) input.close().catch(() => {}); return false; }
        this.releaseInput();
        throw error;
      }
    }

    async selectOutput(id) {
      if (!id) { this.releaseOutput(); return true; }
      const output = this.access?.outputs?.get(id);
      if (output?.state !== 'connected') throw new Error('Choose a connected MIDI output.');
      if (this.output === output && output.connection === 'open') return true;
      this.releaseOutput(); this.output = output;
      const selection = this.outputSelection;
      try {
        await output.open();
        if (selection !== this.outputSelection) { if (this.output !== output) output.close().catch(() => {}); return false; }
        if (output.state !== 'connected' || output.connection !== 'open') throw new Error('The MIDI output could not be opened.');
        return true;
      } catch (error) {
        if (selection !== this.outputSelection) { if (this.output !== output) output.close().catch(() => {}); return false; }
        this.releaseOutput(); throw error;
      }
    }
    releaseOutput() {
      ++this.outputSelection;
      this.stopClock({ time: performance.now() });
      const output = this.output; this.output = null;
      if (output) output.close().catch(() => {});
    }
    setClockMode(mode) {
      const next = mode === 'internal' ? 'internal' : 'external';
      if (next === this.clockMode) return;
      this.stopClock({ time: performance.now() }); this.clockMode = next; this.resetClock();
    }
    setTempo(tempo) { if (Number.isFinite(tempo)) this.clockTempo = Math.max(5, Math.min(500, tempo)); }
    startClock({ audio, resume = false } = {}) {
      this.stopClock({ time: performance.now() });
      if (this.clockMode !== 'internal' || !this.output || !audio?.clockSnapshot || !audio?.clockTimeForBeat) return false;
      const snapshot = audio.clockSnapshot();
      if (!snapshot.running || snapshot.deadline <= performance.now()) return false;
      const startBeat = Number.isFinite(snapshot.startBeat) ? snapshot.startBeat : snapshot.beat;
      const startTime = Number.isFinite(snapshot.startTime)
        ? audio.contextTimeToPerformance(snapshot.startTime) : audio.clockTimeForBeat(startBeat);
      if (!Number.isFinite(startTime)) return false;
      this.masterAudio = audio; this.clockRunning = true; this.masterSent = false;
      this.masterNextPulse = Math.ceil(startBeat * 24 - 1e-7); this.masterLastPump = performance.now();
      this.masterStart = { time: Math.max(performance.now(), startTime), message: resume ? CONTINUE : START };
      // Worklet messages keep the queue fed while audio is running, independently
      // of throttled UI timers. The short timer supplements those render reports.
      this.masterUnsubscribe = audio.addClockListener?.(() => this.pumpClock()) || null;
      this.pumpClock(); return this.clockRunning;
    }
    stopClock({ time, error = '' } = {}) {
      clearTimeout(this.masterTimer); this.masterTimer = 0;
      this.masterUnsubscribe?.(); this.masterUnsubscribe = null;
      const hadClock = this.clockRunning, now = performance.now(), audio = this.masterAudio;
      const snapshot = audio?.clockSnapshot();
      // A natural ending is reported by the render thread ahead of audible
      // output. Preserve valid pulses through that ending, then timestamp Stop.
      const natural = time === undefined && hadClock && snapshot?.running && snapshot.deadline > now &&
        snapshot.stopPerformanceTime > now ? Math.min(snapshot.stopPerformanceTime, snapshot.deadline) : null;
      const stopAt = Number.isFinite(time) ? time : natural || now;
      const future = natural ? this.masterQueue.filter(event => event.time >= now && event.time < stopAt) : [];
      if (natural) {
        for (let i = 0; i < 256; i++) {
          const at = audio.clockTimeForBeat(this.masterNextPulse / 24);
          if (!Number.isFinite(at) || at >= stopAt) break;
          ++this.masterNextPulse;
          if (at >= now) future.push({ time: at });
        }
      }
      const pendingEnd = this.masterPendingEnd > now;
      this.clockRunning = false; this.masterAudio = null; this.masterStart = null;
      this.masterQueue.length = 0; this.masterPendingEnd = natural || 0;
      if ((hadClock || pendingEnd) && this.output) {
        try {
          this.output.clear();
          for (const event of future) this.output.send([CLOCK], event.time);
          this.output.send([STOP], stopAt);
        } catch {}
      }
      if (error) this.onClockError(error);
    }
    pumpClock() {
      if (!this.clockRunning || !this.masterAudio || !this.output) return;
      clearTimeout(this.masterTimer); this.masterTimer = 0;
      const audio = this.masterAudio, now = performance.now(), snapshot = audio.clockSnapshot();
      if (!snapshot.running || snapshot.deadline <= now || (!snapshot.playing && !Number.isFinite(snapshot.startTime))) {
        this.stopClock({ error: snapshot.running && snapshot.deadline > now ? '' : 'MIDI clock stopped because audio was suspended or access expired.' }); return;
      }
      this.masterQueue = this.masterQueue.filter(event => event.time >= now);
      const gap = now - this.masterLastPump; this.masterLastPump = now;
      if (gap > this.masterLookahead) {
        this.stopClock({ error: 'MIDI clock was interrupted. Playback stopped; press Play to synchronize again.' }); return;
      }
      try {
        const horizon = Math.min(now + this.masterLookahead, snapshot.deadline ?? Infinity);
        if (this.masterStart && this.masterStart.time <= horizon) {
          this.output.send([this.masterStart.message], this.masterStart.time); this.masterStart = null;
        }
        let sent = 0, scanned = 0;
        while (++scanned <= 256) {
          const time = audio.clockTimeForBeat(this.masterNextPulse / 24);
          if (!Number.isFinite(time) || time >= horizon) break;
          ++this.masterNextPulse;
          // Never burst stale clock packets after delayed JS scheduling.
          if (time < now - 2) continue;
          const at = Math.max(now, time);
          this.output.send([CLOCK], at); this.masterQueue.push({ time: at }); this.masterSent = true; ++sent;
        }
        if (Number.isFinite(snapshot.deadline) && snapshot.deadline <= now + this.masterLookahead) {
          this.output.send([STOP], snapshot.deadline);
        }
      } catch {
        this.stopClock({ error: 'The MIDI clock output disconnected. Reconnect it before playing again.' }); return;
      }
      if (this.clockRunning) this.masterTimer = setTimeout(() => this.pumpClock(), 20);
    }

    disconnect() {
      ++this.generation;
      this.access?.removeEventListener('statechange', this.handleState);
      this.access = null;
      this.releaseInput(); this.releaseOutput();
    }

    releaseInput() {
      ++this.selection;
      const input = this.input;
      this.input = null;
      if (input) {
        input.removeEventListener('midimessage', this.handleMessage);
        input.close().catch(() => {});
      }
      this.resetClock();
    }

    resetClock() {
      clearTimeout(this.clockTimer);
      this.clockTimer = 0;
      const hadClock = this.lastTick !== null;
      this.lastTick = this.lastTempo = this.transport = null; this.externalRunning = false;
      this.intervals.length = this.ticksSinceTempo = 0;
      if (hadClock) this.onClockLost();
    }

    watchClock(delay) {
      this.clockTimer = setTimeout(() => {
        const remaining = CLOCK_TIMEOUT - (performance.now() - this.lastArrival);
        if (remaining > 0) this.watchClock(remaining);
        else this.resetClock();
      }, delay);
    }

    tick(timestamp) {
      if (this.clockMode !== 'external' || !Number.isFinite(timestamp)) return;
      const delta = this.lastTick === null ? 0 : timestamp - this.lastTick;
      this.lastTick = timestamp;
      this.lastArrival = performance.now();
      if (!this.clockTimer) this.watchClock(CLOCK_TIMEOUT);
      if (delta > 0 && delta <= 750) {
        this.intervals.push(delta);
        if (this.intervals.length > 24) this.intervals.shift();
        if (++this.ticksSinceTempo >= 6) {
          this.ticksSinceTempo = 0;
          const sorted = this.intervals.slice().sort((a, b) => a - b);
          const trim = Math.floor(sorted.length / 6);
          const window = sorted.slice(trim, sorted.length - trim);
          const average = window.reduce((sum, time) => sum + time, 0) / window.length;
          const tempo = Math.round(60000 / (24 * average) * 1e6) / 1e6; // retain clock precision; UI displays whole BPM
          if (tempo >= 5 && tempo <= 500 && (this.lastTempo === null || Math.abs(tempo - this.lastTempo) >= .05)) {
            this.lastTempo = tempo;
            this.onTempo(tempo);
          }
        }
      } else if (delta > 750 || delta < 0) {
        this.intervals.length = this.ticksSinceTempo = 0;
      }
      if (this.transport) {
        const transport = this.transport;
        this.transport = null;
        if (transport === 'start') this.pulse = 0;
        this.externalRunning = true;
        this.onClock({ beat: this.pulse / 24, timeStamp: timestamp, tempo: this.lastTempo || this.clockTempo, running: true });
        this.onTransport(transport);
      } else {
        this.onClock({ beat: this.pulse / 24, timeStamp: timestamp, tempo: this.lastTempo || this.clockTempo, running: this.externalRunning });
      }
      if (this.externalRunning) ++this.pulse;
    }

    receive({ data, timeStamp }) {
      if (!data?.length) return;
      if (data.length === 1) {
        if (this.clockMode !== 'external') return;
        switch (data[0]) {
          case CLOCK: this.tick(timeStamp); break;
          case START: this.transport = 'start'; break;
          case CONTINUE: this.transport = 'continue'; break;
          case STOP: this.transport = null; this.externalRunning = false; this.onTransport('stop'); break;
        }
      } else {
        const section = readSection(data);
        if (section) this.onSection(section);
      }
    }
  }

  globalThis.BrowserStyleMidi = BrowserStyleMidi;
  if (typeof module !== 'undefined' && module.exports) module.exports = { BrowserStyleMidi };
})();
