import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { webcrypto } from 'node:crypto';
import { AccessError, AUDIENCE, ISSUER, KEY_ID, LEASE_SECONDS, WEBSITE, VERCEL_WEBSITE, OWNER_EMAIL, createLicenseSigner, createSoftwareAccessHandler, hashEmailToken } from '../functions/software-access/logic.mjs';
import { resolveRuntimeConfig, runtimeReadiness } from '../functions/software-access/runtime-config.mjs';

const OWNER = '11111111-1111-4111-8111-111111111111';
const MEMBER = '22222222-2222-4222-8222-222222222222';
const OTHER = '33333333-3333-4333-8333-333333333333';
const DEVICE = 'a'.repeat(32);
const TOKEN = 'valid_session_token_12345';
const time = Date.parse('2026-11-01T12:00:00Z');
const user = id => ({ id, email: id === OWNER ? 'davidklstudio@gmail.com' : 'member@example.com', email_confirmed_at: '2026-10-01T00:00:00Z' });
const payload = { device_id: DEVICE, platform: 'windows', device_name: 'Music PC' };

function setup(options = {}) {
  let clock = time, identity = user(MEMBER), mails = 0, decisions = 0;
  const records = new Map(), emailTokens = new Map(), delivered = [];
  const db = {
    async requestAccount(value) {
      const key = `${value.userId}:${value.email}`;
      if (!records.has(key)) records.set(key, { id: webcrypto.randomUUID(), user_id: value.userId, email: value.email,
        device_id: value.deviceId, platform: value.platform, device_name: value.deviceName, status: 'pending', version: 1,
        notification_status: 'not_sent', created_at: new Date(clock).toISOString(), updated_at: new Date(clock).toISOString() });
      return records.get(key);
    },
    async findRequest(uid, email) { return records.get(`${uid}:${email}`) || null; },
    async claimNotification(id) {
      const row = [...records.values()].find(value => value.id === id);
      if (row.notification_sent_at && clock - Date.parse(row.notification_sent_at) < 86400000) return null;
      if (row.notification_attempted_at && clock - Date.parse(row.notification_attempted_at) < 900000) return null;
      Object.assign(row, { notification_status: 'sending', notification_claim: webcrypto.randomUUID(), notification_attempted_at: new Date(clock).toISOString() });
      return row;
    },
    async finishNotification(id, claim, status, providerId) {
      const row = [...records.values()].find(value => value.id === id);
      assert.equal(row.notification_claim, claim);
      row.notification_status = status; row.notification_provider_id = providerId;
      if (status === 'sent') row.notification_sent_at = new Date(clock).toISOString();
      row.notification_claim = null;
    },
    async listRequests({ limit, requestId }) { return [...records.values()].filter(row => !requestId || row.id === requestId).slice(0, limit); },
    async decide(value) {
      const row = [...records.values()].find(item => item.id === value.requestId);
      if (!row) throw new AccessError(404, 'request_not_found', 'Not found');
      if (row.version === value.expectedVersion + 1 && row.status === value.status && row.decided_by === value.actorId) return row;
      if (row.version !== value.expectedVersion) throw new AccessError(409, 'version_conflict', 'Refresh');
      if (row.status !== value.status) { row.status = value.status; row.version++; row.decided_by = value.actorId; decisions++; }
      return row;
    },
    async issueEmailToken(value) {
      const row = [...records.values()].find(item => item.id === value.requestId);
      if (!row || row.status !== 'pending' || row.version !== value.expectedVersion) return false;
      for (const [hash, token] of emailTokens) if (token.requestId === value.requestId) emailTokens.delete(hash);
      emailTokens.set(value.tokenHash, value);
      return true;
    },
    async reviewEmailToken(hash, ownerId) {
      const token = emailTokens.get(hash);
      const row = token && [...records.values()].find(item => item.id === token.requestId);
      if (!token || token.ownerId !== ownerId || Date.parse(token.expiresAt) <= clock || !row || row.status !== 'pending' || row.version !== token.expectedVersion) return null;
      return { request: { email: row.email, platform: row.platform, device_name: row.device_name, created_at: row.created_at }, expires_at: token.expiresAt };
    },
    async decideEmailToken(value) {
      const review = await db.reviewEmailToken(value.tokenHash, value.ownerId);
      if (!review) throw new AccessError(410, 'email_review_expired', 'Link expired or changed');
      const token = emailTokens.get(value.tokenHash);
      const row = await db.decide({ requestId: token.requestId, actorId: value.ownerId, status: value.status, expectedVersion: token.expectedVersion });
      emailTokens.delete(value.tokenHash);
      return row;
    },
    async revokeEmailToken(requestId, hash) {
      if (emailTokens.get(hash)?.requestId === requestId) emailTokens.delete(hash);
    },
  };
  const deps = { db, now: () => clock, getUser: async token => token === TOKEN ? identity : null,
    signLicense: options.signLicense || (async () => 'signed.test.license'),
    health: async () => ({ auth_configured: true, database_ready: true, signing_configured: true, owner_configured: true, mail_configured: true }),
    async sendNotification(value) { mails++; delivered.push(value); assert.equal(new URL(value.reviewUrl).origin, VERCEL_WEBSITE); assert.ok(!value.reviewUrl.includes(TOKEN));
      if (options.mailFails) throw new Error('Provider failed'); return { status: 'sent', providerId: 'provider-test-id' }; },
  };
  const handler = createSoftwareAccessHandler(deps, { adminUserId: OWNER, mailConfigured: true, ...options });
  const call = async (path, method = 'GET', body, extra = {}) => {
    const headers = { Authorization: `Bearer ${TOKEN}`, ...extra };
    if (body !== undefined) headers['Content-Type'] = 'application/json';
    const response = await handler(new Request(`${ISSUER}${path}`, { method, headers, ...(body === undefined ? {} : { body: JSON.stringify(body) }) }));
    return { response, body: response.status === 204 ? null : await response.json() };
  };
  return { deps, handler, call, records, emailTokens, delivered, setUser: value => { identity = value; }, advance: value => { clock += value; },
    get mails() { return mails; }, get decisions() { return decisions; } };
}

test('public health exposes readiness flags without requiring identity', async () => {
  const s = setup(); const result = await s.call('/health', 'GET', undefined, { Authorization: '' });
  assert.equal(result.response.status, 200); assert.equal(result.body.service, 'software-access'); assert.equal(result.body.ready, true);
  assert.equal(result.body.mail_ready, true); assert.equal(result.body.version, '3'); assert.equal(result.body.approval_scope, 'account'); assert.ok(!JSON.stringify(result.body).includes('member@'));
});
test('all data endpoints require an authenticated, confirmed Supabase identity', async () => {
  const s = setup();
  for (const path of ['/status?device_id=' + DEVICE, '/admin/requests']) {
    assert.equal((await s.call(path, 'GET', undefined, { Authorization: '' })).response.status, 401);
    assert.equal((await s.call(path, 'GET', undefined, { Authorization: 'Bearer invalid_token_123456' })).response.status, 401);
  }
  s.setUser({ ...user(MEMBER), email_confirmed_at: null });
  assert.equal((await s.call('/request', 'POST', payload)).response.status, 403); assert.equal(s.records.size, 0);
});
test('outages are not reported as revoked or expired credentials', async () => {
  const s = setup(); s.deps.getUser = async () => { throw new Error('Network failure'); };
  const result = await s.call('/status?device_id=' + DEVICE);
  assert.equal(result.response.status, 503); assert.equal(result.body.error, 'auth_unavailable');
});
test('CORS rejects unlisted browser origins while native and exact website calls work', async () => {
  const s = setup();
  const denied = await s.call('/health', 'GET', undefined, { Origin: 'https://evil.example' });
  assert.equal(denied.response.status, 403); assert.equal(denied.response.headers.get('Access-Control-Allow-Origin'), null);
  const allowed = await s.call('/status?device_id=' + DEVICE, 'GET', undefined, { Origin: WEBSITE });
  assert.equal(allowed.response.headers.get('Access-Control-Allow-Origin'), WEBSITE); assert.equal(allowed.body.status, 'not_requested');
  const preflight = await s.call('/request', 'OPTIONS', undefined, { Origin: WEBSITE, Authorization: '' });
  assert.equal(preflight.response.status, 204); assert.equal(preflight.response.headers.get('Cache-Control'), 'no-store');
});
test('localhost CORS is explicit development configuration only', async () => {
  assert.equal((await setup().call('/health', 'GET', undefined, { Origin: 'http://localhost:5173' })).response.status, 403);
  assert.equal((await setup({ allowLocalhost: true }).call('/health', 'GET', undefined, { Origin: 'http://localhost:5173' })).response.status, 200);
  assert.equal((await setup({ allowLocalhost: true }).call('/health', 'GET', undefined, { Origin: 'http://localhost.evil.example:5173' })).response.status, 403);
});
test('Vercel production can request approval and gets its own trusted review link', async () => {
  const s = setup({ mailConfigured: false });
  const origin = { Origin: VERCEL_WEBSITE };
  const preflight = await s.call('/request', 'OPTIONS', undefined, { ...origin, Authorization: '' });
  assert.equal(preflight.response.status, 204);
  assert.equal(preflight.response.headers.get('Access-Control-Allow-Origin'), VERCEL_WEBSITE);
  const otherOrigin = { Origin: 'https://davids-music-ministry-preview.vercel.app' };
  const browser = { ...payload, platform: 'web', device_name: 'Website player' };
  assert.equal((await s.call('/request', 'POST', browser, otherOrigin)).response.status, 403);
  assert.equal(s.records.size, 0);
  const pending = await s.call('/request', 'POST', browser, origin);
  assert.equal(pending.body.status, 'pending');
  const review = new URL(pending.body.review_url);
  assert.equal(review.origin, VERCEL_WEBSITE);
  assert.equal(review.searchParams.get('request'), pending.body.request_id);
  assert.ok(new URL(pending.body.gmail_compose_url).searchParams.get('body').includes(review.href));
  assert.equal(new URL((await s.call('/request', 'POST', browser, { Origin: WEBSITE })).body.review_url).origin, WEBSITE);
  assert.equal(new URL((await s.call('/request', 'POST', payload)).body.review_url).origin, WEBSITE);
  assert.equal(s.records.size, 1);
});
test('request saves server identity and sends one review notification', async () => {
  const s = setup(); const result = await s.call('/request', 'POST', payload);
  assert.equal(result.body.status, 'pending'); assert.equal(result.body.notification_status, 'sent'); assert.equal(s.mails, 1);
  const row = [...s.records.values()][0]; assert.equal(row.user_id, MEMBER); assert.equal(row.email, 'member@example.com');
  await s.call('/request', 'POST', payload); assert.equal(s.mails, 1); assert.equal(s.records.size, 1);
  s.advance(86400000); await s.call('/request', 'POST', payload); assert.equal(s.mails, 2);
});
test('notification failure is visible, with throttled retry rather than false sent', async () => {
  const s = setup({ mailFails: true });
  assert.equal((await s.call('/request', 'POST', payload)).body.notification_status, 'failed');
  await s.call('/request', 'POST', payload); assert.equal(s.mails, 1);
  s.advance(900000); await s.call('/request', 'POST', payload); assert.equal(s.mails, 2);
  assert.equal(s.records.size, 1);
  assert.equal(s.emailTokens.size, 0);
});

test('only the owner notification receives an expiring email token, and GET cannot act on it', async () => {
  const s = setup();
  const reply = await s.call('/request', 'POST', { ...payload, requester_details: { name: 'Church musician', keyboard_model: 'SX920', message: 'Sunday worship' } }, { Origin: WEBSITE });
  const mail = s.delivered[0], link = new URL(mail.reviewUrl);
  assert.equal(link.pathname, '/software-email-review.html');
  const token = new URLSearchParams(link.hash.slice(1)).get('token');
  assert.match(token, /^[0-9a-f]{64}$/);
  assert.equal(JSON.stringify(reply.body).includes(token), false);
  assert.equal(new URL(reply.body.gmail_compose_url).hash, '');
  assert.equal(s.emailTokens.has(await hashEmailToken(token)), true);
  assert.equal([...s.emailTokens.keys()].includes(token), false);
  assert.equal(mail.request.requester_details.name, 'Church musician');
  assert.equal(mail.request.email, user(MEMBER).email);
  for (const endpoint of ['/email-review', '/email-decision']) {
    assert.equal((await s.call(endpoint, 'GET', undefined, { Authorization: '' })).response.status, 405);
  }
  const review = await s.call('/email-review', 'POST', { token }, { Authorization: '' });
  assert.equal(review.response.status, 200);
  assert.equal(review.body.request.email, user(MEMBER).email);
  assert.equal(s.decisions, 0);
  assert.equal(s.emailTokens.size, 1);
  assert.equal((await s.call('/email-decision', 'POST', { token, status: 'approved' }, { Authorization: '' })).body.status, 'approved');
  assert.equal(s.decisions, 1);
  assert.equal((await s.call('/status?device_id=' + DEVICE)).body.status, 'approved');
  assert.equal((await s.call('/email-decision', 'POST', { token, status: 'denied' }, { Authorization: '' })).response.status, 410);
  assert.equal(s.decisions, 1);
});

test('expired, rotated, wrong-owner and stale email tokens cannot approve an account', async () => {
  const s = setup(); await s.call('/request', 'POST', payload);
  const tokenFromMail = index => new URLSearchParams(new URL(s.delivered[index].reviewUrl).hash.slice(1)).get('token');
  const first = tokenFromMail(0);
  s.advance(86400000);
  assert.equal((await s.call('/email-review', 'POST', { token: first }, { Authorization: '' })).response.status, 410);
  await s.call('/request', 'POST', payload);
  const second = tokenFromMail(1);
  assert.notEqual(first, second);
  assert.notEqual(s.delivered[0].idempotencyKey, s.delivered[1].idempotencyKey);
  assert.equal((await s.call('/email-decision', 'POST', { token: first, status: 'approved' }, { Authorization: '' })).response.status, 410);
  s.emailTokens.get(await hashEmailToken(second)).ownerId = OTHER;
  assert.equal((await s.call('/email-review', 'POST', { token: second }, { Authorization: '' })).response.status, 410);
  s.emailTokens.get(await hashEmailToken(second)).ownerId = OWNER;
  s.setUser(user(OWNER)); const row = [...s.records.values()][0];
  await s.call('/admin/decision', 'POST', { request_id: row.id, status: 'denied', expected_version: row.version });
  assert.equal((await s.call('/email-decision', 'POST', { token: second, status: 'approved' }, { Authorization: '' })).response.status, 410);
  assert.equal(row.status, 'denied');
});

test('email decisions are restricted to explicit valid decisions and require a trusted mail channel', async () => {
  const s = setup(); await s.call('/request', 'POST', payload);
  const token = new URLSearchParams(new URL(s.delivered[0].reviewUrl).hash.slice(1)).get('token');
  assert.equal((await s.call('/email-review', 'POST', { token: 'bad' }, { Authorization: '' })).response.status, 400);
  assert.equal((await s.call('/email-review', 'POST', { token, actor_id: OWNER }, { Authorization: '' })).response.status, 400);
  assert.equal((await s.call('/email-decision', 'POST', { token, status: 'revoked' }, { Authorization: '' })).response.status, 400);
  const noMail = setup({ mailConfigured: false });
  assert.equal((await noMail.call('/email-review', 'POST', { token }, { Authorization: '' })).response.status, 503);
  assert.equal(s.decisions, 0);
});

test('optional automatic-email profile is bounded and cannot supply an account identity or role', async () => {
  const s = setup();
  for (const details of [{ name: 'x'.repeat(101) }, { keyboard_model: 'bad\nmodel' }, { message: 'x'.repeat(501) }, { email: 'owner@example.com' }, { role: 'owner' }, []]) {
    assert.equal((await s.call('/request', 'POST', { ...payload, requester_details: details })).response.status, 400);
  }
  assert.equal(s.records.size, 0);
  const migration = await readFile(new URL('../migrations/20261215011531_software_email_approval.sql', import.meta.url), 'utf8');
  assert.match(migration, /software_access_email_tokens enable row level security/);
  assert.match(migration, /from public, anon, authenticated/);
  assert.match(migration, /consumed_at = now\(\)/);
  assert.match(migration, /existing\.version <> token\.request_version/);
  assert.doesNotMatch(migration, /security definer/i);
});
test('missing mail configuration preserves pending request and reports not configured', async () => {
  const s = setup({ mailConfigured: false }); const result = await s.call('/request', 'POST', payload);
  assert.equal(result.body.status, 'pending'); assert.equal(result.body.notification_status, 'not_configured'); assert.equal(s.mails, 0);
});
test('malformed device/name/platform and client privilege fields are rejected', async () => {
  const s = setup();
  for (const body of [{ ...payload, device_id: 'x' }, { ...payload, platform: 'ios' }, { ...payload, device_name: 'x'.repeat(81) },
    { ...payload, device_name: 'name\nInjected' }, { ...payload, user_id: OWNER }, { ...payload, status: 'approved' }]) {
    assert.equal((await s.call('/request', 'POST', body)).response.status, 400);
  }
  assert.equal(s.records.size, 0); assert.equal(s.mails, 0);
});
test('oversized and invalid JSON bodies are rejected before storage', async () => {
  const s = setup();
  assert.equal((await s.call('/request', 'POST', { ...payload, device_name: 'x'.repeat(9000) })).response.status, 413);
  const invalid = await s.handler(new Request(ISSUER + '/request', { method: 'POST', headers: { Authorization: `Bearer ${TOKEN}`, 'Content-Type': 'application/json' }, body: '{' }));
  assert.equal(invalid.status, 400);
  const wrong = await s.handler(new Request(ISSUER + '/request', { method: 'POST', headers: { Authorization: `Bearer ${TOKEN}` }, body: JSON.stringify(payload) }));
  assert.equal(wrong.status, 415); assert.equal(s.records.size, 0);
});
test('status is scoped to account and verified email and returns no license before approval', async () => {
  const s = setup(); await s.call('/request', 'POST', payload);
  assert.equal((await s.call('/status?device_id=' + DEVICE)).body.license, null);
  s.setUser(user(OTHER)); const result = await s.call('/status?device_id=' + DEVICE);
  assert.equal(result.body.status, 'not_requested'); assert.equal(result.body.license, null);
  assert.equal((await s.call('/status?device_id=' + DEVICE + '&device_id=' + DEVICE)).response.status, 400);
});
test('owner authorization uses configured UID, not email or editable metadata', async () => {
  const s = setup(); s.setUser({ ...user(MEMBER), email: 'davidklstudio@gmail.com', user_metadata: { role: 'admin' } });
  assert.equal((await s.call('/admin/requests')).response.status, 403);
  s.setUser(user(OWNER)); assert.equal((await s.call('/admin/requests')).response.status, 200);
  const unconfigured = setup({ adminUserId: '' }); unconfigured.setUser(user(OWNER));
  assert.equal((await unconfigured.call('/admin/requests')).response.status, 503);
});
test('GET links cannot mutate owner decisions; POST verifies allowed decision fields', async () => {
  const s = setup(); await s.call('/request', 'POST', payload); s.setUser(user(OWNER));
  assert.equal((await s.call('/admin/decision')).response.status, 405); assert.equal(s.decisions, 0);
  const row = [...s.records.values()][0];
  assert.equal((await s.call('/admin/decision', 'POST', { request_id: row.id, status: 'pending', expected_version: 1 })).response.status, 400);
  assert.equal((await s.call('/admin/decision', 'POST', { request_id: row.id, status: 'approved', expected_version: 0 })).response.status, 400);
  assert.equal(s.decisions, 0);
});
test('owner approval/retry is idempotent; stale approval cannot undo later revocation', async () => {
  const s = setup(); await s.call('/request', 'POST', payload); const row = [...s.records.values()][0]; s.setUser(user(OWNER));
  const approval = { request_id: row.id, status: 'approved', expected_version: 1 };
  assert.equal((await s.call('/admin/decision', 'POST', approval)).body.request.version, 2);
  await s.call('/admin/decision', 'POST', approval); assert.equal(s.decisions, 1);
  s.setUser(user(MEMBER)); assert.equal((await s.call('/status?device_id=' + DEVICE)).body.license, 'signed.test.license');
  s.setUser(user(OWNER)); await s.call('/admin/decision', 'POST', { request_id: row.id, status: 'revoked', expected_version: 2 });
  assert.equal((await s.call('/admin/decision', 'POST', approval)).response.status, 409);
  s.setUser(user(MEMBER)); const revoked = await s.call('/status?device_id=' + DEVICE);
  assert.equal(revoked.body.status, 'revoked'); assert.equal(revoked.body.license, null);
  await s.call('/request', 'POST', payload); assert.equal(row.status, 'revoked');
});
test('admin records are bounded, filterable and omit internal notification claims', async () => {
  const s = setup(); await s.call('/request', 'POST', payload); s.setUser(user(OWNER));
  const result = await s.call('/admin/requests'); assert.equal(result.body.requests.length, 1);
  assert.equal(Object.hasOwn(result.body.requests[0], 'notification_claim'), false);
  assert.equal((await s.call('/admin/requests?limit=101')).response.status, 400);
  const requestId = result.body.requests[0].id;
  assert.equal((await s.call('/admin/requests?request_id=' + requestId)).body.requests[0].id, requestId);
});
test('missing signing configuration never emits an unsigned license', async () => {
  const s = setup({ signLicense: createLicenseSigner('') }); await s.call('/request', 'POST', payload);
  [...s.records.values()][0].status = 'approved';
  const result = await s.call('/status?device_id=' + DEVICE);
  assert.equal(result.response.status, 503); assert.equal(result.body.status, 'approved'); assert.equal(result.body.license, null);
});
test('RS256 signatures, fixed claims and one-day expiry verify with the matching public key', async () => {
  const keys = await webcrypto.subtle.generateKey({ name: 'RSASSA-PKCS1-v1_5', modulusLength: 2048, publicExponent: new Uint8Array([1, 0, 1]), hash: 'SHA-256' }, true, ['sign', 'verify']);
  const privateJwk = await webcrypto.subtle.exportKey('jwk', keys.privateKey);
  const signer = createLicenseSigner(JSON.stringify(privateJwk), webcrypto);
  const jwt = await signer(user(MEMBER), DEVICE, Math.floor(time / 1000)); const [head, body, sig] = jwt.split('.');
  const header = JSON.parse(Buffer.from(head, 'base64url')); const claims = JSON.parse(Buffer.from(body, 'base64url'));
  assert.deepEqual(header, { alg: 'RS256', typ: 'JWT', kid: KEY_ID });
  assert.equal(claims.iss, ISSUER); assert.equal(claims.aud, AUDIENCE); assert.equal(claims.sub, MEMBER);
  assert.equal(claims.device_id, DEVICE); assert.equal(claims.exp - claims.iat, LEASE_SECONDS); assert.equal(claims.nbf, claims.iat);
  assert.equal(await webcrypto.subtle.verify('RSASSA-PKCS1-v1_5', keys.publicKey, Buffer.from(sig, 'base64url'), Buffer.from(head + '.' + body)), true);
  assert.equal(await webcrypto.subtle.verify('RSASSA-PKCS1-v1_5', keys.publicKey, Buffer.from(sig, 'base64url'), Buffer.from(head + '.' + body + 'x')), false);
});
test('migration locks requests, enforces quotas and denies browser table/RPC writes', async () => {
  const sql = await readFile(new URL('../migrations/20261101150000_software_access.sql', import.meta.url), 'utf8');
  assert.match(sql, /pg_advisory_xact_lock/); assert.match(sql, /unique\(user_id, email\)/);
  assert.match(sql, /count\(\*\)[\s\S]*>= 20/); assert.match(sql, /interval '24 hours'\) >= 5/);
  assert.match(sql, /enable row level security/); assert.match(sql, /from public, anon, authenticated/);
  assert.match(sql, /notification_attempted_at <= now\(\) - interval '15 minutes'/);
  assert.match(sql, /existing\.version <> p_expected_version/); assert.match(sql, /insert into public\.software_access_audit/);
});


test('one approval unlocks any new Windows or Android device without another request or email', async () => {
  const signed = [];
  const s = setup({ signLicense: async (identity, deviceId) => { signed.push({ id: identity.id, email: identity.email, deviceId }); return 'signed.test.license'; } });
  await s.call('/request', 'POST', payload);
  const row = [...s.records.values()][0];
  s.setUser(user(OWNER));
  await s.call('/admin/decision', 'POST', { request_id: row.id, status: 'approved', expected_version: 1 });
  s.setUser(user(MEMBER));
  const androidDevice = 'b'.repeat(64);
  const status = await s.call('/status?device_id=' + androidDevice);
  assert.equal(status.response.status, 200);
  assert.equal(status.body.status, 'approved');
  assert.equal(status.body.license, 'signed.test.license');
  assert.equal(status.body.request_id, row.id);
  assert.equal(s.records.size, 1, 'GET status must not register a second approval record');
  assert.equal(s.mails, 1);
  assert.equal(signed.at(-1).deviceId, androidDevice);
  const request = await s.call('/request', 'POST', { ...payload, device_id: androidDevice, platform: 'android', device_name: 'New phone' });
  assert.equal(request.body.status, 'approved');
  assert.equal(request.body.license, 'signed.test.license');
  assert.equal(request.body.approval_scope, 'account');
  assert.equal(request.body.gmail_compose_url, undefined);
  assert.equal(s.records.size, 1);
  assert.equal(s.mails, 1);
  assert.equal(row.platform, 'windows', 'The first request metadata remains an audit record');
});

test('a browser request opens a Gmail draft and one approval carries across browsers', async () => {
  const s = setup({ mailConfigured: false });
  const browser = { ...payload, platform: 'web', device_name: 'Website player' };
  const origin = { Origin: WEBSITE };
  const pending = await s.call('/request', 'POST', browser, origin);
  assert.equal(pending.response.status, 200);
  assert.equal(pending.body.status, 'pending');
  assert.equal(pending.body.license, undefined);
  assert.equal(s.mails, 0);
  const draft = new URL(pending.body.gmail_compose_url);
  assert.equal(draft.searchParams.get('to'), OWNER_EMAIL);
  assert.equal(draft.searchParams.get('authuser'), user(MEMBER).email);
  assert.match(draft.searchParams.get('body'), /Website player \(web\)/);

  s.setUser(user(OWNER));
  const decision = await s.call('/admin/decision', 'POST', { request_id: pending.body.request_id, status: 'approved', expected_version: 1 }, origin);
  assert.equal(decision.response.status, 200);
  s.setUser(user(MEMBER));
  const secondBrowser = 'b'.repeat(32);
  const approved = await s.call('/status?device_id=' + secondBrowser, 'GET', undefined, origin);
  assert.equal(approved.body.status, 'approved');
  assert.equal(approved.body.request_id, pending.body.request_id);
  assert.equal(approved.body.license, 'signed.test.license');
  assert.equal(s.records.size, 1);
  assert.equal(s.mails, 0);
});

test('case-only email changes reuse approval, but a different verified email requires a new decision', async () => {
  const s = setup(); await s.call('/request', 'POST', payload);
  const original = [...s.records.values()][0]; original.status = 'approved';
  s.setUser({ ...user(MEMBER), email: 'MEMBER@EXAMPLE.COM' });
  assert.equal((await s.call('/status?device_id=' + 'b'.repeat(32))).body.status, 'approved');
  s.setUser({ ...user(MEMBER), email: 'changed@example.com' });
  const changed = await s.call('/status?device_id=' + DEVICE);
  assert.equal(changed.body.status, 'not_requested'); assert.equal(changed.body.license, null);
  await s.call('/request', 'POST', payload);
  assert.equal(s.records.size, 2);
  assert.equal((await s.call('/status?device_id=' + DEVICE)).body.status, 'pending');
  assert.equal(original.status, 'approved');
});

test('another auth account reusing a previously approved email cannot inherit the approval', async () => {
  const s = setup(); await s.call('/request', 'POST', payload);
  [...s.records.values()][0].status = 'approved';
  s.setUser({ ...user(OTHER), email: user(MEMBER).email });
  assert.equal((await s.call('/status?device_id=' + DEVICE)).body.status, 'not_requested');
  assert.equal((await s.call('/request', 'POST', payload)).body.status, 'pending');
  assert.equal(s.records.size, 2);
});

test('manual Gmail fallback is a fixed-owner draft with an authenticated review link, never fake delivery', async () => {
  const s = setup({ mailConfigured: false });
  const result = await s.call('/request', 'POST', payload);
  assert.equal(result.body.notification_status, 'not_configured'); assert.equal(s.mails, 0);
  assert.match(result.body.message, /Open Gmail and send/);
  assert.equal(result.body.approval_email, OWNER_EMAIL);
  const gmail = new URL(result.body.gmail_compose_url);
  assert.equal(gmail.origin, 'https://mail.google.com'); assert.equal(gmail.pathname, '/mail/');
  assert.equal(gmail.searchParams.get('to'), OWNER_EMAIL);
  assert.equal(gmail.searchParams.get('authuser'), 'member@example.com');
  assert.match(gmail.searchParams.get('body'), /One approval applies/);
  const review = new URL(result.body.review_url);
  assert.equal(review.origin, WEBSITE); assert.equal(review.pathname, '/software-access.html');
  assert.equal(review.searchParams.get('request'), result.body.request_id);
  assert.ok(gmail.searchParams.get('body').includes(review.href));
  assert.equal(gmail.href.includes(TOKEN), false); assert.equal(review.href.includes(TOKEN), false);
  assert.equal(s.decisions, 0); assert.equal([...s.records.values()][0].status, 'pending');
  s.setUser(user(OWNER));
  assert.equal((await s.call('/admin/decision?request_id=' + result.body.request_id)).response.status, 405);
  assert.equal(s.decisions, 0);
});

test('failed automatic notification also returns the manual Gmail draft without reporting sent', async () => {
  const s = setup({ mailFails: true }); const result = await s.call('/request', 'POST', payload);
  assert.equal(result.body.notification_status, 'failed');
  assert.equal(new URL(result.body.gmail_compose_url).searchParams.get('to'), OWNER_EMAIL);
  assert.match(result.body.message, /Open Gmail/);
});

test('configured owner must match both its Supabase UID and the confirmed owner email', async () => {
  const s = setup(); s.setUser({ ...user(OWNER), email: 'different-owner@example.com' });
  assert.equal((await s.call('/admin/requests')).response.status, 403);
  s.setUser({ ...user(OWNER), email: 'DAVIDKLSTUDIO@GMAIL.COM' });
  assert.equal((await s.call('/admin/requests')).response.status, 200);
});

test('server configuration can load the private-key object from the restricted row with environment precedence', () => {
  const stored = { private_jwk: { kty: 'RSA', d: 'private-test-value' }, admin_user_id: OWNER,
    admin_email: OWNER_EMAIL, resend_api_key: 'private-mail-test', mail_from: 'Ministry <ministry@example.com>' };
  const runtime = resolveRuntimeConfig({}, stored);
  assert.equal(JSON.parse(runtime.privateJwk).d, 'private-test-value');
  assert.equal(runtime.adminUserId, OWNER); assert.equal(runtime.adminEmail, OWNER_EMAIL);
  const overridden = resolveRuntimeConfig({ LICENSE_PRIVATE_JWK: 'private-env-key', ADMIN_USER_ID: OTHER }, stored);
  assert.equal(overridden.privateJwk, 'private-env-key'); assert.equal(overridden.adminUserId, OTHER);
  const readiness = runtimeReadiness(runtime, true, true);
  assert.deepEqual(readiness, { auth_configured: true, database_ready: true, signing_configured: true, owner_configured: true, mail_configured: true });
  assert.equal(JSON.stringify(readiness).includes('private-'), false);
  assert.equal(JSON.stringify(readiness).includes(OWNER_EMAIL), false);
  assert.equal(resolveRuntimeConfig({}, { ...stored, admin_email: 'attacker@example.com' }).adminUserId, '');
});

test('runtime signing secrets have no browser grants or write permission for the service client', async () => {
  const sql = await readFile(new URL('../migrations/20261101150000_software_access.sql', import.meta.url), 'utf8');
  assert.match(sql, /software_access_server_config enable row level security/);
  assert.match(sql, /revoke all on public\.software_access_server_config from public, anon, authenticated, service_role/);
  assert.match(sql, /grant select on public\.software_access_server_config to service_role/);
  assert.doesNotMatch(sql, /security definer/i);
});
