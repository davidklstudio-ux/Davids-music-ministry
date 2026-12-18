(() => {
  'use strict';
  const el = id => document.getElementById(id);
  const get = name => el('web-' + name);
  const root = get('player');
  if (!root) return;
  const offlineShell = root.hasAttribute('data-offline-shell');
  const livePage = '/software-access.html';
  const offlineRoute = ['/', '/index.html', livePage].includes(location.pathname);
  const leaseKey = 'dmm-web-offline-lease';
  const readLease = () => { try { return localStorage.getItem(leaseKey); } catch { return null; } };
  const saveLease = value => {
    try { if (value) localStorage.setItem(leaseKey, value); else localStorage.removeItem(leaseKey); } catch {}
  };
  const settingsKey = 'dmm-web-player-settings';
  const settings = (() => { try { const value = JSON.parse(localStorage.getItem(settingsKey)); return value && typeof value === 'object' && !Array.isArray(value) ? value : {}; } catch { return {}; } })();
  const saveSettings = () => { try { localStorage.setItem(settingsKey, JSON.stringify(settings)); } catch {} };
  let identity, api, accountKnown = false, generation = 0, job = 0, status = 'signed_out', grant, deadline = 0;
  let engine, style, decoding, loadedName = '', gmail = '', checking = false, nextCheck = 0, trackGeneration = 0;
  let midi, midiReady = false, midiSysex = false, midiInput = '', midiSelection = 0, midiClock = false, midiPlaying = false;
  let midiOutput = '', midiOutputSelection = 0, clockMode = settings.clockMode === 'external' ? 'external' : 'internal';
  let internalTempo = Number.isFinite(settings.tempo) ? Math.max(5, Math.min(500, settings.tempo)) : null;
  let effectiveTempo = internalTempo || 120;
  const midiPanel = get('midi'), midiButton = get('midi-connect'), midiSelect = get('midi-input'), midiMessage = get('midi-status');
  const clockSelect = get('clock-mode'), outputSelect = get('midi-output');
  if (clockSelect) clockSelect.value = clockMode;
  const midiSupported = Boolean(midiPanel && midiButton && midiSelect && midiMessage &&
    window.BrowserStyleMidi && typeof navigator.requestMIDIAccess === 'function');
  const playerSupported = Boolean(window.BrowserStyleAudio && (window.AudioContext || window.webkitAudioContext) && window.AudioWorkletNode && window.Worker && window.verifyBrowserAccessLicense && window.crypto?.subtle);
  let device;
  function deviceId() {
    if (device) return device;
    try { device = localStorage.getItem('dmm-web-device'); } catch {}
    if (!/^[0-9a-f]{32}$/.test(device || '')) {
      device = [...crypto.getRandomValues(new Uint8Array(16))].map(n => n.toString(16).padStart(2, '0')).join('');
      try { localStorage.setItem('dmm-web-device', device); } catch {}
    }
    return device;
  }
  const allowed = () => status === 'approved' && grant && Date.now() < grant.expiresAt && performance.now() < deadline;
  function show(text) { get('message').textContent = text; }
  function sound(text) { get('sound-status').textContent = text; }
  function clearStyle() {
    trackGeneration++; decoding?.terminate(); decoding = null;
    midi?.stopClock?.({ time: performance.now() }); engine?.stop(); midiPlaying = false;
    style = null; loadedName = ''; get('file').value = '';
    get('sections').replaceChildren(); get('transport-status').textContent = ''; sound('Choose a style file to begin.');
    nowPlaying();
  }
  function stopAndClear() {
    clearStyle(); disconnectMidi(); engine?.close(); engine = null;
  }
  function render() {
    const open = Boolean(allowed());
    get('controls').hidden = !open || !playerSupported;
    const signIn = get('sign-in'), checkButton = get('check'), requestButton = get('request'), gmailLink = get('gmail');
    if (signIn) signIn.hidden = Boolean(identity);
    if (checkButton) checkButton.disabled = !identity || checking;
    if (requestButton) {
      requestButton.hidden = !identity || !['not_requested','pending'].includes(status);
      requestButton.disabled = checking || navigator.onLine === false;
    }
    const requestDetails = get('request-details');
    if (requestDetails) {
      requestDetails.hidden = !identity || !['not_requested','pending'].includes(status);
      requestDetails.disabled = checking;
    }
    if (gmailLink) {
      gmailLink.hidden = !gmail || status !== 'pending' || navigator.onLine === false;
      if (gmail) gmailLink.href = gmail; else gmailLink.removeAttribute('href');
    }
    get('badge').textContent = open ? (grant.offline ? 'Lifetime access · offline' : 'Lifetime access') : status === 'pending' ? 'Pending approval' : 'Locked';
    const validity = get('access-validity');
    if (validity) { validity.hidden = !open; validity.textContent = open ? 'One-time account approval has no scheduled expiry. Offline access must be renewed online by ' + new Date(grant.expiresAt).toLocaleString() + '. Access may be revoked by the owner.' : ''; }
    get('play').disabled = !open || !style || Boolean(decoding) || clockMode === 'external';
    get('stop').disabled = !open || !engine;
    if (open && !playerSupported) show('Audio playback is unavailable in this browser. Open the site over HTTPS in a current Chrome, Edge, Firefox, or Safari browser.');
    renderMidi();
  }
  function lock(next, message) {
    status = next; grant = null; deadline = 0; stopAndClear(); show(message); render();
  }
  function unlock(verified, offline) {
    const remaining = verified.expiresAt - Date.now();
    if (remaining <= 0) return false;
    status = 'approved'; grant = { expiresAt: verified.expiresAt, offline }; gmail = '';
    deadline = performance.now() + Math.min(remaining, offline ? remaining : 300000);
    engine?.setAccessDeadline(deadline);
    show(offline
      ? 'Offline access is valid until ' + new Date(verified.expiresAt).toLocaleString() + '. Open a style saved on this device.'
      : 'Lifetime access approved. Choose a style file. Internal clock: press Play; external clock: start your keyboard.');
    render();
    return true;
  }
  async function restoreOffline() {
    const account = generation, ticket = job, cached = readLease();
    if (cached && playerSupported) {
      const verified = await window.verifyBrowserAccessLicense(cached, deviceId(), identity);
      if (account !== generation || ticket !== job || readLease() !== cached) return false;
      if (verified && unlock(verified, true)) return true;
      saveLease(null);
    }
    return false;
  }
  const profileFields = [['request-name', 'Name', 100, 'name'], ['request-model', 'Keyboard model', 100, 'keyboard_model'], ['request-note', 'Message', 500, 'message']];
  function clearRequestDetails() {
    for (const [id] of profileFields) { const field = get(id); if (field) field.value = ''; }
  }
  function requestProfile() {
    const lines = [], details = {};
    for (const [id, label, limit, key] of profileFields) {
      const field = get(id), value = typeof field?.value === 'string' ? field.value.trim() : '';
      if ([...value].length > limit || /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/.test(value) || (id !== 'request-note' && /[\r\n\t]/.test(value))) {
        field?.focus?.(); throw new Error('Use a valid ' + label.toLowerCase() + ' of up to ' + limit + ' characters.');
      }
      if (value) { lines.push(label + ': ' + value); details[key] = value; }
    }
    return { lines, details };
  }
  function gmailUrl(value, email, profile = []) {
    try {
      const url = new URL(value);
      if (url.origin !== 'https://mail.google.com' || url.username || url.password || url.pathname !== '/mail/' || url.hash) return '';
      const keys = [...url.searchParams.keys()];
      if (new Set(keys).size !== keys.length || keys.some(k => !['view','fs','to','su','body','authuser'].includes(k))) return '';
      if (url.searchParams.get('view') !== 'cm' || url.searchParams.get('to') !== 'davidklstudio@gmail.com') return '';
      if (url.searchParams.get('authuser')?.toLowerCase() !== email.toLowerCase()) return '';
      if (profile.length) url.searchParams.set('body', (url.searchParams.get('body') || '') + '\n\nAbout me (provided by the requester)\n' + profile.join('\n'));
      return url.href;
    } catch { return ''; }
  }
  async function check(request = false) {
    if (!identity || checking || offlineShell) return;
    let profile = { lines: [], details: {} };
    if (request) {
      try { profile = requestProfile(); }
      catch (error) { show(error.message); return; }
    }
    if (navigator.onLine === false) {
      if (!allowed() && !(await restoreOffline()) && navigator.onLine === false) show('Connect to the internet to check your access.');
      return;
    }
    checking = true; const ticket = ++job, account = generation;
    if (!allowed()) show(request ? 'Saving your request…' : 'Checking your access…');
    render();
    try {
      const id = deviceId();
      const result = await api(request ? '/request' : '/status?device_id=' + id,
        request ? { method: 'POST', body: { device_id: id, platform: 'web', device_name: 'Website player', requester_details: profile.details } } : {});
      if (account !== generation || ticket !== job) return;
      const phase = result.status;
      if (phase === 'approved') {
        const verified = await window.verifyBrowserAccessLicense?.(result.license, id, identity);
        if (account !== generation || ticket !== job) return;
        if (verified && unlock(verified, navigator.onLine === false)) {
          saveLease(result.license); nextCheck = performance.now() + 240000;
        } else {
          saveLease(null); lock('locked', 'The approval service did not provide a valid access license. Check this device’s date and time and try again.'); nextCheck = performance.now() + 30000;
        }
      } else {
        saveLease(null);
        if (phase === 'pending' && request) gmail = gmailUrl(result.gmail_compose_url, identity.email, profile.lines);
        if (phase !== 'pending') gmail = '';
        const message = phase === 'pending' && request && result.notification_status !== 'sent'
          ? 'Request saved. Open Email request in Gmail and press Send from ' + identity.email + ' to davidklstudio@gmail.com. Your player stays locked until the ministry owner approves this account.'
          : result.message || 'Player access has not been approved.';
        lock(phase, message);
        nextCheck = performance.now() + 30000;
      }
    } catch (error) {
      if (account !== generation || ticket !== job) return;
      if (error.status === 401 || error.status === 403) {
        saveLease(null); lock('locked', error.message || 'Sign in again to check access.');
      } else if (navigator.onLine === false || error instanceof TypeError) {
        const restored = allowed() && grant.offline || await restoreOffline();
        if (account !== generation || ticket !== job) return;
        if (!restored && !allowed()) lock('locked', 'Connect to the internet to check your access.');
      } else if (!allowed() || grant.offline) lock('locked', error.message || 'Could not check access. Try again.');
      nextCheck = performance.now() + 30000;
    } finally { if (account === generation && ticket === job) { checking = false; render(); } }
  }
  function setAccount(session, request) {
    api = request;
    const next = session?.user?.id && session?.user?.email ? { id: session.user.id, email: session.user.email.trim().toLowerCase() } : null;
    if (accountKnown && next?.id === identity?.id && next?.email === identity?.email) return;
    accountKnown = true;
    if (identity) saveLease(null);
    clearRequestDetails();
    generation++; job++; identity = next; checking = false; gmail = ''; nextCheck = 0;
    lock(next ? 'locked' : 'signed_out', next ? 'Checking your access…' : 'Sign in with your ministry account to use the player.');
    if (identity) void check();
    else if (location.hash === '#web-player') {
      el('account-title')?.scrollIntoView?.({ block: 'center' });
      el('access-email')?.focus?.({ preventScroll: true });
    }
  }
  function signOut() {
    clearRequestDetails();
    saveLease(null); generation++; job++; identity = null; checking = false; gmail = '';
    lock('signed_out', 'Sign in with your ministry account to use the player.');
  }
  window.MinistryWebPlayer = Object.freeze({setAccount, signOut, loadFile});
  const bpm = get('tempo'), tempoOut = get('tempo-value');
  function nowPlaying() {
    const name = get('now-name'), meter = get('now-meter'), currentTempo = get('now-tempo');
    if (name) name.textContent = loadedName || 'No style loaded';
    if (meter) meter.textContent = style ? style.numerator + '/' + style.denominator + ' time' : '—';
    if (currentTempo) currentTempo.textContent = style ? Math.round(effectiveTempo) + ' BPM · ' + (clockMode === 'external' ? 'External clock' : 'Internal clock') + ' · source ' + Math.round(style.tempo) + ' BPM' : '—';
  }
  function tempo(value, persist = false) {
    if (!Number.isFinite(value)) return;
    effectiveTempo = Math.max(5, Math.min(500, value));
    bpm.value = effectiveTempo; tempoOut.value = String(Math.round(effectiveTempo));
    engine?.setTempo(effectiveTempo); midi?.setTempo?.(effectiveTempo);
    if (persist && clockMode === 'internal') { internalTempo = effectiveTempo; settings.tempo = internalTempo; saveSettings(); }
    nowPlaying();
  }
  function userTempo(value) { if (clockMode === 'internal') tempo(Math.round(value), true); }
  get('minus').addEventListener('click', () => userTempo(effectiveTempo - 1));
  get('plus').addEventListener('click', () => userTempo(effectiveTempo + 1));
  bpm.addEventListener('input', () => userTempo(Number(bpm.value)));
  const timing = get('timing');
  if (timing && [0,1].includes(settings.timing)) timing.value = settings.timing;
  timing?.addEventListener('change', () => { settings.timing = Number(timing.value) === 1 ? 1 : 0; saveSettings(); engine?.setSectionTiming(settings.timing); });
  clockSelect?.addEventListener('change', () => {
    const next = clockSelect.value === 'external' ? 'external' : 'internal';
    if (clockMode === next) return;
    midi?.stopClock?.({ time: performance.now() }); engine?.stop(); midiPlaying = false; midiClock = false;
    clockMode = next; settings.clockMode = next; saveSettings(); midi?.setClockMode?.(next);
    if (next === 'internal') tempo(internalTempo || style?.tempo || 120);
    midiMessage.textContent = next === 'external' ? 'External clock: enable MIDI Clock Out on your keyboard, then use its Start/Stop controls.' : 'Internal clock: the player controls tempo. Select a MIDI output to send clock to your keyboard.';
    nowPlaying(); render(); refreshTransport();
  });
  function renderMidi() {
    if (!midiPanel) return;
    if (midiButton) {
      midiButton.disabled = !allowed() || !style || !midiSupported || Boolean(midi && !midiReady);
      midiButton.textContent = midi ? (midiReady ? 'Disconnect keyboard' : 'Connecting…') : 'Connect keyboard';
    }
    if (midiSelect) midiSelect.hidden = !midiReady;
    if (outputSelect) { outputSelect.hidden = !midiReady; outputSelect.disabled = !midiReady || clockMode === 'external'; }
    if (clockSelect) clockSelect.disabled = !allowed();
    if (midiMessage && !midiSupported) midiMessage.textContent = 'Use the onscreen controls here. For keyboard sync, open the site in a browser with Web MIDI support.';
    else if (midiMessage && !style && !midiReady) midiMessage.textContent = 'Open a style before connecting a keyboard.';
    else if (midiMessage && !midiMessage.textContent) midiMessage.textContent = 'Connect a USB MIDI keyboard, then choose Internal or External clock.';
    bpm.disabled = get('minus').disabled = get('plus').disabled = clockMode === 'external';
  }
  function stopMidiPlayback() {
    midiClock = false;
    if (midiPlaying) engine?.stop();
    midiPlaying = false;
  }
  function disconnectMidi(message = '') {
    if (!midi) return;
    const previous = midi; midi = null; midiReady = false; midiSysex = false; midiInput = ''; midiOutput = ''; ++midiSelection; ++midiOutputSelection;
    previous.disconnect(); stopMidiPlayback();
    if (midiMessage) midiMessage.textContent = message;
  }
  function updateMidiInputs(inputs) {
    const missing = midiInput && !inputs.some(input => input.id === midiInput);
    if (missing) { midiInput = ''; ++midiSelection; stopMidiPlayback(); }
    const option = (value, label) => {
      const node = document.createElement('option'); node.value = value; node.textContent = label; return node;
    };
    midiSelect.replaceChildren(option('', inputs.length ? 'Choose a MIDI input' : 'No MIDI inputs detected'),
      ...inputs.map(input => option(input.id, input.name)));
    midiSelect.value = midiInput;
    midiSelect.disabled = inputs.length === 0;
    if (!midiInput) midiMessage.textContent = inputs.length ? 'Select the keyboard’s MIDI input.' : 'Connect a USB MIDI keyboard and enable its MIDI output.';
    renderMidi();
  }
  function updateMidiOutputs(outputs) {
    if (!outputSelect) return;
    if (midiOutput && !outputs.some(output => output.id === midiOutput)) { midiOutput = ''; ++midiOutputSelection; midi?.stopClock?.({ time: performance.now() }); }
    const option = (value, text) => { const node = document.createElement('option'); node.value = value; node.textContent = text; return node; };
    outputSelect.replaceChildren(option('', outputs.length ? 'Choose a MIDI clock output' : 'No MIDI outputs detected'), ...outputs.map(output => option(output.id, output.name)));
    outputSelect.value = midiOutput; renderMidi();
  }
  async function selectMidiOutput(id) {
    if (!midiReady || !allowed() || !midi?.selectOutput) return;
    const bridge = midi, selection = ++midiOutputSelection;
    try {
      const selected = await bridge.selectOutput(id);
      if (bridge !== midi || selection !== midiOutputSelection || !allowed() || selected === false) return;
      midiOutput = id; outputSelect.value = id; settings.output = id; saveSettings();
      midiMessage.textContent = id ? 'MIDI output ready. Internal clock sends tempo and Start/Stop; use External clock on the keyboard.' : 'MIDI clock output is off.';
    } catch { if (bridge === midi && selection === midiOutputSelection) { midiOutput = ''; outputSelect.value = ''; midiMessage.textContent = 'Could not open that MIDI output. Reconnect the keyboard and select it again.'; } }
  }
  async function selectMidiInput(id) {
    if (!midiReady || !allowed()) return;
    const bridge = midi, selection = ++midiSelection;
    stopMidiPlayback(); midiInput = '';
    midiMessage.textContent = id ? 'Opening keyboard MIDI input…' : 'Select the keyboard’s MIDI input.';
    renderMidi();
    try {
      const selected = await bridge.selectInput(id);
      if (midi !== bridge || selection !== midiSelection || !allowed()) return;
      if (selected === false) return;
      midiInput = id; midiSelect.value = id;
      settings.input = id; saveSettings();
      if (id) midiMessage.textContent = midiSysex
        ? 'Keyboard ready. Choose Internal clock for player tempo, or External clock to follow the keyboard. Supported Yamaha section controls are enabled.'
        : 'Keyboard ready. Allow System Exclusive messages for supported Yamaha section controls.';
    } catch {
      if (midi !== bridge || selection !== midiSelection) return;
      midiSelect.value = '';
      midiMessage.textContent = 'Could not open that MIDI input. Reconnect the keyboard and select it again.';
    }
  }
  midiButton?.addEventListener('click', async () => {
    if (!midiSupported || !allowed() || !engine || !style) return;
    if (midi) { disconnectMidi('Keyboard disconnected.'); renderMidi(); return; }
    const active = engine;
    const armed = () => allowed() && midi === bridge && midiReady && midiInput && engine && style && !decoding;
    const bridge = new window.BrowserStyleMidi({
      onInputs: inputs => { if (midi === bridge) updateMidiInputs(inputs); },
      onOutputs: outputs => { if (midi === bridge) updateMidiOutputs(outputs); },
      onTempo: value => {
        if (!armed() || clockMode !== 'external') return;
        midiClock = true; tempo(value);
        midiMessage.textContent = 'External MIDI clock · ' + Math.round(value) + ' BPM'; renderMidi();
      },
      onClock: pulse => { if (armed() && clockMode === 'external') engine.syncExternalClock?.(pulse); },
      onTransport: action => {
        if (!armed() || clockMode !== 'external') return;
        if (action === 'stop') { midiPlaying = false; engine.stop(); refreshTransport(); return; }
        midiPlaying = true;
        void startAudio(engine, action === 'continue', true);
      },
      onSection: name => { if (armed()) { engine.select(name); refreshTransport(); } },
      onClockError: error => {
        if (midi !== bridge || clockMode !== 'internal') return;
        midiPlaying = false; engine?.stop();
        midiMessage.textContent = String(error?.message || error || 'MIDI clock stopped. Reconnect the keyboard, then press Play.');
        renderMidi(); refreshTransport();
      },
      onClockLost: () => {
        if (midi !== bridge || !midiInput || clockMode !== 'external') return;
        stopMidiPlayback(); midiMessage.textContent = 'External MIDI clock lost. Playback stopped; restart the keyboard when its clock is ready.'; renderMidi();
      },
    });
    midi = bridge; midiMessage.textContent = 'Allow MIDI access in your browser to connect a keyboard.'; renderMidi();
    try {
      // Start the AudioContext in the click gesture so later MIDI events can drive it.
      const [, result] = await Promise.all([active.connect(), bridge.connect({ sysex: true })]);
      if (midi !== bridge || !allowed()) return;
      midiReady = true; midiSysex = result.sysexEnabled;
      bridge.setClockMode?.(clockMode); bridge.setTempo?.(effectiveTempo);
      const inputs = result.inputs || [], outputs = result.outputs || bridge.outputs?.() || [];
      updateMidiInputs(inputs); updateMidiOutputs(outputs);
      const savedInput = inputs.find(port => port.id === settings.input);
      if (savedInput || inputs.length === 1) await selectMidiInput(savedInput?.id || inputs[0].id);
      const savedOutput = outputs.find(port => port.id === settings.output);
      if (savedOutput || outputs.length === 1) await selectMidiOutput(savedOutput?.id || outputs[0].id);
    } catch (error) {
      if (midi !== bridge) return;
      disconnectMidi(error?.message || 'MIDI access could not be opened. Check the browser permission and keyboard connection.'); renderMidi();
    }
  });
  midiSelect?.addEventListener('change', () => void selectMidiInput(midiSelect.value));
  outputSelect?.addEventListener('change', () => void selectMidiOutput(outputSelect.value));
  const effectIds = ['volume','low','mid','high','reverb','room'];
  const effectDefaults = [80,0,0,0,0,50];
  effectIds.forEach((id,index) => { const value = settings[id]; if (Number.isFinite(value)) get(id).value = Math.max(index >= 1 && index <= 3 ? -12 : 0, Math.min(index >= 1 && index <= 3 ? 12 : 100, value)); else if (!Number.isFinite(Number(get(id).value))) get(id).value = effectDefaults[index]; });
  function effects() {
    const [v,l,m,h,r,room] = effectIds.map(id => Number(get(id).value));
    [v+'%',l+' dB',m+' dB',h+' dB',r+'%',room+'%'].forEach((value,index) => { get(effectIds[index]+'-value').value = value; });
    engine?.setVolume(v / 100); engine?.setEqualizer(l,m,h); engine?.setReverb(r / 100, room / 100);
  }
  effectIds.forEach(id => get(id).addEventListener('input', () => { settings[id] = Number(get(id).value); saveSettings(); effects(); }));
  function sections() {
    const groups = [
      ['Intro',['Intro A','Intro B','Intro C','Intro D'],['I','II','III','IV']],
      ['Main variation',['Main A','Main B','Main C','Main D'],['A','B','C','D']],
      ['Break',['Fill In BA'],['Break']],
      ['Ending',['Ending A','Ending B','Ending C','Ending D'],['I','II','III','IV']],
      ['Fill in',['Fill In AA','Fill In BB','Fill In CC','Fill In DD'],['A','B','C','D']]
    ];
    const host = get('sections'), entries = new Map(style.sections.map(s => [s.name, s])); host.replaceChildren();
    for (const [title, names, labels] of groups) {
      const box = document.createElement('div'), label = document.createElement('p'), row = document.createElement('div');
      box.className = 'web-section-group'; label.textContent = title; row.className = 'web-section-row';
      names.forEach((name,i) => {
        if (i === 3 && /^(Intro|Ending)/.test(name) && !entries.has(name)) return;
        const key = document.createElement('button'); key.type = 'button'; key.textContent = labels[i]; key.dataset.section = name;
        key.setAttribute('aria-label', title + ' ' + labels[i]); key.setAttribute('aria-pressed', 'false'); key.disabled = !entries.has(name);
        key.onclick = () => { if (allowed()) { engine.select(name); refreshTransport(); } }; row.append(key);
      });
      box.append(label,row); host.append(box);
    }
  }
  function refreshTransport() {
    if (!engine || !style) return;
    const current = engine.state();
    if (!current.playing && clockMode === 'internal') midi?.stopClock?.();
    nowPlaying();
    const transport = get('transport-status');
    const text = (current.playing ? 'Playing' : 'Stopped') + (current.section ? ' · ' + current.section : '') + (current.pendingSection ? ' · Next: ' + current.pendingSection : '');
    if (transport.textContent === text) return;
    transport.textContent = text;
    root.querySelectorAll('[data-section]').forEach(button => button.setAttribute('aria-pressed', String(button.dataset.section === current.section)));
  }
  function loadFile(file) {
    if (!file || typeof file.arrayBuffer !== 'function' || !allowed() || !playerSupported) return false;
    if (file.size > 128 * 1024 * 1024) { sound('Choose a style file smaller than 128 MB.'); render(); return false; }
    clearStyle(); const ticket = trackGeneration;
    sound('Reading ' + file.name + '…');
    let worker;
    try { worker = new Worker('/assets/browser-aus-worker.js'); }
    catch { sound('Could not start the style decoder. Reload the page and try again.'); render(); return false; }
    decoding = worker; render();
    function done(error, parsed) {
      worker.terminate(); if (ticket !== trackGeneration) return;
      decoding = null;
      if (error || !allowed()) { if (error) sound(error); render(); return; }
      try {
        if (!engine) engine = new window.BrowserStyleAudio({
          onState: () => refreshTransport(),
          onError: err => { if (allowed()) sound(String(err?.message || err)); }
        });
        engine.load(parsed); style = parsed; loadedName = file.name || style.name || 'Untitled style';
        engine.setAccessDeadline(deadline);
        if (timing) engine.setSectionTiming(Number(timing.value));
        tempo(clockMode === 'external' && midiClock ? effectiveTempo : internalTempo || style.tempo); effects(); sections(); refreshTransport();
        sound(loadedName + ' · ' + style.numerator + '/' + style.denominator + ' · ' + style.sections.length + ' audio sections');
      } catch (e) { clearStyle(); sound(e.message); }
      render();
    }
    worker.onmessage = event => done(event.data.error, event.data.style);
    worker.onerror = () => done('Could not load the style decoder. Reload the page and try again.');
    file.arrayBuffer().then(bytes => { if (ticket === trackGeneration) worker.postMessage({bytes,name:file.name},[bytes]); }).catch(() => done('Could not read that file.'));
    return true;
  }
  get('file').addEventListener('change', () => loadFile(get('file').files?.[0]));
  async function startAudio(active, resume = false, external = false) {
    if (!allowed() || engine !== active || !style || Boolean(decoding) || external !== (clockMode === 'external')) return;
    const ticket = trackGeneration; get('play').disabled = true;
    try {
      const started = await active.start({ resume, external });
      if (ticket !== trackGeneration || engine !== active) return;
      if (!allowed()) { active.stop(); return; }
      if (started !== false && !external && midiReady && midiOutput) midi?.startClock?.({ audio: active, resume });
    }
    catch (error) { if (ticket === trackGeneration) sound(error.message || 'Audio could not start.'); }
    finally { render(); refreshTransport(); }
  }
  get('play').addEventListener('click', () => { if (allowed() && engine && style) void startAudio(engine); });
  get('stop').addEventListener('click', () => { midiPlaying = false; midi?.stopClock?.({ time: performance.now() }); engine?.stop(); refreshTransport(); });
  get('check')?.addEventListener('click', () => void check());
  get('request')?.addEventListener('click', () => void check(true));
  setInterval(() => {
    if (status === 'approved' && !allowed()) lock('locked','The access check expired. Connect to the internet and check access.');
    if (!offlineShell && identity && navigator.onLine !== false && performance.now() >= nextCheck) void check();
  }, 1000);
  window.addEventListener('pagehide', () => { disconnectMidi(); engine?.stop(); });
  window.addEventListener('pageshow', event => {
    if (!event.persisted) return;
    render();
    if (!offlineShell && identity) { nextCheck = 0; void check(); }
  });
  window.addEventListener('storage', event => {
    if (event.key !== leaseKey && event.key !== null) return;
    if (readLease()) return;
    generation++; job++; checking = false; nextCheck = performance.now() + 30000;
    if (allowed()) lock('locked', 'Access changed on this browser. Connect and check your access again.');
    else render();
  });
  if (offlineShell) {
    function reconnect() {
      if (location.pathname === livePage) location.reload();
      else location.replace(livePage + '#web-player');
    }
    document.querySelector('[data-web-reconnect]')?.addEventListener('click', event => {
      event.preventDefault(); reconnect();
    });
    window.addEventListener('online', reconnect);
    if (offlineRoute) void restoreOffline().then(restored => {
      if (!restored && !allowed()) show('Connect to the internet and sign in on this device to prepare the player for offline use.');
    });
  } else {
    window.addEventListener('online', () => { nextCheck = 0; if (identity) void check(); render(); });
    window.addEventListener('offline', () => {
      if (identity) {
        if (grant && Date.now() < grant.expiresAt) unlock(grant, true);
        else void restoreOffline();
      }
      render();
    });
  }
  tempo(effectiveTempo); effects(); render();
})();
