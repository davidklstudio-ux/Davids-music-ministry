(() => {
  const SUPABASE_URL = 'https://suzkeuxivqsememebout.supabase.co';
  const SUPABASE_PUBLISHABLE_KEY = 'sb_publishable_yPav56KIrTwlzQh3Vb7RhQ_PPS1X-ao';
  const client = window.supabase?.createClient(SUPABASE_URL, SUPABASE_PUBLISHABLE_KEY);
  const actions = document.querySelector('.head-actions');
  if (!client || !actions) return;

  const accountButton = document.createElement('button');
  accountButton.className = 'icon-btn';
  accountButton.id = 'authButton';
  accountButton.type = 'button';
  accountButton.setAttribute('aria-label', 'Sign in or manage account');
  accountButton.title = 'Sign in or manage account';
  accountButton.innerHTML = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" aria-hidden="true"><circle cx="12" cy="8" r="3.5"/><path d="M4.5 20a7.5 7.5 0 0 1 15 0"/></svg>';
  actions.prepend(accountButton);

  const modal = document.createElement('div');
  modal.className = 'modal';
  modal.id = 'authModal';
  modal.setAttribute('role', 'dialog');
  modal.setAttribute('aria-modal', 'true');
  modal.setAttribute('aria-labelledby', 'authTitle');
  modal.innerHTML = `
    <div class="dialog auth-dialog">
      <div class="dialog-head"><h2 id="authTitle">Your ministry account</h2><button class="close" id="closeAuth" type="button" aria-label="Close dialog"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="m6 6 12 12M18 6 6 18"/></svg></button></div>
      <div class="auth-content">
        <div class="auth-tabs" role="tablist" aria-label="Account access"><button class="auth-tab active" type="button" data-mode="signin" role="tab" aria-selected="true">Sign in</button><button class="auth-tab" type="button" data-mode="signup" role="tab" aria-selected="false">Create account</button></div>
        <form id="authForm" novalidate>
          <div class="auth-fields">
            <div class="auth-field"><label for="authEmail">Email address</label><input id="authEmail" name="email" type="email" autocomplete="email" required maxlength="254" placeholder="you@example.com"></div>
            <div class="auth-field" id="authPasswordField"><label for="authPassword">Password</label><div class="password-entry"><input id="authPassword" name="password" type="password" autocomplete="current-password" minlength="8" required placeholder="At least 8 characters"><button class="password-toggle" type="button" data-password-target="authPassword" aria-label="Show password" aria-pressed="false">Show</button></div></div>
            <div class="auth-field" id="authConfirmField" hidden><label for="authConfirm">Confirm password</label><input id="authConfirm" type="password" autocomplete="new-password" minlength="8"></div>
          </div>
          <div class="auth-aux"><button class="auth-link" id="forgotPassword" type="button">Forgot password?</button><button class="auth-link" id="backToSignIn" type="button" hidden>Back to sign in</button></div>
          <p class="auth-message" id="authMessage" role="status" aria-live="polite"></p>
          <button class="button auth-submit" id="authSubmit" type="submit">Sign in</button>
          <p class="auth-privacy">Your password is securely handled by Supabase and is never stored by this site.</p>
        </form>
        <div class="auth-account" id="authAccount" hidden></div>
      </div>
    </div>`;
  document.body.append(modal);

  const form = modal.querySelector('#authForm');
  const message = modal.querySelector('#authMessage');
  const submit = modal.querySelector('#authSubmit');
  const passwordField = modal.querySelector('#authPasswordField');
  const emailInput = modal.querySelector('#authEmail');
  const passwordInput = modal.querySelector('#authPassword');
  const confirmField = modal.querySelector('#authConfirmField');
  const confirmInput = modal.querySelector('#authConfirm');
  const forgotButton = modal.querySelector('#forgotPassword');
  const backButton = modal.querySelector('#backToSignIn');
  const closeButton = modal.querySelector('#closeAuth');
  const tabs = [...modal.querySelectorAll('.auth-tab')];
  const visitorCount = document.createElement('span');
  visitorCount.className = 'visitor-count';
  visitorCount.innerHTML = 'Signed-in visits <strong aria-live="polite">…</strong>';
  document.querySelector('.footer-bottom')?.append(visitorCount);
  const visitorValue = visitorCount.querySelector('strong');
  const account = modal.querySelector('#authAccount');
  let mode = 'signin';
  let currentUser = null;
  let busy = false;

  function setMessage(text = '', kind = '') {
    message.textContent = text;
    message.className = `auth-message${kind ? ` ${kind}` : ''}`;
  }

  async function refreshVisitCount() {
    if (!visitorValue) return;
    const { data, error } = await client.rpc('get_signed_in_visits');
    visitorValue.textContent = error ? 'Unavailable' : Number(data).toLocaleString('en-IN');
  }

  async function recordSignedInVisit() {
    if (!visitorValue) return;
    const { data, error } = await client.rpc('increment_signed_in_visits');
    visitorValue.textContent = error ? 'Unavailable' : Number(data).toLocaleString('en-IN');
  }

  refreshVisitCount();

  function setMode(nextMode) {
    mode = nextMode;
    const isAccount = nextMode === 'account';
    const isSignup = nextMode === 'signup';
    const isReset = nextMode === 'reset';
    tabs.forEach(tab => {
      tab.hidden = isAccount || isReset;
      tab.classList.toggle('active', tab.dataset.mode === nextMode);
      tab.setAttribute('aria-selected', String(tab.dataset.mode === nextMode));
    });
    passwordField.hidden = isAccount || isReset;
    passwordInput.required = !isAccount && !isReset;
    passwordInput.minLength = isSignup ? 8 : 0;
    passwordInput.autocomplete = isSignup ? 'new-password' : 'current-password';
    confirmField.hidden = !isSignup;
    confirmInput.required = isSignup;
    confirmInput.value = '';
    confirmInput.setCustomValidity('');
    forgotButton.hidden = isAccount || isReset;
    backButton.hidden = !isReset;
    account.hidden = !isAccount;
    form.hidden = isAccount;
    submit.textContent = isReset ? 'Send password reset link' : isSignup ? 'Create account' : 'Sign in';
    modal.querySelector('#authTitle').textContent = isReset ? 'Reset your password' : isAccount ? 'Your account' : 'Your ministry account';
    if (isAccount && currentUser) {
      const name = currentUser.user_metadata?.full_name || currentUser.email || 'Ministry member';
      account.innerHTML = `<div class="auth-account-profile"><strong>${escapeHtml(name)}</strong><small>${escapeHtml(currentUser.email || '')}</small></div><p class="auth-message account-message" role="status" aria-live="polite"></p><button class="button secondary auth-signout" id="signOut" type="button"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" aria-hidden="true"><path d="M10 17l5-5-5-5M15 12H3"/><path d="M12 3h7a2 2 0 0 1 2 2v14a2 2 0 0 1-2 2h-7"/></svg>Sign out</button>`;
    }
    setMessage();
  }

  function escapeHtml(value) {
    return String(value).replace(/[&<>"']/g, character => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[character]);
  }

  function openModal(nextMode = currentUser ? 'account' : 'signin') {
    if (busy) return;
    setMode(nextMode);
    modal.classList.add('open');
    document.body.style.overflow = 'hidden';
    if (nextMode === 'account') modal.querySelector('#signOut')?.focus();
    else emailInput.focus();
  }

  function closeModal(force = false) {
    if (busy && !force) return;
    modal.classList.remove('open');
    document.body.style.overflow = '';
    passwordInput.value = ''; confirmInput.value = '';
    accountButton.focus();
  }

  accountButton.addEventListener('click', () => openModal());
  closeButton.addEventListener('click', () => closeModal());
  modal.addEventListener('click', async event => {
    const button = event.target.closest('#signOut');
    if (!button) return;
    button.disabled = true;
    const { error } = await client.auth.signOut();
    if (error) {
      const accountMessage = account.querySelector('.account-message');
      accountMessage.textContent = error.message;
      accountMessage.classList.add('error');
      button.disabled = false;
      return;
    }
    currentUser = null;
    accountButton.title = 'Sign in or manage account';
    accountButton.setAttribute('aria-label', accountButton.title);
    closeModal();
  });
  document.addEventListener('keydown', event => {
    if (!modal.classList.contains('open')) return;
    if (event.key === 'Escape') { event.preventDefault(); closeModal(); return; }
    if (event.key !== 'Tab') return;
    const focusable = [...modal.querySelectorAll('button, input, a[href]')].filter(node => !node.disabled && node.getClientRects().length);
    const first = focusable[0], last = focusable[focusable.length - 1];
    if (!first) { event.preventDefault(); return; }
    if (event.shiftKey && document.activeElement === first) { event.preventDefault(); last?.focus(); }
    else if (!event.shiftKey && document.activeElement === last) { event.preventDefault(); first?.focus(); }
  });
  tabs.forEach(tab => tab.addEventListener('click', () => { if (!busy) setMode(tab.dataset.mode); }));
  forgotButton.addEventListener('click', () => {
    if (busy) return;
    passwordInput.value = '';
    setMode('reset');
    setMessage('Enter your account email. Open the link in your email to choose a new password.');
    emailInput.focus();
  });
  backButton.addEventListener('click', () => { if (!busy) setMode('signin'); });
  confirmInput.addEventListener('input', () => confirmInput.setCustomValidity(''));
  passwordInput.addEventListener('input', () => confirmInput.setCustomValidity(''));
  modal.querySelectorAll('.password-toggle').forEach(button => button.addEventListener('click', () => {
    const input = modal.querySelector(`#${button.dataset.passwordTarget}`);
    const showing = input.type === 'password';
    input.type = showing ? 'text' : 'password';
    button.textContent = showing ? 'Hide' : 'Show';
    button.setAttribute('aria-label', `${showing ? 'Hide' : 'Show'} password`);
    button.setAttribute('aria-pressed', String(showing));
  }));
  document.addEventListener('click', event => {
    const download = event.target.closest('#directory .catalog-item a:last-child, #featuredGrid .card-actions a:last-child');
    if (!download || !download.href || download.href === '#' || currentUser) return;
    event.preventDefault();
    openModal('signin');
    setMessage('Sign in to continue to the resource download.');
  });

  form.addEventListener('submit', async event => {
    event.preventDefault();
    if (busy) return;
    if (mode === 'signup') confirmInput.setCustomValidity(passwordInput.value === confirmInput.value ? '' : 'Enter the same password in both fields.');
    if (!form.reportValidity()) return;
    const email = emailInput.value.trim();
    const password = passwordInput.value;
    const submittedMode = mode;
    busy = true;
    const controls = [submit, emailInput, passwordInput, confirmInput, closeButton, forgotButton, backButton, ...tabs];
    controls.forEach(control => { control.disabled = true; });
    setMessage('Please wait…');
    try {
      if (submittedMode === 'reset') {
        const { error } = await client.auth.resetPasswordForEmail(email, { redirectTo: location.origin + '/account-recovery.html' });
        if (error) throw error;
        setMessage('If this email has an eligible account, a reset link has been requested. Check your inbox and spam folder, then open the link to create a new password.', 'success');
      } else if (submittedMode === 'signup') {
        const { data, error } = await client.auth.signUp({
          email,
          password,
          options: { emailRedirectTo: `${location.origin}${location.pathname}` }
        });
        if (error) throw error;
        if (data.session) {
          currentUser = data.user;
          await recordSignedInVisit();
          passwordInput.value = ''; confirmInput.value = '';
          closeModal(true);
        } else {
          setMode('signin');
          setMessage('Account created. Check your email if confirmation is required, then sign in.', 'success');
        }
      } else {
        const { data, error } = await client.auth.signInWithPassword({ email, password });
        if (error) throw error;
        currentUser = data.user;
        await recordSignedInVisit();
        passwordInput.value = '';
        closeModal(true);
      }
    } catch (error) {
      setMessage(error.message || 'Something went wrong. Please try again.', 'error');
    } finally {
      busy = false;
      controls.forEach(control => { control.disabled = false; });
    }
  });

  client.auth.onAuthStateChange((event, session) => {
    if (event === 'SIGNED_OUT') {
      try { localStorage.removeItem('dmm-web-offline-lease'); } catch {}
    }
    currentUser = session?.user || null;
    accountButton.title = currentUser ? `Signed in: ${currentUser.email}` : 'Sign in or manage account';
    accountButton.setAttribute('aria-label', accountButton.title);
  });

  client.auth.getSession().then(({ data }) => {
    currentUser = data.session?.user || null;
    if (currentUser) {
      accountButton.title = `Signed in: ${currentUser.email}`;
      accountButton.setAttribute('aria-label', accountButton.title);
    }
  });
})();
