/* Receive Yamaha style commands and MIDI clock from a user-selected input. */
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
    constructor({ onInputs = () => {}, onTempo = () => {}, onTransport = () => {},
      onSection = () => {}, onClockLost = () => {} } = {}) {
      Object.assign(this, { onInputs, onTempo, onTransport, onSection, onClockLost });
      this.access = this.input = null;
      this.generation = 0;
      this.selection = 0;
      this.intervals = [];
      this.lastTick = this.lastTempo = null;
      this.clockTimer = this.lastArrival = 0;
      this.transport = null;
      this.ticksSinceTempo = 0;
      this.handleMessage = event => this.receive(event);
      this.handleState = event => {
        if (event.port.type !== 'input') return;
        if (this.input?.state === 'disconnected') this.releaseInput();
        this.onInputs(this.inputs());
      };
    }

    inputs() {
      return [...(this.access?.inputs.values() ?? [])]
        .filter(port => port.state === 'connected')
        .map(port => ({ id: port.id, name: port.name || port.manufacturer || 'MIDI input' }));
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
      this.onInputs(inputs);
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
        if (selection !== this.selection) return false;
        if (input.state !== 'connected' || input.connection !== 'open') throw new Error('The MIDI input could not be opened.');
        input.addEventListener('midimessage', this.handleMessage);
        return true;
      } catch (error) {
        if (selection !== this.selection) return false;
        this.releaseInput();
        throw error;
      }
    }

    disconnect() {
      ++this.generation;
      this.access?.removeEventListener('statechange', this.handleState);
      this.access = null;
      this.releaseInput();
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
      this.lastTick = this.lastTempo = this.transport = null;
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
      if (!Number.isFinite(timestamp)) return;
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
          const tempo = Math.round(250000 / average) / 100; // 60,000 ms / 24 pulses per quarter note
          if (tempo >= 5 && tempo <= 500 && (this.lastTempo === null || Math.abs(tempo - this.lastTempo) >= .2)) {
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
        this.onTransport(transport);
      }
    }

    receive({ data, timeStamp }) {
      if (!data?.length) return;
      if (data.length === 1) {
        switch (data[0]) {
          case CLOCK: this.tick(timeStamp); break;
          case START: this.transport = 'start'; break;
          case CONTINUE: this.transport = 'continue'; break;
          case STOP: this.transport = null; this.onTransport('stop'); break;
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
