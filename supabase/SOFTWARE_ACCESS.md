# David’s Audio Style Player — account approval backend

An owner decision applies once to a verified Supabase account and its normalized email address. Signing in to the website player on another device reuses that approval automatically. Changing the verified email or recreating the account under a different Auth user ID requires a new approval.

## Member and owner flow

1. The member signs in with the ministry account and requests player access.
2. The request is stored as pending. If automatic email delivery is unavailable, the player offers a Gmail draft addressed to `davidklstudio@gmail.com`. The member must open Gmail and press Send; saving the request alone does not send an email.
3. The owner opens the email’s Review request link. It opens `software-access.html`, requires the ministry owner’s existing website access and a verified Supabase owner sign-in, and makes no decision during GET/page loading.
4. The owner explicitly approves or denies the account. Only the configured owner Auth user ID and confirmed owner email are accepted. A stale decision cannot overwrite a later revocation.
5. An approved member checks access in the player. The server issues an RS256 license for that device. Another device obtains its own license from the same account approval, without another request or email.

The approval has no timed renewal requirement. Each derived offline license lasts 24 hours and is refreshed online by the app. Revocation stops new leases; already issued offline leases remain valid until their expiry.

## Approval from the owner email

Apply `20261215011531_software_email_approval.sql` before deploying the updated function. With a configured Resend key and verified sender, the automatic notification sent only to `davidklstudio@gmail.com` contains a private approval link. It opens the Vercel confirmation page without a website login. The owner explicitly chooses Approve or Deny. GET and email link previews cannot make a decision.

The 256-bit random capability appears only in the owner email's URL fragment. Member API responses and member-created Gmail drafts never receive it. The database stores its SHA-256 hash, request version, owner ID and 24-hour expiry. The service-only decision RPC locks the request and token, validates the pending version, and consumes the token in the same transaction. Expiry, rotation, a prior owner decision or reuse makes the link invalid. Anyone with this private email link can make its pending decision, so the owner should keep the message private.

The deployed configuration currently requires the existing manual Gmail draft flow until the sender is configured. Those drafts link to the owner-authenticated review page. New no-login capabilities are never created for the member to send themselves. An account's Auth confirmed timestamp can be automatic in this project, so the automatic notification describes the signed-in account email without claiming independently proven mailbox ownership. The owner checks the intended email before approving.

## Deployed function files

Deploy these together as the `software-access` Edge Function:

- `functions/software-access/index.ts`
- `functions/software-access/logic.mjs`
- `functions/software-access/runtime-config.mjs`

`config.toml` disables the platform JWT gate so the public readiness route and CORS preflight work. Every data endpoint independently validates the user’s session through `auth.getUser(jwt)` and requires a confirmed email. Do not remove those checks.

The browser/native client sends its publishable key in `apikey` and its Supabase user JWT in `Authorization: Bearer ...`. No service-role or signing secret belongs in a client.

## Schema and owner configuration

The initial schema is `migrations/20261101150000_software_access.sql`; it is currently prepared for the project owner’s live deployment. Do not rewrite it after it has been applied. Later schema changes need new migrations.

The schema adds account approval requests, decision audit records, and a restricted server configuration table. Client roles have no table or RPC permissions. The service role can access the request/audit operations, but has only SELECT permission on server configuration. RPCs use SECURITY INVOKER, explicit grants, empty search paths and atomic request/decision locking.

Server configuration comes from environment variables first, then the row named `software_access` in `public.software_access_server_config`. That row’s `config` JSON object can contain:

- `private_jwk`: the private RSA JWK object or its JSON string.
- `admin_user_id`: the real Supabase Auth user ID for the verified owner.
- `admin_email`: `davidklstudio@gmail.com`.
- `resend_api_key` and `mail_from`: optional automatic email delivery configuration.

The equivalent environment names are `LICENSE_PRIVATE_JWK`, `ADMIN_USER_ID`, `ADMIN_EMAIL`, `RESEND_API_KEY` and `MAIL_FROM`. `ALLOW_LOCALHOST=true` enables localhost CORS only for a deliberate development deployment. CORS allows the exact Sites and Vercel production origins. Gmail review links use the requesting production website, with Sites as the fallback for native callers.

Provision the private key and owner ID through an authorized server-side connection. Never print the key, commit it, put it in `dist/`, or include it in a mobile/Windows/source archive. `license-public-key.json` is the matching public key and is safe to include in native configuration. The Sites account identifier is not a Supabase Auth user ID.

The Edge Function caches configuration for at most 30 seconds. Its health output exposes only readiness booleans. Missing signing configuration fails closed; it never emits an unsigned license. Missing mail credentials uses the honest manual Gmail draft flow, rather than claiming delivery.

## API

- `GET /health`: service version, account approval scope, configuration readiness flags and automatic/manual Gmail mode; no identities or secrets.
- `POST /request` accepts the authenticated body `{ device_id, platform, device_name }`, with optional `requester_details` strings `name`, `keyboard_model` and `message` bounded to 100, 100 and 500 characters. These self-reported details enter only the automatic email and never supply the account identity or access role. The website sends `web` as the platform. Existing clients can still send `windows` or `android`. One account request is created or returned idempotently. Pending replies include `review_url`, `approval_email`, `gmail_compose_url` and actual `notification_status`. An already approved account returns its device-bound license without another email.
- `GET /status?device_id=...`: read-only account status. Approved accounts receive a license for the supplied device, including a previously unseen device. It never registers a new approval record.
- `GET /admin/requests`: owner-only bounded list; optional `request_id` and `limit` filters.
- `POST /admin/decision`: owner-only `{ request_id, status, expected_version }`, with status `approved`, `denied` or `revoked`.
- `POST /email-review`: no website login, body `{ token }`; valid owner-email capabilities return requester email/device/platform/date and expiry without consuming the capability.
- `POST /email-decision`: no website login, body `{ token, status }`, with `approved` or `denied`; atomically consumes a valid capability and records the configured owner as decision actor. Invalid, consumed, expired and stale capabilities return 410. Both email routes fail closed while trusted automatic delivery is unconfigured.

Gmail compose URLs open drafts only. Opening the review link, email prefetch, GET requests, client-supplied role fields and editable user metadata cannot grant access.

## Verification

Run `node --test tests/software-access.test.mjs` from this directory. The checks cover authentication, owner authorization, read-only links, production-origin restrictions, account approval reuse across devices, email/UID changes, revocation/version replay, RSA signatures and expiry, notification failure/throttling, safe Gmail draft URLs, and restricted configuration.

After deployment, verify the health flags, anonymous data endpoint rejection, the real owner’s authenticated request list, and SQL privileges/RLS. Test an explicit member request/owner decision only with authorized test accounts; the Node suite sends no real email. The root deployment process owns the live Supabase changes and final runtime verification.
