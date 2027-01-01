# Permissions

Access control works in three layers. Each one is enforced on its own:

1. **Capabilities (role-based).** `artifacts/api-server/src/lib/permissions.ts` is the
   single source of truth. Routes enforce it with `requireCapability()`, and the
   same list is sent to the app at login, so the UI and the server cannot disagree.
   `tests/permissions.test.ts` checks this for every role.
2. **Agency scope.** Non-admins are confined to their own agency
   (`requireCapability(..., { agency })`).
3. **Row-level security in Postgres.** Even if layers 1 and 2 had a bug, the
   database returns only rows the caller may see. See
   [ROW_LEVEL_SECURITY.md](ROW_LEVEL_SECURITY.md).

Additional gates:

- **Two-step verification.** Roles in `MFA_ENFORCED_ROLES` (all staff in
  production by default) can only enrol until a second factor is set up.
- **Session lifetime and automatic sign-out.** `SESSION_TTL_HOURS` sets the
  token lifetime, and the app signs staff out after time in the background.
  A sign-in can be refreshed for at most `SESSION_MAX_AGE_HOURS` (7 days).
- **Sessions follow the account.** Every request checks the account behind the
  token. Suspending an account, changing its role or agency, or resetting its
  PIN or two-step verification ends its sessions at once.
- **Browser sessions use a cookie.** In a browser the session token is kept in
  an HttpOnly, SameSite=Strict cookie that page scripts cannot read, and the
  server honours it only on requests carrying `X-Session: cookie` (which
  another site cannot add). This needs the web app and the API on the same
  origin; a browser build pointed at an API elsewhere falls back to a stored
  token. Phone apps keep the token in the device keystore.
- **Staff screens need a session.** A signed-out visitor who opens a staff
  screen's address is sent to the home screen.
- **Account lockout.** 10 failed PINs from one address lock that address out
  of the badge for 15 minutes; 50 from all addresses together lock the badge
  for everyone. A stranger guessing cannot keep an officer out.
  IPv6 addresses are counted by /64 network, here and in every rate limit.
  Wrong second-step codes are also counted per account: 15 in 15 minutes
  pauses second-step sign-in for that account.
- **Known devices are not locked out with the badge.** Badge numbers are easy
  to guess, so the lockout alone would let anyone with enough addresses keep
  an officer out. After a correct PIN the server hands the device a signed
  token bound to that badge, good for 90 days and renewed at every sign-in. A
  sign-in that presents it is held by neither lock above, and its wrong PINs
  count against the token instead of the badge or the address. After 10
  (`LOCKOUT_THRESHOLD`) the token is used up for good, so a stolen token buys
  ten guesses and no more. A token that is forged, expired, used up or issued
  for another badge is ignored: the request is treated exactly as if it
  carried none, and no answer says which it was. A browser session holds the
  token in an HttpOnly, SameSite=Strict cookie sent only to the sign-in
  address; the phone app keeps it in the device keystore, one per badge for
  the five badges that signed in last, and keeps it across sign-outs. Limits:
  - Which tokens are used up is remembered in Redis. Without Redis it is held
    in the API process, and a restart forgets it: a used-up token is then
    trusted again with a fresh ten guesses until it expires.
  - A device the badge has never seen still waits for the lock to end, and the
    per-address limit on sign-in attempts (20 in 15 minutes) applies to every
    device.
  - After `AUTH_SECRET` is rotated, older tokens count only while
    `AUTH_SECRET_PREVIOUS` is set. A device that does not sign in during that
    time is treated as new at its next sign-in.
  - Changing a PIN does not cancel tokens already issued for the badge.
- **PIN rule.** Outside sample-account mode a PIN is 6 to 12 digits and not a
  repeated digit or a plain run.
- **Changing two-step verification** needs a current authenticator or recovery
  code once a method is set up; a session alone is not enough.
- **Administrator rank.** Only a super administrator may create, change,
  suspend or reset a super administrator. Nobody may change their own role,
  agency or status. Every user-management action is audited.
- **Forgotten PIN.** In production the answer to a reset request does not
  reveal whether a badge exists. Setting the new PIN needs the single-use
  token returned when the code was verified.
- **Report references** carry 8 random characters, and lookups by reference
  are rate-limited per address (`REFERENCE_LOOKUP_RATE_MAX`, 120 per 10
  minutes). The public tracking view names the agency, not the officer.
- **Staff notes** (`POST /api/reports/:id/timeline`) are staff-only: the
  citizen's tracking view, public timeline and data export leave them out,
  and they stay out after an erasure. A note sent with a status change is
  shown to the citizen, so nothing private belongs there.
- **Erasure** (`privacy:erase`, `POST /api/admin/privacy/citizen-reports/:reference/erase`)
  needs a reason, removes the description, location, plate, photos, staff
  names and notes and the device link, and is audited. Citizens' requests
  appear to administrators as "Erasure requested" privacy audit events.
- **Photos** are fetched through signed links that expire after 15 minutes
  (`GET …/evidence/:id/download-url`); the photo list needs a staff session.
- **Evidence** is written once, checked against its declared type, limited to
  20 items per report, and attached only by the submitter or the agency
  holding the case.
- **Officer list** (`GET /api/agency/officers`, `report:assign`): the active
  staff of the caller's own agency (administrators name one), as name, badge
  number and role only, for choosing who a case is assigned to.

## Matrix

| Capability | officer | supervisor | commander | admin | super_admin |
| --- | :---: | :---: | :---: | :---: | :---: |
| `report:view_all` |  |  |  | ✓ | ✓ |
| `report:view_agency` | ✓ | ✓ | ✓ | ✓ | ✓ |
| `report:update_status` | ✓ | ✓ | ✓ | ✓ | ✓ |
| `report:assign` |  | ✓ | ✓ | ✓ | ✓ |
| `report:reassign` |  |  |  | ✓ | ✓ |
| `agency:dashboard` | ✓ | ✓ | ✓ | ✓ | ✓ |
| `record:view_agency` | ✓ | ✓ | ✓ | ✓ | ✓ |
| `record:write` | ✓ | ✓ | ✓ | ✓ | ✓ |
| `record:delete` |  | ✓ | ✓ |  | ✓ |
| `stolen_vehicle:update` (police and admins only) | ✓ | ✓ | ✓ | ✓ | ✓ |
| `agency:manage` |  |  |  | ✓ | ✓ |
| `user:manage` |  |  |  | ✓ | ✓ |
| `audit:read` |  |  |  | ✓ | ✓ |
| `privacy:erase` |  |  |  | ✓ | ✓ |
| `mfa:reset` |  |  |  | ✓ | ✓ |
| `training:view_agency` (admins: every agency) |  | ✓ | ✓ | ✓ | ✓ |
| `training:manage` |  |  |  | ✓ | ✓ |

Training: every signed-in user takes the e-learning courses of their role and
reads their own e-certificates. `training:view_agency` lists the certificates
of the caller's agency (administrators: all agencies); `training:manage`
switches courses on and off. Anyone can check one certificate by its code.

User guides: each group of users has its own edition of the guide, holding only
what that group needs (`GET /api/guides`). The public guide downloads freely.
The FRSC and Police staff guides go to signed-in staff of that agency, and the
complete administrator guide to administrators only; administrators may
download every edition. A staff guide downloads only through a link the server
signs for that guide, valid for 10 minutes and sent with `no-store`.

Citizens hold no session. They submit and track reports anonymously, and can
reach only their own report through its reference plus their device's private
submission key.

One exception sits outside the matrix: the officer who filed a record may delete
it (the server remembers who first saved each record), matching the app, where
a reporting officer can remove their own case.

## Changing a permission

Treat any edit to the matrix as a security change:

1. Update `permissions.ts`.
2. Regenerate this table.
3. Update `tests/permissions.test.ts` if you add a probe.
4. Get the change reviewed. The audit log does not record permission changes,
   because they are code changes, so git history is the record.
