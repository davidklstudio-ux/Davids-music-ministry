importScripts('browser-aus-decoder.js');
self.onmessage = ({data}) => {
  try {
    const style = self.BrowserAusDecoder.decode(data.bytes, data.name);
    const transfer = style.sections.flatMap(s => [s.samples.buffer, s.beatFrames.buffer, s.beatPositions.buffer]);
    self.postMessage({style}, transfer);
  } catch (error) { self.postMessage({error: String(error?.message || error)}); }
};
