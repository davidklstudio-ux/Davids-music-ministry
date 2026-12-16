import { createClient } from 'npm:@supabase/supabase-js@2.58.0';
import { AccessError, createLicenseSigner, createSoftwareAccessHandler } from './logic.mjs';
import { resolveRuntimeConfig, runtimeReadiness } from './runtime-config.mjs';

// Secrets are read server-side from runtime environment or the restricted configuration row. None belong in dist/.
const supabaseUrl = Deno.env.get('SUPABASE_URL') || '';
const serviceKey = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY') || '';
const client = supabaseUrl && serviceKey ? createClient(supabaseUrl, serviceKey, {
  auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false },
}) : null;

function requireClient() {
  if (!client) throw new AccessError(503, 'setup_required', 'Access approval has not been configured yet.');
  return client;
}
function databaseError(error: { message?: string; code?: string } | null) {
  if (!error) return;
  const errors: Record<string, [number, string, string]> = {
    REQUEST_RATE_LIMIT: [429, 'request_rate_limit', 'Too many account requests. Try again later or contact the ministry.'],
    VERSION_CONFLICT: [409, 'version_conflict', 'This request changed. Refresh it before deciding.'],
    REQUEST_NOT_FOUND: [404, 'request_not_found', 'The access request was not found.'],
    EMAIL_TOKEN_INVALID: [410, 'email_review_expired', 'This approval link expired or the request has already changed.'],
  };
  const match = errors[error.message || ''];
  if (match) throw new AccessError(...match);
  // Provider/database error strings may contain operational details. Do not return them.
  throw new AccessError(503, 'database_unavailable', 'Access checking is temporarily unavailable. Try again later.');
}
const db = {
  async requestAccount(value: { userId: string; email: string; deviceId: string; platform: string; deviceName: string }) {
    const { data, error } = await requireClient().rpc('software_access_request_account', {
      p_user_id: value.userId, p_email: value.email, p_device_id: value.deviceId,
      p_platform: value.platform, p_device_name: value.deviceName,
    }); databaseError(error); if (!data?.id) throw new Error('Request storage failed'); return data;
  },
  async findRequest(userId: string, email: string) {
    const { data, error } = await requireClient().from('software_access_requests').select('*')
      .eq('user_id', userId).eq('email', email).maybeSingle(); databaseError(error); return data;
  },
  async claimNotification(requestId: string) {
    const { data, error } = await requireClient().rpc('software_access_claim_notification', { p_request_id: requestId });
    databaseError(error); return data?.id ? data : null;
  },
  async finishNotification(requestId: string, claim: string, status: string, providerId: string | null) {
    const { error } = await requireClient().rpc('software_access_finish_notification', {
      p_request_id: requestId, p_claim: claim, p_status: status, p_provider_id: providerId,
    }); databaseError(error);
  },
  async listRequests({ limit, requestId }: { limit: number; requestId?: string }) {
    let query = requireClient().from('software_access_requests').select('*')
      .order('created_at', { ascending: false }).order('id', { ascending: false }).limit(limit);
    if (requestId) query = query.eq('id', requestId);
    const { data, error } = await query; databaseError(error); return data || [];
  },
  async decide(value: { requestId: string; actorId: string; status: string; expectedVersion: number }) {
    const { data, error } = await requireClient().rpc('software_access_decide', {
      p_request_id: value.requestId, p_actor_id: value.actorId, p_status: value.status, p_expected_version: value.expectedVersion,
    }); databaseError(error); if (!data?.id) throw new Error('Decision storage failed'); return data;
  },
  async issueEmailToken(value: { requestId: string; expectedVersion: number; ownerId: string; tokenHash: string; expiresAt: string }) {
    const { data, error } = await requireClient().rpc('software_access_issue_email_token', {
      p_request_id: value.requestId, p_expected_version: value.expectedVersion, p_owner_id: value.ownerId,
      p_token_hash: value.tokenHash, p_expires_at: value.expiresAt,
    }); databaseError(error); return data === true;
  },
  async reviewEmailToken(tokenHash: string, ownerId: string) {
    const { data, error } = await requireClient().rpc('software_access_review_email_token', {
      p_token_hash: tokenHash, p_owner_id: ownerId,
    }); databaseError(error); return data;
  },
  async decideEmailToken(value: { tokenHash: string; ownerId: string; status: string }) {
    const { data, error } = await requireClient().rpc('software_access_decide_email_token', {
      p_token_hash: value.tokenHash, p_owner_id: value.ownerId, p_status: value.status,
    }); databaseError(error); if (!data?.id) throw new Error('Email decision storage failed'); return data;
  },
  async revokeEmailToken(requestId: string, tokenHash: string) {
    const { error } = await requireClient().rpc('software_access_revoke_email_token', {
      p_request_id: requestId, p_token_hash: tokenHash,
    }); databaseError(error);
  },
};

const escapeHtml = (value: string) => String(value).replace(/[&<>"']/g, character => ({
  '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
}[character] || character));

function createHandler(runtime: ReturnType<typeof resolveRuntimeConfig>) {
  const { privateJwk, adminUserId, adminEmail, resendKey, mailFrom } = runtime;
  const mailConfigured = Boolean(resendKey && mailFrom);
  return createSoftwareAccessHandler({
  db, now: () => Date.now(),
  async getUser(jwt: string) {
    const { data, error } = await requireClient().auth.getUser(jwt);
    if (error && (error.status >= 500 || error.name === 'AuthRetryableFetchError')) {
      throw new AccessError(503, 'auth_unavailable', 'Sign-in checking is temporarily unavailable. Try again later.');
    }
    if (error || !data.user) return null;
    return data.user;
  },
  signLicense: createLicenseSigner(privateJwk),
  async health() {
    let databaseReady = false;
    let emailTokenStorageReady = false;
    if (client) {
      try { const { error } = await client.from('software_access_requests').select('id').limit(1); databaseReady = !error; } catch { /* readiness only */ }
      try { const { error } = await client.from('software_access_email_tokens').select('request_id').limit(1); emailTokenStorageReady = !error; } catch { /* readiness only */ }
    }
    const readiness = runtimeReadiness(runtime, databaseReady, Boolean(client));
    return { ...readiness, email_approval_ready: readiness.mail_configured && readiness.owner_configured && emailTokenStorageReady };
  },
  async sendNotification({ request, reviewUrl, idempotencyKey }: { request: { email: string; platform: string; device_name: string; requester_details: { name?: string; keyboard_model?: string; message?: string } }; reviewUrl: string; idempotencyKey: string }) {
    const controller = new AbortController(); const timeout = setTimeout(() => controller.abort(), 10000);
    const details = Object.entries(request.requester_details || {}).map(([key, value]) => [
      ({ name: 'Name', keyboard_model: 'Keyboard model', message: 'Message' } as Record<string, string>)[key], String(value),
    ]);
    const detailsText = details.map(([label, value]) => `${label}: ${value}`).join('\n');
    const detailsHtml = details.map(([label, value]) => `<dt>${escapeHtml(label)}</dt><dd>${escapeHtml(value)}</dd>`).join('');
    try {
      const response = await fetch('https://api.resend.com/emails', {
        method: 'POST', signal: controller.signal,
        headers: { Authorization: `Bearer ${resendKey}`, 'Content-Type': 'application/json', 'Idempotency-Key': idempotencyKey },
        body: JSON.stringify({ from: mailFrom, to: [adminEmail], reply_to: request.email, subject: 'David’s Audio Style Player — access request',
          text: `A signed-in ministry account requested access to David’s Audio Style Player.\n\nAccount email: ${request.email}\nPlatform: ${request.platform}\nDevice: ${request.device_name}\n${detailsText ? '\nAbout the requester (self-reported)\n' + detailsText + '\n' : ''}\nReview and approve or deny: ${reviewUrl}\n\nThis private link expires in 24 hours. It opens a confirmation screen without a website login. Check that you intend to approve this account email before confirming. Opening the link alone makes no decision. Keep this message private.`,
          html: `<h2>David’s Audio Style Player access request</h2><p>A signed-in ministry account requested access.</p><dl><dt>Account email</dt><dd>${escapeHtml(request.email)}</dd><dt>Platform</dt><dd>${escapeHtml(request.platform)}</dd><dt>Device</dt><dd>${escapeHtml(request.device_name)}</dd></dl>${detailsHtml ? '<h3>About the requester (self-reported)</h3><dl>' + detailsHtml + '</dl>' : ''}<p><a href="${escapeHtml(reviewUrl)}">Approve or deny this account</a></p><p>This private link expires in 24 hours and opens a confirmation screen without a website login. Check that you intend to approve this account email before confirming. Opening the link alone makes no decision. Keep this message private.</p>` }),
      });
      if (!response.ok) return { status: 'failed' };
      const result = await response.json();
      return typeof result.id === 'string' ? { status: 'sent', providerId: result.id } : { status: 'failed' };
    } catch { return { status: 'failed' }; }
    finally { clearTimeout(timeout); }
  },
  logError(error: unknown) { console.error('software-access failed', error instanceof Error ? error.name : 'UnknownError'); },
  }, { adminUserId, adminEmail, mailConfigured, allowLocalhost: runtime.allowLocalhost });
}

const environment = {
  LICENSE_PRIVATE_JWK: Deno.env.get('LICENSE_PRIVATE_JWK'), ADMIN_USER_ID: Deno.env.get('ADMIN_USER_ID'),
  ADMIN_EMAIL: Deno.env.get('ADMIN_EMAIL'), RESEND_API_KEY: Deno.env.get('RESEND_API_KEY'),
  MAIL_FROM: Deno.env.get('MAIL_FROM'), ALLOW_LOCALHOST: Deno.env.get('ALLOW_LOCALHOST'),
};
let cached: { expires: number; handler: ReturnType<typeof createSoftwareAccessHandler> } | undefined;
let loading: Promise<ReturnType<typeof createSoftwareAccessHandler>> | undefined;
async function configuredHandler() {
  if (cached && Date.now() < cached.expires) return cached.handler;
  if (!loading) loading = (async () => {
    let stored = {};
    if (client) {
      const { data, error } = await client.from('software_access_server_config')
        .select('config').eq('name', 'software_access').maybeSingle();
      if (!error && data?.config) stored = data.config;
    }
    const handler = createHandler(resolveRuntimeConfig(environment, stored));
    cached = { handler, expires: Date.now() + 30000 };
    return handler;
  })().finally(() => { loading = undefined; });
  return loading;
}
Deno.serve(async request => {
  try { return await (await configuredHandler())(request); }
  catch {
    // Never log or return the configuration/private key when setup fails.
    return new Response(JSON.stringify({ error: 'setup_unavailable', message: 'Access approval is temporarily unavailable.' }),
      { status: 503, headers: { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' } });
  }
});
