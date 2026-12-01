# ADR 0006: Own identity module, token sessions, invitations

- Status: Accepted
- Date: 2026-12-01

## Decision
Identity is a module of the FastAPI backend (no external identity provider yet).

- **Accounts:** email + password (Argon2id, minimum 10 characters). One account can belong to
  several companies; each signed-in session is bound to one of them (switchable).
- **Sign-up:** self-serve; the person creates their company and becomes its Owner. Teammates
  join by email invitation (7-day, single-use link) with a role.
- **Roles:** Owner, Admin, Operations Manager, Dispatcher, Customer Success, Read only.
  Owners/Admins manage the team; Read only cannot change data. Roles are read from the
  database on every request, so changes apply immediately.
- **Tokens:** a 15-minute JWT access token + a 30-day opaque refresh token (stored hashed).
  Refresh tokens rotate on every use. A rotated token presented again after a 60-second
  grace window ends the session (stolen-token protection). Within the window the same new
  token is returned, so a browser's parallel requests don't sign the user out.
- **Live session check:** every request also checks the session and membership rows, so
  signing out a device or removing a member takes effect at once, not at token expiry.
- **Web:** tokens live only in httpOnly cookies read by the Next.js server; the browser's
  JavaScript never sees them. `src/proxy.ts` refreshes the access token just before expiry.
  Mobile apps use the same `/v1/auth/*` endpoints and keep tokens in the Keychain / Keystore.
- **Abuse limits:** sign-in attempts limited per email+IP, reset emails per email
  (in-process now; Redis when there are several API instances). Password reset and
  "forgot password" never reveal whether an email has an account.
- **Email:** SMTP. Locally MailCatch (`127.0.0.1:1025`, inbox `lanewise`); Amazon SES in AWS.
- **Audit:** sign-ins, failures, invitations, role changes, removals, resets and stolen-token
  detections are recorded per company and shown to admins.

## Later
Two-factor authentication (TOTP), SSO (OIDC/SAML for Okta and Entra ID), ownership transfer,
per-company session-length and IP policies, breached-password checks.
