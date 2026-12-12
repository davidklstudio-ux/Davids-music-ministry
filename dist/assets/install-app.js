(() => {
  'use strict';
  let pendingPrompt = null;
  let prompting = false;
  const buttons = [...document.querySelectorAll('[data-install-app]')];
  const notes = [...document.querySelectorAll('[data-install-note]')];
  const setup = 'The installed app opens the David’s Music Ministry homepage. Sign in and check your player access online on each device first. With approved player access, local styles can play offline for up to 24 hours after the last access check. Downloads and other website resources need an internet connection.';
  const standalone = () => window.matchMedia('(display-mode: standalone)').matches || navigator.standalone === true;
  function update() {
    for (const button of buttons) button.hidden = standalone();
  }
  function instructions() {
    const ua = navigator.userAgent;
    if (/iPhone|iPad|iPod/i.test(ua) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1)) {
      return 'Open this website in Safari. Tap Share, then Add to Home Screen. Turn on Open as Web App if shown, then tap Add.';
    }
    if (/Android/i.test(ua)) return 'Open this website in Chrome. In the browser menu, choose Install and create shortcut, then Install. Older versions may say Add to Home screen.';
    if (/Safari/i.test(ua) && !/Chrome|Chromium|Edg/i.test(ua)) return 'In Safari on your Mac, choose File → Add to Dock.';
    return 'Open this website in Chrome or Edge and use the install icon in the address bar or the browser menu. In Chrome, look under Cast, save, and share → Install page as app.';
  }
  function showInstructions() {
    const dialog = document.createElement('dialog');
    const title = document.createElement('h2');
    const body = document.createElement('p');
    const offline = document.createElement('p');
    const close = document.createElement('button');
    title.textContent = 'Install David’s Music Ministry';
    body.textContent = instructions();
    offline.textContent = setup;
    close.type = 'button';
    close.textContent = 'Close';
    close.className = 'button secondary';
    title.id = 'website-install-title';
    dialog.setAttribute('aria-labelledby', title.id);
    dialog.style.cssText = 'max-width:30rem;width:calc(100% - 2rem);border:1px solid #685731;border-radius:1rem;padding:1.4rem;background:#14171c;color:#f2eee3;font:1rem/1.6 system-ui';
    if (typeof dialog.showModal !== 'function') { window.alert(body.textContent + '\n\n' + setup); return; }
    close.addEventListener('click', () => dialog.close());
    dialog.addEventListener('close', () => dialog.remove(), { once: true });
    dialog.append(title, body, offline, close);
    document.body.append(dialog);
    dialog.showModal();
  }
  window.addEventListener('beforeinstallprompt', event => { event.preventDefault(); pendingPrompt = event; });
  window.addEventListener('appinstalled', () => {
    pendingPrompt = null;
    for (const button of buttons) button.hidden = true;
    for (const note of notes) { note.textContent = setup; note.hidden = false; }
  });
  for (const button of buttons) button.addEventListener('click', async () => {
    if (prompting) return;
    const prompt = pendingPrompt;
    if (!prompt) { showInstructions(); return; }
    pendingPrompt = null;
    prompting = true;
    for (const installButton of buttons) installButton.disabled = true;
    try { await prompt.prompt(); } catch { showInstructions(); }
    finally {
      prompting = false;
      for (const installButton of buttons) installButton.disabled = false;
    }
  });
  update();
  if (window.isSecureContext && 'serviceWorker' in navigator) {
    navigator.serviceWorker.register('/service-worker.js', { scope: '/', updateViaCache: 'none' }).catch(() => {
      // Embedded browsers can block registration; the install button still
      // provides instructions for opening the site in a supported browser.
    });
  }
})();
