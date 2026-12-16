export const ISSUER = 'https://suzkeuxivqsememebout.supabase.co/functions/v1/software-access';
export const WEBSITE = 'https://david-music-ministry-gospel.davidklstudio5.chatgpt.site';
export const VERCEL_WEBSITE = 'https://davids-music-ministry-phi.vercel.app';
export const AUDIENCE = 'dmm-aus-player';
export const KEY_ID = 'dmm-player-2026-11';
export const LEASE_SECONDS = 86400;
export const EMAIL_REVIEW_SECONDS = 86400;
export const OWNER_EMAIL = 'davidklstudio@gmail.com';
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const DEVICE = /^[0-9a-f]{32,64}$/;
const STATUS = new Set(['pending', 'approved', 'denied', 'revoked']);
const encoder = new TextEncoder();
const EMAIL_TOKEN = /^[0-9a-f]{64}$/;

export class AccessError extends Error {
  constructor(status, code, message) { super(message); this.status = status; this.code = code; }
}
const fail = (status, code, message) => { throw new AccessError(status, code, message); };

export function base64url(bytes) {
  let binary = '';
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

export async function hashEmailToken(token, webcrypto = globalThis.crypto) {
  if (typeof token !== 'string' || !EMAIL_TOKEN.test(token)) fail(400, 'invalid_email_token', 'This email approval link is invalid.');
  const hash = await webcrypto.subtle.digest('SHA-256', encoder.encode(token));
  return [...new Uint8Array(hash)].map(byte => byte.toString(16).padStart(2, '0')).join('');
}

function requesterDetails(value) {
  if (value === undefined) return {};
  if (!value || typeof value !== 'object' || Array.isArray(value) || Object.keys(value).some(key => !['name', 'keyboard_model', 'message'].includes(key))) {
    fail(400, 'invalid_requester_details', 'Use valid details for your access request.');
  }
  const result = {};
  for (const [key, limit] of [['name', 100], ['keyboard_model', 100], ['message', 500]]) {
    if (value[key] === undefined) continue;
    if (typeof value[key] !== 'string') fail(400, 'invalid_requester_details', 'Use valid details for your access request.');
    const text = value[key].trim();
    if ([...text].length > limit || /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/.test(text) || (key !== 'message' && /[\r\n\t]/.test(text))) {
      fail(400, 'invalid_requester_details', 'Use valid details for your access request.');
    }
    if (text) result[key] = text;
  }
  return result;
}

export function createLicenseSigner(privateJwk, webcrypto = globalThis.crypto) {
  let imported;
  return async (user, deviceId, nowSeconds) => {
    if (!privateJwk) fail(503, 'activation_unavailable', 'Approval is saved, but activation is temporarily unavailable. Try again later.');
    if (!imported) imported = (async () => {
      let jwk;
      try { jwk = JSON.parse(privateJwk); } catch { throw new Error('Invalid signing configuration'); }
      if (jwk.kty !== 'RSA' || !jwk.n || !jwk.e || !jwk.d || (jwk.alg && jwk.alg !== 'RS256')) throw new Error('Invalid signing configuration');
      return webcrypto.subtle.importKey('jwk', jwk, { name: 'RSASSA-PKCS1-v1_5', hash: 'SHA-256' }, false, ['sign']);
    })();
    const header = base64url(encoder.encode(JSON.stringify({ alg: 'RS256', typ: 'JWT', kid: KEY_ID })));
    const payload = base64url(encoder.encode(JSON.stringify({
      iss: ISSUER, aud: AUDIENCE, sub: user.id, email: user.email, device_id: deviceId,
      iat: nowSeconds, nbf: nowSeconds, exp: nowSeconds + LEASE_SECONDS, jti: webcrypto.randomUUID(),
    })));
    const input = `${header}.${payload}`;
    const signature = await webcrypto.subtle.sign('RSASSA-PKCS1-v1_5', await imported, encoder.encode(input));
    return `${input}.${base64url(new Uint8Array(signature))}`;
  };
}

function originAllowed(origin, options) {
  if (!origin) return true; // Native callers still require a valid Supabase session.
  if (options.allowedOrigins.includes(origin)) return true;
  if (!options.allowLocalhost) return false;
  try {
    const value = new URL(origin);
    return value.origin === origin && value.protocol === 'http:' && ['localhost', '127.0.0.1'].includes(value.hostname);
  } catch { return false; }
}

function responseHeaders(origin, allowed) {
  const headers = { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store', Pragma: 'no-cache', 'X-Content-Type-Options': 'nosniff', Vary: 'Origin' };
  if (origin && allowed) Object.assign(headers, {
    'Access-Control-Allow-Origin': origin, 'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
    'Access-Control-Allow-Headers': 'authorization, apikey, content-type, x-client-info', 'Access-Control-Max-Age': '600',
  });
  return headers;
}

async function readJson(request, allowedKeys) {
  if (!/^application\/json(?:\s*;|$)/i.test(request.headers.get('content-type') || '')) fail(415, 'json_required', 'Send a JSON request.');
  const declared = Number(request.headers.get('content-length') || 0);
  if (!Number.isFinite(declared) || declared < 0 || declared > 8192) fail(413, 'request_too_large', 'The request is too large.');
  const reader = request.body?.getReader();
  if (!reader) fail(400, 'invalid_json', 'A JSON object is required.');
  const chunks = []; let total = 0;
  try {
    while (true) {
      const { done, value } = await reader.read(); if (done) break;
      total += value.byteLength;
      if (total > 8192) { await reader.cancel(); fail(413, 'request_too_large', 'The request is too large.'); }
      chunks.push(value);
    }
  } finally { reader.releaseLock(); }
  const all = new Uint8Array(total); let offset = 0;
  for (const chunk of chunks) { all.set(chunk, offset); offset += chunk.byteLength; }
  let body;
  try { body = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(all)); } catch { fail(400, 'invalid_json', 'A valid JSON object is required.'); }
  if (!body || Array.isArray(body) || typeof body !== 'object' || Object.keys(body).some(key => !allowedKeys.includes(key))) fail(400, 'invalid_fields', 'The request contains invalid fields.');
  return body;
}

function readDevice(value) {
  if (typeof value !== 'string' || !DEVICE.test(value)) fail(400, 'invalid_device', 'The device identifier is invalid.');
  return value;
}
function singleQuery(search, allowed) {
  const seen = new Set();
  for (const [key] of search) {
    if (!allowed.includes(key) || seen.has(key)) fail(400, 'invalid_query', 'The query is invalid.');
    seen.add(key);
  }
}
function safeRecord(record) {
  return {
    id: record.id, user_id: record.user_id, email: record.email, device_id: record.device_id,
    platform: record.platform, device_name: record.device_name, status: record.status, version: record.version,
    created_at: record.created_at, updated_at: record.updated_at, decided_at: record.decided_at,
    notification_status: record.notification_status, notification_sent_at: record.notification_sent_at,
  };
}
function statusMessage(status) {
  return {
    not_requested: 'Request approval to use this player.',
    pending: 'Your request is waiting for approval from David’s Music Ministry.',
    approved: 'Your player access is approved.',
    denied: 'This request was not approved. Contact David’s Music Ministry for help.',
    revoked: 'Access has been revoked. Contact David’s Music Ministry for help.',
  }[status];
}

async function requestNotification(row, deps, config, profile) {
  if (row.status !== 'pending') return row.notification_status;
  const claimed = await deps.db.claimNotification(row.id);
  if (!claimed) return (await deps.db.findRequest(row.user_id, row.email))?.notification_status || row.notification_status;
  let outcome;
  if (!config.mailConfigured) outcome = { status: 'not_configured' };
  else {
    let tokenHash;
    try {
      if (!UUID.test(config.adminUserId)) throw new Error('Owner unavailable');
      const rawToken = [...globalThis.crypto.getRandomValues(new Uint8Array(32))].map(byte => byte.toString(16).padStart(2, '0')).join('');
      tokenHash = await hashEmailToken(rawToken);
      const expiresAt = new Date(deps.now() + EMAIL_REVIEW_SECONDS * 1000).toISOString();
      const issued = await deps.db.issueEmailToken({ requestId: row.id, expectedVersion: claimed.version,
        ownerId: config.adminUserId, tokenHash, expiresAt });
      if (!issued) throw new Error('Request changed');
      const reviewUrl = new URL('/software-email-review.html', VERCEL_WEBSITE);
      reviewUrl.hash = 'token=' + rawToken;
      outcome = await deps.sendNotification({ request: { ...safeRecord(claimed), requester_details: profile }, reviewUrl: reviewUrl.href,
        idempotencyKey: `software-access-${row.id}-${claimed.notification_claim}` });
      if (!outcome || outcome.status !== 'sent' || typeof outcome.providerId !== 'string') outcome = { status: 'failed' };
    } catch { outcome = { status: 'failed' }; }
    if (outcome.status !== 'sent' && tokenHash) {
      try { await deps.db.revokeEmailToken(row.id, tokenHash); } catch (error) { deps.logError?.(error); }
    }
  }
  await deps.db.finishNotification(row.id, claimed.notification_claim, outcome.status, outcome.providerId || null);
  return outcome.status;
}

/** This URL opens a draft; it never sends an email or approves a request. */
export function gmailRequestDetails(row, config = {}) {
  const review = new URL('/software-access.html', config.website || WEBSITE);
  review.searchParams.set('request', row.id);
  const gmail = new URL('https://mail.google.com/mail/');
  gmail.searchParams.set('view', 'cm'); gmail.searchParams.set('fs', '1');
  gmail.searchParams.set('to', OWNER_EMAIL);
  gmail.searchParams.set('authuser', row.email);
  gmail.searchParams.set('su', 'David’s Audio Style Player — access request');
  gmail.searchParams.set('body', [
    'Hello David’s Music Ministry,', '',
    'Please approve my ministry account to use David’s Audio Style Player.',
    `Account email: ${row.email}`, `First device: ${row.device_name} (${row.platform})`, '',
    `Review my request: ${review.href}`, '',
    'One approval applies across devices signed in to this ministry account.',
    'Opening the review link does not grant access; the ministry owner must sign in and approve it.',
  ].join('\n'));
  return { review_url: review.href, approval_email: OWNER_EMAIL, gmail_compose_url: gmail.href };
}

async function licenseBody(row, user, deviceId, deps) {
  let license;
  try { license = await deps.signLicense(user, deviceId, Math.floor(deps.now() / 1000)); }
  catch (error) {
    if (error instanceof AccessError && error.code === 'activation_unavailable') throw error;
    throw new Error('License signing failed');
  }
  if (typeof license !== 'string' || !license) throw new Error('License signing failed');
  return { license, expires_in: LEASE_SECONDS };
}
/** Dependencies are explicit so tests exercise authorization without real credentials or email. */
export function createSoftwareAccessHandler(deps, options = {}) {
  const config = {
    adminUserId: options.adminUserId || '', adminEmail: options.adminEmail || OWNER_EMAIL, mailConfigured: Boolean(options.mailConfigured),
    website: options.website || WEBSITE, allowedOrigins: options.allowedOrigins || [WEBSITE, VERCEL_WEBSITE],
    allowLocalhost: Boolean(options.allowLocalhost),
  };
  return async request => {
    const origin = request.headers.get('origin');
    const allowed = originAllowed(origin, config);
    const headers = responseHeaders(origin, allowed);
    const json = (status, body, extra = {}) => new Response(JSON.stringify(body), { status, headers: { ...headers, ...extra } });
    try {
      if (!allowed) fail(403, 'origin_denied', 'This website origin is not allowed.');
      if (request.method === 'OPTIONS') return new Response(null, { status: 204, headers });
      if (!['GET', 'POST'].includes(request.method)) return json(405, { error: 'method_not_allowed', message: 'Use GET or POST.' }, { Allow: 'GET, POST, OPTIONS' });
      const url = new URL(request.url);
      const route = url.pathname.replace(/^\/(?:functions\/v1\/)?software-access(?=\/|$)/, '') || '/';
      if (route === '/health' && request.method === 'GET') {
        const configuration = await deps.health();
        return json(200, { service: 'software-access', version: '3', approval_scope: 'account', mail_mode: config.mailConfigured ? 'automatic' : 'gmail_compose', configuration,
          ready: Boolean(configuration.auth_configured && configuration.database_ready && configuration.signing_configured && configuration.owner_configured),
          mail_ready: Boolean(configuration.mail_configured) });
      }
      if (['/email-review', '/email-decision'].includes(route)) {
        if (request.method !== 'POST') return json(405, { error: 'method_not_allowed', message: 'Use the confirmation page opened by the owner email.' }, { Allow: 'POST, OPTIONS' });
        singleQuery(url.searchParams, []);
        if (!config.mailConfigured || !UUID.test(config.adminUserId)) fail(503, 'email_review_unavailable', 'Email approval is unavailable. Contact the ministry owner.');
        const body = await readJson(request, route === '/email-review' ? ['token'] : ['token', 'status']);
        const tokenHash = await hashEmailToken(body.token);
        if (route === '/email-review') {
          const review = await deps.db.reviewEmailToken(tokenHash, config.adminUserId);
          if (!review) fail(410, 'email_review_expired', 'This approval link expired or the request has already changed.');
          return json(200, review);
        }
        if (!['approved', 'denied'].includes(body.status)) fail(400, 'invalid_decision', 'Choose approve or deny.');
        const row = await deps.db.decideEmailToken({ tokenHash, ownerId: config.adminUserId, status: body.status });
        return json(200, { status: row.status, message: row.status === 'approved' ? 'Account approved. This member can now check player access.' : 'The access request was denied.' });
      }
      const match = /^Bearer ([A-Za-z0-9._~-]{16,8192})$/.exec(request.headers.get('authorization') || '');
      if (!match) fail(401, 'sign_in_required', 'Sign in to your ministry account.');
      let user;
      try { user = await deps.getUser(match[1]); }
      catch (error) {
        if (error instanceof AccessError) throw error;
        fail(503, 'auth_unavailable', 'Sign-in checking is temporarily unavailable. Try again later.');
      }
      if (!user || !UUID.test(user.id || '') || typeof user.email !== 'string' || user.email.length > 254 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(user.email.trim())) fail(401, 'invalid_session', 'Your session has expired. Sign in again.');
      if (!user.email_confirmed_at || !Number.isFinite(Date.parse(user.email_confirmed_at))) fail(403, 'email_not_verified', 'Verify your email address before requesting access.');
      user = { ...user, email: user.email.trim().toLowerCase() };
      if (route === '/request' && request.method === 'POST') {
        singleQuery(url.searchParams, []);
        const body = await readJson(request, ['device_id', 'platform', 'device_name', 'requester_details']);
        const profile = requesterDetails(body.requester_details);
        const deviceId = readDevice(body.device_id);
        if (!['windows', 'android', 'web'].includes(body.platform)) fail(400, 'invalid_platform', 'Choose a supported player platform.');
        const name = typeof body.device_name === 'string' ? body.device_name.trim() : '';
        if (!name || [...name].length > 80 || /[\u0000-\u001f\u007f]/.test(name)) fail(400, 'invalid_device_name', 'Use a device name of 1 to 80 characters.');
        const row = await deps.db.requestAccount({ userId: user.id, email: user.email, deviceId, platform: body.platform, deviceName: name });
        const reviewConfig = { ...config, website: config.allowedOrigins.includes(origin) ? origin : config.website };
        const notificationStatus = await requestNotification(row, deps, reviewConfig, profile);
        const reply = { request_id: row.id, status: row.status, version: row.version,
          approval_scope: 'account', notification_status: notificationStatus, message: statusMessage(row.status) };
        if (row.status === 'pending') {
          Object.assign(reply, gmailRequestDetails(row, reviewConfig));
          reply.message = notificationStatus === 'sent'
            ? 'Request saved. An approval notification was sent to the ministry owner.'
            : 'Request saved. Open Gmail and send your request to the ministry owner.';
        }
        if (row.status === 'approved') Object.assign(reply, await licenseBody(row, user, deviceId, deps));
        return json(200, reply);
      }
      if (route === '/status' && request.method === 'GET') {
        singleQuery(url.searchParams, ['device_id']);
        const deviceId = readDevice(url.searchParams.get('device_id'));
        const row = await deps.db.findRequest(user.id, user.email);
        if (!row) return json(200, { status: 'not_requested', license: null, message: statusMessage('not_requested') });
        if (!STATUS.has(row.status)) throw new Error('Invalid stored status');
        if (row.status !== 'approved') return json(200, { request_id: row.id, status: row.status, license: null, message: statusMessage(row.status) });
        return json(200, { request_id: row.id, status: 'approved', approval_scope: 'account',
          ...await licenseBody(row, user, deviceId, deps), message: statusMessage('approved') });
      }
      if (route.startsWith('/admin/')) {
        if (!UUID.test(config.adminUserId)) fail(503, 'owner_setup_required', 'Owner approval has not been configured yet.');
        if (user.id !== config.adminUserId || user.email !== config.adminEmail.toLowerCase()) fail(403, 'owner_only', 'Only the ministry owner can review requests.');
        if (route === '/admin/requests' && request.method === 'GET') {
          singleQuery(url.searchParams, ['limit', 'request_id']);
          const limitText = url.searchParams.get('limit') || '100';
          if (!/^[0-9]{1,3}$/.test(limitText)) fail(400, 'invalid_limit', 'The request limit is invalid.');
          const limit = Number(limitText);
          if (limit < 1 || limit > 100) fail(400, 'invalid_limit', 'The request limit must be 1 to 100.');
          const requestId = url.searchParams.get('request_id');
          if (requestId && !UUID.test(requestId)) fail(400, 'invalid_request_id', 'The request identifier is invalid.');
          const rows = await deps.db.listRequests({ limit: limit + 1, requestId });
          return json(200, { requests: rows.slice(0, limit).map(safeRecord), has_more: rows.length > limit });
        }
        if (route === '/admin/decision' && request.method === 'POST') {
          singleQuery(url.searchParams, []);
          const body = await readJson(request, ['request_id', 'status', 'expected_version']);
          if (typeof body.request_id !== 'string' || !UUID.test(body.request_id)) fail(400, 'invalid_request_id', 'The request identifier is invalid.');
          if (!['approved', 'denied', 'revoked'].includes(body.status)) fail(400, 'invalid_decision', 'Choose approve, deny or revoke.');
          if (!Number.isInteger(body.expected_version) || body.expected_version < 1 || body.expected_version > 2147483646) fail(400, 'invalid_version', 'Refresh the request before deciding.');
          const row = await deps.db.decide({ requestId: body.request_id, actorId: user.id, status: body.status, expectedVersion: body.expected_version });
          return json(200, { request: safeRecord(row), message: `Access ${body.status}.` });
        }
      }
      if (['/request', '/status', '/admin/requests', '/admin/decision'].includes(route)) return json(405, { error: 'method_not_allowed', message: 'This endpoint does not accept that method.' });
      return json(404, { error: 'not_found', message: 'Endpoint not found.' });
    } catch (error) {
      if (error instanceof AccessError) {
        const extra = error.status === 429 ? { 'Retry-After': '900' } : {};
        return json(error.status, { error: error.code, message: error.message, ...(error.code === 'activation_unavailable' ? { status: 'approved', license: null } : {}) }, extra);
      }
      deps.logError?.(error);
      return json(503, { error: 'service_unavailable', message: 'Access checking is temporarily unavailable. Try again later.' });
    }
  };
}
