(() => {
  'use strict';
  const byId = id => document.getElementById(id);
  const requestForm = byId('recovery-request');
  const resetForm = byId('recovery-reset');
  const message = byId('recovery-message');
  if (!requestForm || !resetForm || !message) return;
  const email = byId('recovery-email'), send = byId('recovery-send');
  const password = byId('recovery-password'), confirm = byId('recovery-confirm'), save = byId('recovery-save');
  const account = byId('recovery-account');
  const storageKey = 'dmm-password-recovery';
  const parameters = new URLSearchParams(location.hash.slice(1));
  const linkError = parameters.get('error');
  let session = null, grant = null, busy = false, version = 0;

  function show(text, error = false) {
    message.textContent = text;
    message.className = error ? 'message error' : 'message';
  }
  function storedGrant() {
    try { return JSON.parse(sessionStorage.getItem(storageKey)); } catch { return null; }
  }
  function remember(value) {
    try {
      if (value) sessionStorage.setItem(storageKey, JSON.stringify(value));
      else sessionStorage.removeItem(storageKey);
    } catch {}
  }
  function authorized() {
    return grant && session?.user?.id === grant.userId && Date.now() < grant.expiresAt;
  }
  function render() {
    const ready = Boolean(authorized());
    resetForm.hidden = !ready;
    requestForm.hidden = ready;
    account.textContent = ready ? session.user.email || '' : '';
    [send, email, save, password, confirm].forEach(control => { control.disabled = busy; });
  }
  const client = window.supabase?.createClient(
    'https://suzkeuxivqsememebout.supabase.co',
    'sb_publishable_yPav56KIrTwlzQh3Vb7RhQ_PPS1X-ao'
  );
  if (!client) {
    show('Password recovery could not load. Check your connection and reload this page.', true);
    send.disabled = true;
    return;
  }
  function setSession(event, next) {
    version++;
    session = next;
    if (event === 'PASSWORD_RECOVERY' && next?.user?.id && Number.isFinite(next.expires_at)) {
      grant = { userId: next.user.id, expiresAt: Math.min(next.expires_at * 1000, Date.now() + 10 * 60 * 1000) };
      remember(grant);
      history.replaceState(null, '', location.pathname);
      show('Your reset link is verified. Create and confirm your new password.');
    } else {
      grant = linkError ? null : storedGrant();
      if (!authorized()) { grant = null; remember(null); }
    }
    if (event === 'SIGNED_OUT') {
      grant = null; remember(null);
      password.value = ''; confirm.value = '';
    }
    render();
  }
  if (linkError) {
    remember(null);
    history.replaceState(null, '', location.pathname);
    show('This reset link is invalid or has expired. Request a new link below.', true);
  }
  client.auth.onAuthStateChange(setSession);
  client.auth.getSession().then(({ data, error }) => {
    if (error) {
      session = null; grant = null; remember(null); render();
      show('Your reset link could not be verified. Request a new link below.', true);
    } else {
      // INITIAL_SESSION can arrive after PASSWORD_RECOVERY on a restored page.
      if (!session) setSession('INITIAL_SESSION', data.session);
    }
  });
  requestForm.addEventListener('submit', async event => {
    event.preventDefault();
    if (busy || !requestForm.reportValidity()) return;
    busy = true; render(); show('Requesting a reset link…');
    try {
      const { error } = await client.auth.resetPasswordForEmail(email.value.trim(), { redirectTo: location.origin + '/account-recovery.html' });
      if (error) throw error;
      show('If this email has an eligible account, a reset link has been requested. Check your inbox and spam folder, then open the link to create a new password.');
    } catch (error) {
      show(error.message || 'A reset link could not be sent. Try again or contact the ministry owner.', true);
    } finally { busy = false; render(); }
  });
  password.addEventListener('input', () => confirm.setCustomValidity(''));
  confirm.addEventListener('input', () => confirm.setCustomValidity(''));
  resetForm.addEventListener('submit', async event => {
    event.preventDefault();
    if (busy) return;
    confirm.setCustomValidity(password.value === confirm.value ? '' : 'Enter the same password in both fields.');
    if (!resetForm.reportValidity()) return;
    if (password.value.length < 8) { show('Use a password of at least eight characters.', true); return; }
    if (!authorized()) {
      grant = null; remember(null); render();
      show('Your reset session has expired. Request a new link.', true);
      return;
    }
    const userId = grant.userId, ticket = version;
    busy = true; render(); show('Updating your password…');
    try {
      const { data: verified, error: verificationError } = await client.auth.getUser();
      if (verificationError || verified?.user?.id !== userId || ticket !== version || !authorized()) {
        throw new Error('Your reset session has expired or changed. Open a new password reset link.');
      }
      const { data, error } = await client.auth.updateUser({ password: password.value });
      if (error) throw error;
      if (data?.user?.id !== userId) throw new Error('The password update could not be confirmed. Request a new reset link.');
      grant = null; remember(null);
      password.value = ''; confirm.value = '';
      try { localStorage.removeItem('dmm-web-offline-lease'); } catch {}
      const { error: signOutError } = await client.auth.signOut({ scope: 'local' });
      session = null;
      show(signOutError
        ? 'Your password was updated. Close this page and sign in again with your new password.'
        : 'Your password was updated. You can sign in again with your new password.');
    } catch (error) {
      show(error.message || 'Your password could not be updated. Please try again.', true);
    } finally { busy = false; render(); }
  });
  render();
})();
