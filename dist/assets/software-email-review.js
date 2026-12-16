(() => {
  'use strict';
  const api = 'https://suzkeuxivqsememebout.supabase.co/functions/v1/software-access';
  const byId = id => document.getElementById('email-review-' + id);
  const message = byId('message');
  const approve = byId('approve'), deny = byId('deny'), identity = byId('identity');
  let token = new URLSearchParams(location.hash.slice(1)).get('token');
  history.replaceState(null, '', location.pathname);
  let pending = false, valid = false;
  function report(text, error = false) {
    message.textContent = text;
    message.className = 'message' + (error ? ' error' : '');
  }
  function controls() {
    approve.disabled = pending || !valid || !identity.checked;
    deny.disabled = pending || !valid;
    identity.disabled = pending || !valid;
  }
  async function request(path, body) {
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 15000);
    try {
      const response = await fetch(api + path, {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        cache: 'no-store', credentials: 'omit', referrerPolicy: 'no-referrer',
        body: JSON.stringify(body), signal: controller.signal
      });
      let result;
      try { result = await response.json(); } catch { result = {}; }
      if (!response.ok) {
        const error = new Error(result.message || 'This email review could not be completed. Open the latest email and try again.');
        error.status = response.status;
        throw error;
      }
      return result;
    } catch (error) {
      if (error.name === 'AbortError') throw new Error('The review service took too long to respond. Try again to confirm the saved decision.');
      throw error;
    } finally { clearTimeout(timeout); }
  }
  async function load() {
    if (!/^[0-9a-f]{64}$/.test(token || '')) {
      token = null;
      report('Open the private review link from the ministry owner’s access-request email.', true);
      controls();
      return;
    }
    pending = true; controls();
    try {
      const result = await request('/email-review', { token });
      if (!result.request?.email || !result.expires_at) throw new Error('The review service returned incomplete request details.');
      byId('email').textContent = result.request.email;
      byId('device').textContent = result.request.device_name || result.request.platform || 'Website player';
      byId('created').textContent = new Date(result.request.created_at).toLocaleString();
      byId('expiry').textContent = 'This review link expires ' + new Date(result.expires_at).toLocaleString() + '.';
      byId('details').hidden = false;
      valid = true;
      report('Review the account email, then choose Approve or Deny.');
    } catch (error) {
      valid = false;
      report(error.message || 'This private review link is unavailable.', true);
    } finally { pending = false; controls(); }
  }
  async function decide(status) {
    if (!valid || pending || (status === 'approved' && !identity.checked)) return;
    pending = true; controls();
    report('Saving your access decision…');
    try {
      const result = await request('/email-decision', { token, status });
      if (result.status !== status) throw new Error('The decision could not be confirmed. Open the latest review email to check the request.');
      valid = false; token = null; byId('details').hidden = true;
      report(result.message || (result.status === 'approved' ? 'Account approved. The member can check access and open the player.' : 'Request denied.'));
    } catch (error) {
      if (error.status === 410) valid = false;
      report(error.message || 'The decision could not be confirmed. Try again.', true);
    } finally { pending = false; controls(); }
  }
  approve.addEventListener('click', () => void decide('approved'));
  deny.addEventListener('click', () => void decide('denied'));
  identity.addEventListener('change', controls);
  void load();
})();
