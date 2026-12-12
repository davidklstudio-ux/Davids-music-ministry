(() => {
  'use strict';
  const CONFIG = Object.freeze({
    supabaseUrl: 'https://suzkeuxivqsememebout.supabase.co',
    publishableKey: 'sb_publishable_yPav56KIrTwlzQh3Vb7RhQ_PPS1X-ao',
    api: 'https://suzkeuxivqsememebout.supabase.co/functions/v1/software-access'
  });
  const byId = id => document.getElementById(id);
  const signInForm = byId('access-signin'), accountMessage = byId('account-message'), approvalMessage = byId('approval-message');
  let session = null, records = [], busy = false, refreshing = false, generation = 0;
  const requestedId = new URL(location.href).searchParams.get('request');
  const selectedId = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(requestedId || '') ? requestedId.toLowerCase() : null;
  const client = window.supabase?.createClient(CONFIG.supabaseUrl, CONFIG.publishableKey);
  function message(el, text, kind = '') { el.textContent = text; el.className = 'message' + (kind ? ' ' + kind : ''); }
  function node(tag, className, text) { const el = document.createElement(tag); if (className) el.className = className; if (text != null) el.textContent = text; return el; }
  const friendlyError = error => error?.message || 'This action could not be completed. Please try again.';
  const accountButtons = [byId('signin-button'), byId('signup-button')];
  if (!client) {
    message(accountMessage, 'Account sign-in is unavailable. Check your connection and reload this page.', 'error');
    accountButtons.forEach(button => { button.disabled = true; });
    return;
  }
  async function api(path, options = {}) {
    if (!session?.access_token) throw new Error('Sign in to manage access requests.');
    const controller = new AbortController(), timeout = setTimeout(() => controller.abort(), 15000);
    try {
      const response = await fetch(CONFIG.api + path, {
        method: options.method || 'GET', signal: controller.signal, cache: 'no-store',
        headers: { Authorization: 'Bearer ' + session.access_token, apikey: CONFIG.publishableKey, ...(options.body ? { 'Content-Type': 'application/json' } : {}) },
        ...(options.body ? { body: JSON.stringify(options.body) } : {})
      });
      let result; try { result = await response.json(); } catch { result = {}; }
      if (!response.ok) {
        const error = new Error(result.message || (response.status === 403 ? 'Access requests can only be reviewed by the ministry owner.' : response.status === 401 ? 'Your sign-in has expired. Sign in again.' : response.status === 404 ? 'Access approvals are not connected yet. Please contact the ministry owner.' : 'The approval service is unavailable. Please try again later.'));
        error.status = response.status; throw error;
      }
      return result;
    } catch (error) {
      if (error.name === 'AbortError') throw new Error('The approval service took too long to respond. Try checking access again.', { cause: error });
      throw error;
    } finally { clearTimeout(timeout); }
  }
  function dateLabel(value) { const date = new Date(value); return Number.isNaN(date.getTime()) ? 'Date unavailable' : date.toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' }); }
  function renderRequests() {
    const list = byId('request-list'); list.replaceChildren();
    const filter = byId('request-filter').value;
    const visible = records.filter(record => filter === 'all' || record.status === filter || record.id === selectedId);
    byId('request-count').textContent = visible.length + ' account request' + (visible.length === 1 ? '' : 's');
    if (!visible.length) { list.append(node('p', 'empty-state', records.length ? 'No requests in this view.' : 'No access requests yet. Requests made from the player will appear here.')); return; }
    for (const record of visible) {
      const card = node('article', 'request-card' + (record.id === selectedId ? ' selected' : ''));
      const header = node('header'); header.append(node('h3', '', record.email || 'Ministry member'));
      const status = String(record.status || 'pending');
      header.append(node('span', 'pill status-' + (['pending','approved','denied','revoked'].includes(status) ? status : 'pending'), status[0].toUpperCase() + status.slice(1))); card.append(header);
      const details = node('p', 'request-meta');
      const platform = { android: 'Android', windows: 'Windows', web: 'Web browser' }[record.platform] || 'Player';
      details.append(document.createTextNode('Requested ' + dateLabel(record.created_at)), document.createElement('br'), document.createTextNode(platform + (record.device_name ? ' · ' + record.device_name : '')));
      details.append(document.createElement('br'), document.createTextNode('Check that the Gmail sender matches this account before approving.')); card.append(details);
      const actions = node('div', 'request-actions');
      for (const [decision, title, dangerous] of [['approved','Approve account',false],['denied','Deny request',true],['revoked','Revoke account',true]]) {
        if (decision === status || (decision === 'revoked' && status !== 'approved') || (decision === 'denied' && status === 'approved')) continue;
        const button = node('button', 'button' + (dangerous ? ' secondary danger' : ''), title);
        button.type = 'button'; button.disabled = busy; button.addEventListener('click', () => reviewDecision(record, decision)); actions.append(button);
      }
      card.append(actions); list.append(card);
      if (record.id === selectedId) requestAnimationFrame(() => card.scrollIntoView({ block: 'center', behavior: matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth' }));
    }
  }
  async function loadRequests() {
    if (refreshing || session?.user?.email?.toLowerCase() !== 'davidklstudio@gmail.com') return;
    refreshing = true; const ticket = generation; byId('refresh-requests').disabled = true;
    try {
      message(accountMessage, 'Checking owner access…');
      const result = await api('/admin/requests');
      if (ticket !== generation) return;
      if (!Array.isArray(result.requests)) throw new Error('The approval service returned an unexpected response.');
      if (selectedId && !result.requests.some(record => record.id === selectedId)) {
        const linked = await api('/admin/requests?request_id=' + encodeURIComponent(selectedId));
        if (ticket !== generation) return;
        if (Array.isArray(linked.requests)) result.requests.unshift(...linked.requests);
      }
      records = result.requests; byId('approval-panel').hidden = false;
      message(accountMessage, 'Signed in as the ministry owner. You can review requests below.', 'success'); renderRequests();
    } catch (error) {
      if (ticket !== generation) return;
      records = []; byId('approval-panel').hidden = true; message(accountMessage, friendlyError(error), error.status === 403 ? '' : 'error');
    } finally {
      refreshing = false; byId('refresh-requests').disabled = false;
      if (ticket !== generation && session) setTimeout(loadRequests, 0);
    }
  }
  async function reviewDecision(record, decision) {
    if (busy || !session) return;
    const dialog = byId('decision-dialog');
    byId('decision-title').textContent = decision === 'approved' ? 'Approve this account?' : decision === 'revoked' ? 'Revoke this account?' : 'Deny this request?';
    byId('decision-detail').textContent = (record.email || 'This member') + (decision === 'approved' ? ' can use David’s Audio Style Player after signing in on any supported device.' : decision === 'revoked' ? ' will lose access at the next connected check. An offline license can remain valid for up to 24 hours.' : ' will not receive player access.');
    byId('confirm-decision').textContent = decision === 'approved' ? 'Approve account' : decision === 'revoked' ? 'Revoke account' : 'Deny request';
    const senderCheck = byId('sender-check');
    byId('sender-check-label').hidden = decision !== 'approved';
    senderCheck.checked = false;
    byId('confirm-decision').disabled = decision === 'approved';
    senderCheck.onchange = () => { byId('confirm-decision').disabled = decision === 'approved' && !senderCheck.checked; };
    dialog.returnValue = ''; dialog.showModal();
    const choice = await new Promise(resolve => dialog.addEventListener('close', () => resolve(dialog.returnValue), { once: true }));
    if (choice !== 'confirm' || !session || (decision === 'approved' && !senderCheck.checked)) return;
    busy = true; renderRequests(); const ticket = generation;
    try {
      const result = await api('/admin/decision', { method: 'POST', body: { request_id: record.id, status: decision, expected_version: record.version } });
      if (ticket !== generation) return;
      message(approvalMessage, result.message || (decision === 'approved' ? 'Account approved. The member can check access in the player now.' : 'Access decision saved.'), 'success'); await loadRequests();
    } catch (error) {
      if (ticket !== generation) return;
      message(approvalMessage, friendlyError(error) + '\nRefresh the requests to confirm their latest state.', 'error');
    } finally { busy = false; renderRequests(); }
  }
  function setSession(next) {
    const previous = session?.user?.id + ':' + session?.user?.email; session = next;
    if (previous !== session?.user?.id + ':' + session?.user?.email) {
      generation++; records = []; byId('approval-panel').hidden = true;
    }
    signInForm.hidden = Boolean(session); byId('signed-in-actions').hidden = !session;
    byId('signed-in-email').textContent = session?.user?.email || ''; byId('account-badge').textContent = session ? 'Signed in' : 'Signed out';
    window.MinistryWebPlayer?.setAccount(next, api);
    if (!session) { message(accountMessage, 'Sign in to manage your ministry account.'); return; }
    if (session.user.email?.toLowerCase() === 'davidklstudio@gmail.com') setTimeout(loadRequests, 0);
    else message(accountMessage, 'Signed in. Check your player access below.', 'success');
  }
  signInForm.addEventListener('submit', async event => {
    event.preventDefault(); if (!signInForm.reportValidity()) return;
    const email = byId('access-email').value.trim();
    const password = byId('access-password').value;
    const creating = event.submitter?.id === 'signup-button';
    if (creating && password.length < 8) {
      message(accountMessage, 'Use a password of at least eight characters to create an account.', 'error');
      return;
    }
    accountButtons.forEach(button => { button.disabled = true; });
    try {
      message(accountMessage, creating ? 'Creating your account…' : 'Signing in…');
      const { data, error } = creating ? await client.auth.signUp({ email, password }) : await client.auth.signInWithPassword({ email, password });
      if (error) throw error;
      byId('access-password').value = '';
      if (!data.session) {
        message(accountMessage, 'Check your email to finish setting up your ministry account.');
        return;
      }
      setSession(data.session);
    } catch (error) { message(accountMessage, friendlyError(error), 'error'); }
    finally { accountButtons.forEach(button => { button.disabled = false; }); }
  });
  byId('signout-button').addEventListener('click', async () => {
    const { error } = await client.auth.signOut({ scope: 'local' });
    if (error) message(accountMessage, friendlyError(error), 'error');
    else { window.MinistryWebPlayer?.signOut(); setSession(null); }
  });
  byId('refresh-requests').addEventListener('click', loadRequests); byId('request-filter').addEventListener('change', renderRequests);
  client.auth.onAuthStateChange((event, next) => {
    if (event === 'SIGNED_OUT') window.MinistryWebPlayer?.signOut();
    setSession(next);
  });
  client.auth.getSession().then(({ data, error }) => { if (error) message(accountMessage, 'Your saved sign-in could not be restored. Please sign in again.', 'error'); else setSession(data.session); });
})();
