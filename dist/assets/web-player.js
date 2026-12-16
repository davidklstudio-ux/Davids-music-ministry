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
  let identity, api, accountKnown = false, generation = 0, job = 0, status = 'signed_out', grant, deadline = 0;
  let engine, style, decoding, loadedName = '', gmail = '', checking = false, nextCheck = 0, trackGeneration = 0;
  let midi, midiReady = false, midiSysex = false, midiInput = '', midiSelection = 0, midiClock = false, midiPlaying = false;
  const midiPanel = get('midi'), midiButton = get('midi-connect'), midiSelect = get('midi-input'), midiMessage = get('midi-status');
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
  function stopAndClear() {
    trackGeneration++; decoding?.terminate(); decoding = null;
    disconnectMidi();
    engine?.close();
    engine = null; style = null; loadedName = ''; get('file').value = '';
    get('sections').replaceChildren(); get('transport-status').textContent = ''; sound('Choose a style file to begin.');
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
    get('badge').textContent = open ? (grant.offline ? 'Approved · offline' : 'Approved') : status === 'pending' ? 'Pending approval' : 'Locked';
    get('play').disabled = !open || !style || Boolean(decoding);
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
      : 'Approved. Choose a style file and press Play.');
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
  function tempo(value) { if (!Number.isFinite(value)) return; value = Math.max(5, Math.min(500, value)); bpm.value = value; tempoOut.value = value.toFixed(2).replace(/\.?0+$/, ''); engine?.setTempo(value); }
  get('minus').addEventListener('click', () => tempo(Number(bpm.value) - 1));
  get('plus').addEventListener('click', () => tempo(Number(bpm.value) + 1));
  bpm.addEventListener('input', () => tempo(Number(bpm.value)));
  const timing = get('timing');
  timing?.addEventListener('change', () => engine?.setSectionTiming(Number(timing.value)));
  function renderMidi() {
    if (!midiPanel) return;
    if (midiButton) {
      midiButton.disabled = !allowed() || !style || !midiSupported || Boolean(midi && !midiReady);
      midiButton.textContent = midi ? (midiReady ? 'Disconnect keyboard' : 'Connecting…') : 'Connect keyboard';
    }
    if (midiSelect) midiSelect.hidden = !midiReady;
    if (midiMessage && !midiSupported) midiMessage.textContent = 'Use the onscreen controls here. For keyboard sync, open the site in a browser with Web MIDI support.';
    else if (midiMessage && !style) midiMessage.textContent = 'Open a style before connecting a keyboard.';
    else if (midiMessage && !midiMessage.textContent) midiMessage.textContent = 'Connect a USB MIDI keyboard and enable its MIDI clock output.';
    bpm.disabled = get('minus').disabled = get('plus').disabled = midiClock;
  }
  function stopMidiPlayback() {
    midiClock = false;
    if (midiPlaying) engine?.stop();
    midiPlaying = false;
  }
  function disconnectMidi(message = '') {
    if (!midi) return;
    const previous = midi; midi = null; midiReady = false; midiSysex = false; midiInput = ''; ++midiSelection;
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
      if (id) midiMessage.textContent = midiSysex
        ? 'Keyboard ready. Waiting for MIDI clock, Start and supported Yamaha section messages.'
        : 'Keyboard ready for MIDI clock and transport. Allow System Exclusive messages for Yamaha sections.';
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
    const armed = () => allowed() && midi === bridge && midiReady && midiInput && engine === active;
    const bridge = new window.BrowserStyleMidi({
      onInputs: inputs => { if (midi === bridge) updateMidiInputs(inputs); },
      onTempo: value => {
        if (!armed()) return;
        midiClock = true; tempo(value);
        midiMessage.textContent = 'MIDI clock · ' + value + ' BPM'; renderMidi();
      },
      onTransport: action => {
        if (!armed()) return;
        if (action === 'stop') { midiPlaying = false; active.stop(); return; }
        midiPlaying = true;
        void startAudio(active, action === 'continue');
      },
      onSection: name => { if (armed()) active.select(name); },
      onClockLost: () => {
        if (midi !== bridge || !midiInput) return;
        stopMidiPlayback(); midiMessage.textContent = 'Waiting for MIDI clock. Use Play for manual playback.'; renderMidi();
      },
    });
    midi = bridge; midiMessage.textContent = 'Allow MIDI access in your browser to connect a keyboard.'; renderMidi();
    try {
      // Start the AudioContext in the click gesture so later MIDI events can drive it.
      const [, result] = await Promise.all([active.connect(), bridge.connect({ sysex: true })]);
      if (midi !== bridge || !allowed()) return;
      midiReady = true; midiSysex = result.sysexEnabled;
      updateMidiInputs(result.inputs);
      if (result.inputs.length === 1) {
        midiSelect.value = result.inputs[0].id;
        void selectMidiInput(midiSelect.value);
      }
    } catch (error) {
      if (midi !== bridge) return;
      disconnectMidi(error?.message || 'MIDI access could not be opened. Check the browser permission and keyboard connection.'); renderMidi();
    }
  });
  midiSelect?.addEventListener('change', () => void selectMidiInput(midiSelect.value));
  const effectIds = ['volume','low','mid','high','reverb','room'];
  function effects() {
    const [v,l,m,h,r,room] = effectIds.map(id => Number(get(id).value));
    [v+'%',l+' dB',m+' dB',h+' dB',r+'%',room+'%'].forEach((value,index) => { get(effectIds[index]+'-value').value = value; });
    engine?.setVolume(v / 100); engine?.setEqualizer(l,m,h); engine?.setReverb(r / 100, room / 100);
  }
  effectIds.forEach(id => get(id).addEventListener('input', effects));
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
    const transport = get('transport-status');
    const text = (current.playing ? 'Playing' : 'Stopped') + (current.section ? ' · ' + current.section : '') + (current.pendingSection ? ' · Next: ' + current.pendingSection : '');
    if (transport.textContent === text) return;
    transport.textContent = text;
    root.querySelectorAll('[data-section]').forEach(button => button.setAttribute('aria-pressed', String(button.dataset.section === current.section)));
  }
  function loadFile(file) {
    if (!file || typeof file.arrayBuffer !== 'function' || !allowed() || !playerSupported) return false;
    stopAndClear(); const ticket = trackGeneration;
    if (file.size > 128 * 1024 * 1024) { sound('Choose a style file smaller than 128 MB.'); render(); return false; }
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
        const candidate = new window.BrowserStyleAudio({
          onState: () => { if (ticket === trackGeneration) refreshTransport(); },
          onError: err => { if (ticket === trackGeneration) sound(String(err?.message || err)); }
        });
        engine = candidate; engine.load(parsed); style = parsed; loadedName = style.name || file.name;
        engine.setAccessDeadline(deadline);
        if (timing) engine.setSectionTiming(Number(timing.value));
        tempo(style.tempo); effects(); sections(); refreshTransport();
        sound(loadedName + ' · ' + style.numerator + '/' + style.denominator + ' · ' + style.sections.length + ' audio sections');
      } catch (e) { stopAndClear(); sound(e.message); }
      render();
    }
    worker.onmessage = event => done(event.data.error, event.data.style);
    worker.onerror = () => done('Could not load the style decoder. Reload the page and try again.');
    file.arrayBuffer().then(bytes => { if (ticket === trackGeneration) worker.postMessage({bytes,name:file.name},[bytes]); }).catch(() => done('Could not read that file.'));
    return true;
  }
  get('file').addEventListener('change', () => loadFile(get('file').files?.[0]));
  async function startAudio(active, resume = false) {
    const ticket = trackGeneration; get('play').disabled = true;
    try { await active.start({ resume }); if (ticket === trackGeneration && !allowed()) active.stop(); }
    catch (error) { if (ticket === trackGeneration) sound(error.message || 'Audio could not start.'); }
    finally { render(); refreshTransport(); }
  }
  get('play').addEventListener('click', () => { if (allowed() && engine && style) void startAudio(engine); });
  get('stop').addEventListener('click', () => { midiPlaying = false; engine?.stop(); refreshTransport(); });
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
  render();
})();
