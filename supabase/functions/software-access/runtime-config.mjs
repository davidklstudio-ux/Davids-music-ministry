import { OWNER_EMAIL } from './logic.mjs';

const text = value => typeof value === 'string' ? value.trim() : '';
const first = (environment, stored) => text(environment) || text(stored);

/** Server-only values. Never serialize this object into an HTTP response. */
export function resolveRuntimeConfig(environment = {}, stored = {}) {
  if (!stored || typeof stored !== 'object' || Array.isArray(stored)) stored = {};
  let storedKey = stored.private_jwk;
  if (storedKey && typeof storedKey === 'object' && !Array.isArray(storedKey)) storedKey = JSON.stringify(storedKey);
  const email = first(environment.ADMIN_EMAIL, stored.admin_email) || OWNER_EMAIL;
  const ownerMatches = email.toLowerCase() === OWNER_EMAIL;
  return {
    privateJwk: first(environment.LICENSE_PRIVATE_JWK, storedKey),
    adminUserId: ownerMatches ? first(environment.ADMIN_USER_ID, stored.admin_user_id) : '',
    adminEmail: OWNER_EMAIL,
    resendKey: first(environment.RESEND_API_KEY, stored.resend_api_key),
    mailFrom: first(environment.MAIL_FROM, stored.mail_from),
    allowLocalhost: environment.ALLOW_LOCALHOST === 'true',
  };
}
export function runtimeReadiness(runtime, databaseReady, authConfigured) {
  return {
    auth_configured: Boolean(authConfigured), database_ready: Boolean(databaseReady),
    signing_configured: Boolean(runtime.privateJwk),
    owner_configured: /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(runtime.adminUserId),
    mail_configured: Boolean(runtime.resendKey && runtime.mailFrom),
  };
}
