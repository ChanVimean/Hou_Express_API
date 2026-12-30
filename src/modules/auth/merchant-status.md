# Merchant application tracking

Use an independent random `MERCHANT_STATUS_SECRET` of at least 32 characters.
Generate it with `openssl rand -hex 32`. Keep the existing `JWT_ACCESS_SECRET`
and `JWT_REFRESH_SECRET` distinct. Missing, short or reused tracking keys
disable issuance with HTTP 503. No additional refresh secret is required.

The [session model](../../../prisma/schema/models/merchant-status-session.prisma)
belongs to [User](../../../prisma/schema/models/user.prisma). The
[create-only SQL](../../../prisma/migrations/20261230093551_merchant_status_session/migration.sql)
must be deployed before using tracking. Existing JWTs without a session ID
require verification again.

## Browser behavior

Use same-site requests with credentials included and HTTPS in production.
Both HttpOnly, SameSite=Lax cookies use the path
`/auth/register/merchant/status` and Secure in production.

- `merchant_status_token` is a 15-minute restricted JWT. Every read checks
  the session ID, owner, revocation and absolute deadline.
- `merchant_status_refresh` contains 32 random bytes encoded as hex.
  Only its SHA-256 hash is stored. Its expiration stays fixed at 30 days
  from registration or verification. Rotation atomically replaces the hash.
- Poll GET every 30 seconds while PENDING. A missing or expired JWT triggers
  renewal on the same request. No background job is needed. Serialize refresh
  requests across tabs where possible. A concurrent loser receives 401 without
  cookie changes. After the winning response arrives, retry GET once with the
  updated cookie jar. If still unauthorized, verify again.
- APPROVED and REJECTED end that session when the server returns the decision.
  Stop polling. Only rejection includes a non-null reason when provided.
  A lost final response or lost rotation response can require verification
  again. Verification of a decided application returns the decision directly
  without starting a new session. Dashboard access requires normal login.
- Registration sets cookies after the registration commits. If tracking fails,
  the API logs a warning and preserves registration success. Use verification
  after recovery instead of registering again.

## Postman checks

Use an isolated test environment with the schema provisioned and disposable
fixtures. Enable the cookie jar and set `baseUrl` to the API origin.
Set `statusUrl` to `{{baseUrl}}/auth/register/merchant/status`.
Use No Auth for these requests.

1. POST `{{baseUrl}}/auth/register/merchant` with the existing registration
   JSON. Check the unchanged message and data, both tracking cookies and
   absence of dashboard tokens. Alternatively POST `{{statusUrl}}/verify`
   with JSON `{"identifier":"{{merchantEmail}}","password":"{{merchantPassword}}"}`.
   Verification allows ten attempts per IP per minute per API process.
2. GET `{{statusUrl}}` twice, 30 seconds apart. Check the pending application.
   Delete only the access cookie to simulate reopening after 15 minutes.
   GET again. Confirm a new access cookie and a changed refresh value with
   the same expiration.
3. POST `{{statusUrl}}/refresh` without a body. Check the same public response
   shape and rotation. Replay the old refresh value in a separate cookie jar.
   Expect 401. Two simultaneous requests with the same original refresh
   value should produce one 200 and one 401.
4. With separate pending fixtures transitioned through the usual review flow,
   remove the access cookie and repeat GET or POST refresh. Expect APPROVED
   or REJECTED, no reviewNote or reviewer details, and both cookies cleared.
   Check rejectionReason for rejection. Repeat GET for 401, then verify again
   to retrieve the decision.
5. With another pending session, POST `{{statusUrl}}/logout`. Confirm both
   tracking cookies clear and saved credentials fail on GET and refresh.
   Existing normal login cookies should remain unchanged.
6. Use the automated clock tests for the absolute deadline without editing
   session rows. Run `npx vitest run src/modules/auth/merchant-status.spec.ts`.
