/* Bounded browser decoder for the verified Yamaha Audio Phraser PCM profile.
 * Decodes on the device; input buffers are never modified or uploaded.
 * Metadata and checks follow the native AusDecoder.java implementation. */
(() => {
  "use strict";
  const maxFileBytes = 128 * 1024 * 1024;
  const validNames = new Set([
    "Intro A", "Intro B", "Intro C", "Intro D", "Main A", "Main B", "Main C", "Main D",
    "Fill In AA", "Fill In BB", "Fill In CC", "Fill In DD", "Fill In BA",
    "Ending A", "Ending B", "Ending C", "Ending D", "Break",
  ]);
  const fail = message => { throw new Error(message); };
  function need(p, count, end) {
    if (p < 0 || count < 0 || p > end || count > end - p) fail("Unexpected end of file/container.");
  }

  function decode(input, name = "Audio Style") {
    const data = input instanceof ArrayBuffer ? new Uint8Array(input) : input;
    if (!(data instanceof Uint8Array) || data.byteLength < 22 || data.byteLength > maxFileBytes)
      fail("Style size must be between 22 bytes and 128 MB.");
    const view = new DataView(data.buffer, data.byteOffset, data.byteLength);
    const u16 = p => view.getUint16(p, false);
    const u32 = p => view.getUint32(p, false);
    const u24 = p => (data[p] << 16) | (data[p + 1] << 8) | data[p + 2];
    const four = p => String.fromCharCode(data[p], data[p + 1], data[p + 2], data[p + 3]);
    const diagnostics = [];

    function identifier(p, size) {
      let value = "";
      let zero = false;
      if (size > 4096) fail("Audio Style identifier exceeds its supported size.");
      for (let i = p; i < p + size; i++) {
        const c = data[i];
        if (c === 0) zero = true;
        else if (zero) fail("Unexpected bytes after Audio Style identifier.");
        else if (c < 32 || c > 126) fail("Non-ASCII identifier in Audio Style.");
        else value += String.fromCharCode(c);
      }
      return value.trimEnd();
    }
    function sectionName(chunk) {
      const value = identifier(chunk.data, chunk.size);
      if (!validNames.has(value)) fail("Unrecognized exact Yamaha section name: " + value);
      return value;
    }
    function readChunk(p, end) {
      need(p, 8, end);
      const id = four(p), size = u32(p + 4);
      if (!/^[\x20-\x7e]{4}$/.test(id)) fail("Invalid FourCC at byte " + p + ".");
      if (size > end - p - 8) fail(id + " length exceeds its container at byte " + p + ".");
      return { id, data: p + 8, size, end: p + 8 + size };
    }
    function readChunks(start, end) {
      const chunks = [];
      for (let p = start; p < end;) {
        if (chunks.length === 4096) fail("Too many Audio Style chunks.");
        const chunk = readChunk(p, end);
        chunks.push(chunk);
        p = chunk.end;
      }
      return chunks;
    }
    function required(chunks, id) {
      let result;
      for (const chunk of chunks) {
        if (chunk.id !== id) continue;
        if (result) fail("Duplicate " + id + " chunk.");
        result = chunk;
      }
      if (!result) fail("Missing required " + id + " chunk. This Audio Style profile is not supported.");
      return result;
    }
    function readMidi() {
      const header = readChunk(0, data.length);
      if (header.id !== "MThd" || header.size !== 6) fail("Expected a six-byte Yamaha SFF MIDI header.");
      if (u16(header.data) !== 0 || u16(header.data + 2) !== 1)
        fail("Only single-track SMF Format 0 Audio Styles are supported.");
      const division = u16(header.data + 4);
      if (!division || (division & 0x8000)) fail("Unsupported MIDI timing division.");
      const track = readChunk(header.end, data.length);
      if (track.id !== "MTrk") fail("Missing MIDI track.");
      let p = track.data, running = 0, tempo = 0, numerator = 0, denominator = 0;
      function vlq() {
        let value = 0;
        for (let i = 0; i < 4; i++) {
          need(p, 1, track.end);
          const item = data[p++];
          value = (value << 7) | (item & 127);
          if (!(item & 128)) return value;
        }
        fail("Overlong MIDI variable-length value.");
      }
      while (p < track.end) {
        vlq();
        need(p, 1, track.end);
        let status = data[p];
        if (status >= 0x80) p++;
        else {
          if (!running) fail("MIDI running status without a channel event.");
          status = running;
        }
        if (status === 0xff) {
          running = 0;
          need(p, 1, track.end);
          const type = data[p++], size = vlq();
          need(p, size, track.end);
          if (type === 0x51 && size === 3 && !tempo) {
            const micros = u24(p);
            if (!micros) fail("Invalid zero MIDI tempo.");
            tempo = 60000000 / micros;
          }
          if (type === 0x58 && size === 4 && !numerator) {
            numerator = data[p];
            const exponent = data[p + 1];
            if (numerator < 1 || numerator > 32 || exponent > 6) fail("Unsupported MIDI time signature.");
            denominator = 1 << exponent;
          }
          p += size;
          if (type === 0x2f) {
            if (size !== 0) fail("Invalid MIDI End of Track.");
            if (p < track.end && p <= data.length - 8 && four(p) === "CASM") {
              readChunk(p, data.length);
              diagnostics.push("MTrk length extended beyond End of Track; used the validated following CASM boundary.");
              return { cursor: p, tempo, numerator, denominator };
            }
            for (; p < track.end; p++) if (data[p] !== 0) fail("Unexpected data after MIDI End of Track.");
            return { cursor: track.end, tempo, numerator, denominator };
          }
        } else if (status === 0xf0 || status === 0xf7) {
          running = 0;
          const size = vlq();
          need(p, size, track.end);
          p += size;
        } else if (status >= 0x80 && status <= 0xef) {
          running = status;
          const count = ((status & 0xf0) === 0xc0 || (status & 0xf0) === 0xd0) ? 1 : 2;
          need(p, count, track.end);
          for (let i = 0; i < count; i++) if (data[p + i] >= 0x80) fail("Invalid MIDI channel data.");
          p += count;
        } else fail("Unsupported MIDI event in style track.");
      }
      fail("MIDI track has no End of Track event.");
    }

    function readAssignments(assembly) {
      return readChunks(assembly.data, assembly.end).map(segment => {
        if (segment.id !== "ASEG") fail("Unrecognized AASM child: " + segment.id);
        const children = readChunks(segment.data, segment.end);
        const description = required(children, "Adec"), table = required(children, "Atab");
        required(children, "AMix");
        if (table.size !== 97) fail("Unsupported Atab layout (expected 97 bytes).");
        const id = identifier(table.data + 10, 50);
        if (!id) fail("Atab has an empty audio identifier.");
        return { name: sectionName(description), id };
      });
    }

    function readBeatPoints(points, frames, sectionBeats) {
      if (points.size < 16 || points.size % 8 !== 0 || points.size / 8 > 65536)
        fail("Incomplete or oversized BPnt beat map.");
      const beatFrames = new Uint32Array(points.size / 8);
      const beatPositions = new Float64Array(points.size / 8);
      let priorFrame = 0, priorBeat = -1, musicalFrames = -1;
      for (let p = points.data, index = 0; p < points.end; p += 8, index++) {
        const frame = u32(p), beat = u32(p + 4) / 65536;
        if ((index === 0 && (frame !== 0 || beat !== 0)) || frame < priorFrame || frame > frames || beat <= priorBeat)
          fail("Invalid or out-of-bounds BPnt beat map.");
        beatFrames[index] = frame;
        beatPositions[index] = beat;
        if (Math.abs(beat - sectionBeats) < 0.000001) musicalFrames = frame;
        priorFrame = frame;
        priorBeat = beat;
      }
      if (musicalFrames <= 0) fail("BPnt has no explicit endpoint for the declared section length.");
      return { beatFrames, beatPositions, musicalFrames, tailFrames: frames - musicalFrames };
    }

    function readWaves(files) {
      const waves = new Map();
      for (const segment of readChunks(files.data, files.end)) {
        if (segment.id !== "ADSg") fail("Unrecognized AFil child: " + segment.id);
        const children = readChunks(segment.data, segment.end);
        const idChunk = required(children, "ANdc"), audio = required(children, "AWav");
        if (idChunk.size !== 50 || audio.size < 4 || four(audio.data) !== "WAVE")
          fail("Unrecognized ANdc/AWav profile.");
        const id = identifier(idChunk.data, idChunk.size);
        if (waves.has(id)) fail("Duplicate audio identifier: " + id);
        const parts = readChunks(audio.data + 4, audio.end);
        const format = required(parts, "Afmt"), timing = required(parts, "Sfmt");
        const pcm = required(parts, "Adat"), information = required(parts, "AInf");
        if (format.size !== 16 || u16(format.data) !== 1)
          fail("Unsupported Afmt codec; only linear PCM format 1 is verified.");
        const channels = u16(format.data + 2), sampleRate = u32(format.data + 4);
        const byteRate = u32(format.data + 8), align = u16(format.data + 12), bits = u16(format.data + 14);
        if ((channels !== 1 && channels !== 2) || sampleRate < 8000 || sampleRate > 192000
            || bits !== 16 || align !== channels * 2 || byteRate !== sampleRate * align)
          fail("Unsupported or inconsistent PCM format fields.");
        if (!pcm.size || pcm.size % align !== 0) fail("Adat contains an incomplete or empty PCM frame.");
        if (timing.size < 35 || u16(timing.data) !== 1) fail("Unsupported Sfmt timing layout.");
        const micros = u24(timing.data + 2), numerator = data[timing.data + 11];
        const exponent = data[timing.data + 12], bars = u16(timing.data + 17);
        if (!micros || numerator < 1 || numerator > 32 || exponent > 6 || bars < 1 || bars > 32)
          fail("Invalid explicit Sfmt tempo, meter, or bar count.");
        const denominator = 1 << exponent;
        const name = sectionName(required(readChunks(timing.data + 35, timing.end), "Sdec"));
        const points = required(readChunks(information.data, information.end), "BPnt");
        const sourceTempo = 60000000 / micros;
        const beatMap = readBeatPoints(points, pcm.size / align, bars * numerator * 4 / denominator);
        waves.set(id, { name, sourceTempo, numerator, denominator, pcm, bars, channels, sampleRate, ...beatMap });
      }
      return waves;
    }

    const { cursor, tempo, numerator, denominator } = readMidi();
    const chunks = readChunks(cursor, data.length);
    const assignments = readAssignments(required(chunks, "AASM"));
    const waves = readWaves(required(chunks, "AFil"));
    if (!tempo || !numerator || !denominator)
      fail("MIDI header is missing an explicit tempo or time signature; synchronized playback cannot be inferred safely.");
    if (!assignments.length) fail("No section audio was assigned in AASM.");
    const sections = [], used = new Set();
    for (const item of assignments) {
      const name = item.name === "Break" ? "Fill In BA" : item.name;
      if (used.has(name)) fail("Duplicate section assignment: " + name);
      used.add(name);
      const wave = waves.get(item.id);
      if (!wave) fail("No audio file matches the Atab identifier for " + item.name + ".");
      if (wave.name !== item.name) fail("AASM/Adec and Sfmt/Sdec section names disagree for " + item.name + ".");
      if (wave.numerator !== numerator || wave.denominator !== denominator || Math.abs(wave.sourceTempo - tempo) > 0.05)
        fail("Section timing disagrees with MIDI timing: " + item.name);
      const { pcm, bars, channels, sampleRate, sourceTempo, musicalFrames, tailFrames, beatFrames, beatPositions } = wave;
      const samples = new Int16Array(pcm.size / 2);
      for (let i = 0, p = pcm.data; i < samples.length; i++, p += 2) samples[i] = view.getInt16(p, true);
      sections.push({ name, samples, bars, channels, sampleRate, sourceTempo, musicalFrames, tailFrames, beatFrames, beatPositions });
      const musicalSeconds = bars * numerator * 4 / denominator * 60 / tempo;
      const waveSeconds = samples.length / channels / sampleRate;
      if (Math.abs(musicalSeconds - waveSeconds) > 0.005)
        diagnostics.push(name + ": waveform " + waveSeconds + " s; nominal tempo length " + musicalSeconds + " s. BPnt records the actual source beat spacing.");
    }
    diagnostics.push("Decoded " + sections.length + " section(s): verified AWav/WAVE/Afmt PCM 16-bit little-endian profile. Original file preserved.");
    diagnostics.push("Audio Part only; MIDI accompaniment and Yamaha DSP settings are not rendered.");
    return { name: name || "Audio Style", tempo, numerator, denominator, sections, diagnostics };
  }
  globalThis.BrowserAusDecoder = Object.freeze({ decode, maxFileBytes });
})();
