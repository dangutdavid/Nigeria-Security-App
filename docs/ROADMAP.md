# Roadmap — Working Backwards from Production

This plan starts from the end state and derives the exact steps to get there. The end
state is defined first; every phase below it exists only because the end state requires
it. Architecture details and diagrams are in [ARCHITECTURE.md](ARCHITECTURE.md); the
target topology is §9 there.

## The end state (what "done" means)

The app is live in the App Store and Play Store under `ng.gov.securityapp`. Millions of
citizens can submit and track reports without an account; tens of thousands of agency
users across FRSC and the Police work their queues with push notifications (VIO,
NSCDC and other agencies are built but switched off until they are needed). Concretely, production means:

- **E1. No trust in the client.** Every authorization decision is made server-side;
  the server's login verdict is the only login verdict; no demo credentials exist in
  production builds.
- **E2. No single-instance assumptions.** N stateless API instances behind a load
  balancer; rate limits and token revocation shared via Redis; evidence in S3/GCS;
  managed Postgres with PITR backups and read replicas.
- **E3. Abuse-resistant public surface.** WAF/CDN in front; every public endpoint
  rate-limited, validated, and idempotent; the assistant endpoint can't be used as a
  free AI proxy.
- **E4. Observable.** An on-call engineer can trace one citizen's failed report from
  the mobile release version to the API instance to the SQL statement via the
  correlation id, and alerts fire before users notice.
- **E5. Verified on real devices.** Push, offline sync, evidence upload, and login
  proven on physical iPhone and Android with production builds.
- **E6. Recoverable.** Backups restore-tested; secrets rotatable without logout
  storms; a bad migration can't reach production (CI applies every migration to a
  fresh database first).

Working backwards: E5 requires store builds (Phase 5), which require production
infrastructure to point at (Phase 4), which is only safe to expose once the security
gaps are closed (Phase 2) and observable (Phase 3), which is only trustworthy with CI
guarding every merge (Phase 1 — **done in this pass**). Read the phases top to bottom
as the execution order.

---

## Phase 1 — Engineering safety net ✅ (this pass)

> Enables everything: no phase below is safe to execute without CI catching
> regressions.

- [x] GitHub Actions CI ([.github/workflows/ci.yml](../.github/workflows/ci.yml)):
      frozen-lockfile install, workspace typecheck, API + mobile test suites, diff
      hygiene, and a migration job against fresh Postgres 16.
- [x] Add ESLint + `typescript-eslint` + `eslint-plugin-security` and wire into CI
      (flat config at `eslint.config.mjs`, scoped to the server/scripts/db).
- [x] Add the OpenAPI drift check: CI runs `pnpm --filter @workspace/api-spec codegen`
      and fails if `git status --porcelain lib/` is non-empty.
- [x] Secret scanning: gitleaks CI job + `.gitleaks.toml` (backstop).
      **Manual step remaining:** enable GitHub-native secret scanning + push
      protection in the repo's Settings → Code security (org/repo admin only).

## Phase 2 — Close the security gaps (blocks any public exposure)

> Derived from E1 and E3. Ordered by severity; items 1–3 are prerequisites for ever
> pointing a real domain at this API. Details in ARCHITECTURE.md §8.

**Status (July 2026): items 1–7 implemented on the `production-hardening`
branch, each with regression tests.** The remaining exit criterion is the
external pentest-style pass.

1. ✅ **Remove the legacy `mvp.ts` router from production**
   (`artifacts/api-server/src/routes/mvp.ts`). It trusts client-supplied
   `x-agency`/`x-user-role` headers and bypasses token auth entirely. Either delete it
   (preferred — the flat model has superseded it) or mount it only when
   `NODE_ENV !== "production"`. Add a test asserting `/api/tenants` 404s in
   production mode.
2. ✅ **Lock down the assistant endpoint**: add `requireAuth` or an aggressive per-IP
   rate limit (it proxies paid Anthropic/Gemini calls), plus a max-tokens/day budget
   guard.
3. ✅ **CORS allowlist**: replace open `cors()` with an explicit origin list
   (native apps send no Origin; the allowlist exists for the web/admin surface).
4. ✅ **Make the server the login authority**: in API mode, a server rejection must fail
   the mobile login (today `AuthContext` logs in locally and attaches the API session
   best-effort). Gate demo seeding behind a build flag that is off in production
   profiles.
5. ✅ **Bind evidence attach to the submitter**: require the report's `clientId` (or a
   one-time submission token returned at create) on
   `POST /reports/:ref/evidence` so strangers can't attach files to others' reports.
6. ✅ **Secret rotation**: support `AUTH_SECRET` + `AUTH_SECRET_PREVIOUS` verification so
   the secret can rotate without invalidating every session at once.
7. ✅ Run `pnpm audit --prod` clean; add it to CI. Fixes are version-scoped
   overrides in the root `package.json`. Advisories with no fix inside the
   current major are accepted in `pnpm.auditConfig.ignoreGhsas` (reviewed
   December 2026):
   - `tar`, `plist`, `image-size`: run only in the Expo CLI / Metro on the build
     machine; fixed releases need the next Expo SDK.
   - `decode-uri-component` (via React Navigation): slow parsing of a very
     large malformed deep link on the device; the fixed release is ESM-only and
     breaks `query-string`.
   - Reviewed again 24 December 2026 (GitHub Dependabot alerts outside the
     production audit): `css-what` and `domutils` (via react-native-svg) parse
     only the app's own bundled SVG files, and the fixed releases are new majors
     that `css-select` does not accept; `esbuild` (vite, tsx, drizzle-kit, the
     API bundle) is affected only in its development server mode, which is
     never run; `minimatch`, `glob`, `uuid`, `tar` and `decode-uri-component`
     run in the Expo CLI and other build tools, with no fixed release in the
     major version those tools use. All wait for the next Expo SDK.
   - `zod`: no longer accepted. The workspace moved to zod 4, which carries the
     fix; the 100 kB request body limit (`tests/request-body.test.ts`) stays.

**Exit criteria:** external pentest-style pass of every route in ARCHITECTURE.md's
route table finds no authorization bypass; all Phase 2 items have regression tests.

## Phase 3 — Observability and load proof

> Derived from E4. Do this before real infrastructure so the first deploy is already
> measurable.

1. 🟡 Sentry: `@sentry/node` wired in the API (activates with SENTRY_DSN; errors
   tagged with the `X-Request-Id` correlation id). The mobile SDK
   (`@sentry/react-native`) is wired too (activates with
   `EXPO_PUBLIC_SENTRY_DSN`). **It still needs proving in an EAS build**, since
   it does nothing in Expo Go.
2. ✅ Metrics endpoint: `GET /api/metrics` (Prometheus, Bearer `METRICS_TOKEN`):
   request rate/latency/error by route, rate-limit rejections by limiter, Node
   runtime metrics.
3. 🟡 Alerts: rules authored in
   [observability/alert-rules.yml](observability/alert-rules.yml) (healthz,
   error rate, p95, rate-limit spikes, assistant budget, event-loop lag).
   **Wiring them into a live Prometheus/Grafana needs the Phase 4 infra.**
4. 🟡 k6 script authored (`scripts/k6/citizen-report-flow.js`: submit → track →
   evidence, with p95/error thresholds). **Local baseline, December 2026:** one instance on a
   developer laptop with local Postgres and Redis held 50 simultaneous users for
   two minutes: 6,888 requests, 0 errors, p95 322 ms (submit p95 444 ms), all
   thresholds met. **The ceiling of the real deployment still needs its own run.**

**Exit criteria:** a induced failure (kill DB, saturate rate limit) pages with a trace
that names the failing route and instance.

## Phase 4 — Production infrastructure

> Derived from E2 and E6. Everything here slots into interfaces that already exist —
> no application rewrites.

1. **Managed Postgres** (RDS/Cloud SQL/Neon) with PITR; set `DATABASE_URL` via a
   secret manager; run `pnpm --filter @workspace/db run migrate` as a deploy step
   (CI already proves migrations apply cleanly).
2. ✅ **Redis**: shared backend implemented — set `REDIS_URL` and rate-limit
   counters become global (atomic Lua fixed-window) and token revocation gets a
   shared fast path (DB stays the durable record). Redis-down falls back to
   in-process, never a 500.
3. ✅ **S3/GCS evidence storage**: S3-compatible `EvidenceBinaryStorage`
   implemented (AWS S3 / R2 / MinIO via `EVIDENCE_S3_BUCKET`, `EVIDENCE_S3_REGION`
   or `EVIDENCE_S3_ENDPOINT`); the HMAC signed-URL scheme is kept — the bucket
   stays private.
4. 🟡 **Compute**: container built —
   `docker build -f artifacts/api-server/Dockerfile .` (node:22-alpine,
   non-root, container HEALTHCHECK on `/api/healthz`), production gates verified
   in-container. **Deploying ≥2 instances + LB + TLS + WAF is provider work.**
5. **Secrets**: AUTH_SECRET, DATABASE_URL, ANTHROPIC/GEMINI keys, EXPO_ACCESS_TOKEN
   in the platform secret manager; nothing in env files on disk.
6. **SMS/email OTP provider** (e.g. Termii/Twilio for Nigerian numbers) as the OTP
   fallback for users without a registered push device — plugs into `deliverOtp` in
   `src/lib/pushDispatch.ts`.
7. 🟡 Runbook documented ([RUNBOOK.md](RUNBOOK.md): rotation, backup/restore, Redis, triage, deploy checklist). **The actual restore test needs the managed database.**

**Proven locally, December 2026:** `scripts/two-instance-check.sh` starts two
instances on one database and Redis and checks that a sign-out on one is refused
by the other, that a rate limit is counted across both, and that the second keeps
serving when the first is killed. The same checks still need running behind the
real load balancer.

**Exit criteria:** two API instances serve traffic simultaneously; killing one loses no
requests; a token revoked on instance A is rejected by instance B; k6 run from Phase 3
passes against the real stack at target load.

## Phase 5 — Mobile release

> Derived from E5. Requires accounts/devices (Apple Developer membership, Android
> keystore) — the one phase that cannot be done from this repo alone.

1. Apple Developer team + `eas credentials` for iOS signing and the Android keystore;
   confirm `ng.gov.securityapp` bundle id/package (already in `app.json`).
2. Point `production` profile env at the real API domain
   (`EXPO_PUBLIC_API_BASE_URL=https://api.<domain>/api` in `eas.json` — it currently
   holds a LAN IP for development).
3. `eas build --profile production` for both platforms; development-build QA pass on
   physical iPhone and Android: login, citizen report + track, evidence upload, push
   receipt + deep link, offline sync (airplane-mode test), agency reassignment flow.
4. Store listings, privacy policy (the app collects location + photos — both stores
   require disclosure), data-safety forms.
5. Staged rollout: TestFlight / Play internal track → closed pilot → production with
   phased rollout percentage.

**Rehearsed in a browser, December 2026:** a release build with no demo accounts,
against a production-mode API and an empty database: the first administrator signs
in and sets up two-step verification, creates an officer, the officer sets up
two-step verification, a citizen submits a report, the officer triages it, and the
citizen sees the new status. The rehearsal found and fixed three faults (a demo
badge suggested for the first administrator, a sign-in PIN box shorter than the
PINs allowed elsewhere, and an unread count read from the device instead of the
server). Physical devices still need their own pass.

**Rehearsed again on 24 December 2026,** with the production container built from
`main` and an empty database. The bootstrap administrator had to set up two-step
verification; the demo seed was refused and added nothing; the administrator
created an FRSC supervisor, who also set up two-step verification. Then a citizen
sent a report with a photo, staff opened the photo through a signed link, triaged
the report and added a staff note (the citizen saw "Triaged" but not the note or
the officer's name), rejecting twice was refused the second time, and the
citizen's erasure request reached the administrator, whose erasure removed the
name, phone number, description and photo. It found one fault: without
object storage the read-only container could not save a citizen's photo, and it
failed only at upload time. The API now refuses to start in production when
photos cannot be saved.

**Exit criteria:** the ten flows in the README's test list pass on physical devices
against production infrastructure.

## Phase 6 — Pilot, then scale

> The end state says "millions"; you get there by proving one state/agency first.

1. Pilot with one agency command (e.g. one FRSC state command): seed real users via
   `/admin/users`, retire demo accounts, watch dashboards for a full duty cycle.
2. Tune from real numbers: rate-limit thresholds, autoscaling targets, push batch
   sizes, read-replica routing for `track/:reference` and dashboards.
3. Scale-out backlog (execute as load demands, not before):
   - Move push fan-out and CSV export to the job queue.
   - Read replicas for list/dashboard/track queries.
   - Converge the flat schema family into the tenant-scoped family (one data model,
     per ARCHITECTURE.md §5) once ops routes are the primary surface.
   - Partition `citizen_reports` by month if volume warrants (reference format
     already encodes year).
4. Quarterly: restore-test backups, rotate AUTH_SECRET (dual-secret window from
   Phase 2), re-run the k6 suite, dependency audit review.

---

## One-page checklist (execution order)

| # | Item | Phase | Status |
| --- | --- | --- | --- |
| 1 | CI: typecheck + tests + migration proof | 1 | ✅ done |
| 2 | ESLint + security lint in CI | 1 | ✅ done |
| 3 | OpenAPI drift check in CI | 1 | ✅ done |
| 4 | Remove/gate `mvp.ts` header-auth router | 2 | ✅ done |
| 5 | Auth + rate limit on assistant endpoint | 2 | ✅ done |
| 6 | CORS allowlist | 2 | ✅ done |
| 7 | Server-authoritative mobile login; no demo seed in prod | 2 | ✅ done |
| 8 | Evidence attach bound to submitter | 2 | ✅ done |
| 9 | AUTH_SECRET rotation support | 2 | ✅ done |
| 9a | Independent security audit against the OWASP API Top 10; findings fixed (see `docs/security/PERMISSIONS.md`, "Additional gates") | 2 | ✅ done, December 2026 |
| 10 | Sentry both sides + metrics + alerts | 3 | 🟡 code wired; alerts need live infrastructure |
| 11 | k6 load baseline | 3 | 🟡 local baseline passed (0 errors, p95 322 ms at 50 users); not yet run against a deployment |
| 12 | Managed Postgres + PITR + deploy-time migrate | 4 | 🟡 Liquid Web kit runs Postgres with encrypted nightly backups; no PITR |
| 13 | Redis for rate limits + revocation | 4 | ✅ done |
| 14 | S3/GCS `EvidenceBinaryStorage` | 4 | ✅ done |
| 15 | Container + LB + WAF/TLS, ≥2 instances | 4 | 🟡 single-server kit with TLS; two-instance behaviour proven locally (`scripts/two-instance-check.sh`); live ≥2 instances + WAF pending |
| 16 | Secret manager for all secrets | 4 | 🟡 API and migrations read every secret from a mounted file (`NAME_FILE`); choosing and wiring the host's secret manager pending |
| 17 | SMS/email OTP fallback provider | 4 | ✅ SMS (Termii/Twilio) for two-step codes |
| 18 | Backup restore test + runbook | 4 | 🟡 runbook written; encrypted backup and restore drill rehearsed locally (counts matched); drill on a production backup pending |
| 19 | iOS/Android credentials, prod API URL in eas.json | 5 | ☐ |
| 20 | Physical-device QA (10 README flows) | 5 | ☐ |
| 21 | Store listings + privacy disclosures + staged rollout | 5 | ☐ |
| 22 | Single-command pilot, then scale-out backlog | 6 | ☐ |
