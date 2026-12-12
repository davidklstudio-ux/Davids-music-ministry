import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import test from "node:test";
import "../dist/assets/browser-aus-decoder.js";

// Licensed research fixtures and previously exported native reference WAVs
// live in the player workspace, outside the deployment archive.
const workspace = process.env.AUS_TEST_WORKSPACE || resolve(import.meta.dirname, "../../..");
const fixture = name => readFileSync(resolve(workspace, "test-fixtures", name));
const decoder = globalThis.BrowserAusDecoder;

for (const style of ["CanadianRock", "knjraus"]) {
  test(style + " matches native exports sample-for-sample and preserves section timing", () => {
    const reference = file => readFileSync(resolve(workspace, "Exports", style, file));
    const manifest = JSON.parse(reference("sections.json").toString("utf8").replace(/^\uFEFF/, ""));
    const bytes = fixture(manifest.sourceFile);
    // Offset view proves that the decoder respects Uint8Array.byteOffset.
    const padded = Buffer.concat([Buffer.from([255, 254, 253]), bytes, Buffer.from([252])]);
    const original = Buffer.from(padded);
    const decoded = decoder.decode(padded.subarray(3, -1), style);
    assert.equal(decoded.name, style);
    assert.deepEqual([decoded.tempo, decoded.numerator, decoded.denominator], [manifest.tempo, manifest.numerator, manifest.denominator]);
    assert.equal(decoded.sections.length, manifest.sections.length);
    for (const [i, expected] of manifest.sections.entries()) {
      const section = decoded.sections[i];
      for (const key of ["name", "sourceTempo", "bars", "sampleRate", "channels", "musicalFrames", "tailFrames"])
        assert.equal(section[key], expected[key], expected.name + ": " + key);
      assert.deepEqual([...section.beatFrames], expected.beatFrames, expected.name + ": beat frames");
      assert.deepEqual([...section.beatPositions], expected.beatPositions, expected.name + ": beat positions");
      assert.equal(section.samples.length, expected.frameCount * expected.channels);
      const wav = reference(expected.fileName);
      assert.equal(wav.toString("ascii", 36, 40), "data");
      assert.equal(wav.readUInt32LE(40), section.samples.length * 2);
      let mismatch = -1;
      for (let j = 0; j < section.samples.length; j++) {
        if (section.samples[j] !== wav.readInt16LE(44 + 2 * j)) { mismatch = j; break; }
      }
      assert.equal(mismatch, -1, expected.name + ": exact signed PCM");
    }
    assert.ok(original.equals(padded), "input bytes unchanged");
  });
}

test("ArrayBuffer input and malformed or unsupported styles", () => {
  const file = fixture("research-knjraus.aus");
  const buffer = file.buffer.slice(file.byteOffset, file.byteOffset + file.byteLength);
  assert.equal(decoder.decode(buffer).sections.length, 1);
  assert.throws(() => decoder.decode(null), /Style size/);
  assert.throws(() => decoder.decode(new ArrayBuffer(20)), /Style size/);
  assert.throws(() => decoder.decode(fixture("research-truncated.aus")), /length exceeds/);
  assert.throws(() => decoder.decode(fixture("research-unsupported.aus")), /Unsupported Afmt codec/);
  assert.throws(() => decoder.decode(fixture("research-live-audio.sty")), /timing disagrees/);
  const corrupt = Buffer.from(file);
  corrupt.writeUInt32BE(0xffffffff, 4);
  assert.throws(() => decoder.decode(corrupt), /length exceeds/);
});
