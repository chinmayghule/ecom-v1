# Operations and Cost

**Status:** owner-approved architecture baseline (owner, 2026-12-08). It is not
a deployment plan, and details still labelled [PROPOSED] remain open.
**Date:** 2026-12-06 (owner-approved 2026-12-08)
**Related:** [`README.md`](README.md), [`system-architecture.md`](system-architecture.md),
[`security-reliability.md`](security-reliability.md),
[`decisions/ADR-001-firebase-authentication.md`](decisions/ADR-001-firebase-authentication.md),
[`../operations/local-development.md`](../operations/local-development.md)

Labels follow the baseline convention: **[CONFIRMED]** is an owner decision or
accepted requirement, **[PROPOSED]** is a recommendation awaiting approval,
**[UNRESOLVED]** is a missing input or genuine owner decision.

> Free-tier limits were recorded against provider documentation on 2026-12-05
> (Render Free and cron-job.org re-verified 2026-12-06) and are subject to
> change. Re-verify every number before deployment. This design targets a
> portfolio-scale demonstration, not production-grade reliability.

---

## 1. Deployment topology

**Zero-spend is [CONFIRMED]:** no paid subscriptions, no unavoidable usage
charges, no automatic paid overages. Render Free is the owner-approved initial
backend host; the remaining provider mappings are [PROPOSED] pending owner
approval.

| Layer | Target | Plan / shape | Notes |
|---|---|---|---|
| Web | Next.js App Router on **Vercel** | Hobby (free), provider hostname | No persistent process; Vercel cron is at most once per day |
| API | NestJS (Docker) on **Render Free** **[CONFIRMED]** | Free web service, no card | Single instance; spins down after 15 min without inbound traffic, ~1 min to spin up. No one-off jobs, shell access, persistent disks or always-on worker. |
| Database | **Neon** PostgreSQL | Free project | Sole application database; scale-to-zero |
| Identity | **Firebase Authentication** | Spark (one project for ordinary and admin auth) | Email/password for ordinary users; admins sign in with passwordless email-link, are separate Firebase user records, and the local `AdminAccount` is the authority |
| Scheduler | **cron-job.org** | Free | Scheduled authenticated HTTP requests; wake-up/dispatch trigger only, not a queue |
| Images | **External free-stock hosts** | Free | Links only; no image storage in this system |
| CI | **GitHub Actions** | Free/public repo | Fallback scheduler only; not a primary runtime dependency |

Design constraints that follow from the above:

- **No paid services.** Any move to a paid tier (Firebase Blaze, Neon paid,
  Render paid, Vercel Pro) needs explicit owner approval and is not assumed
  permanent.
- **No always-on worker.** Background work runs inside the API process on a
  request or scheduler tick, backed by a PostgreSQL `jobs` table.
- **No image storage.** Product images are validated external URLs from the
  admin-curated gallery; the database stores metadata, not bytes.
- **Pin one region.** The Neon project and the API host are pinned to one
  supported region (owner confirms which) so the API does not pay cross-region
  latency to its database. cron-job.org is an external scheduler.

> **Render Free is owner-approved [CONFIRMED].** Its current free-tier facts
> are recorded in section 2 and re-verified 2026-12-06. Render Free has no
> one-off jobs and no shell access, so migration and operator steps run from CI
> or another environment with the required secrets; do not assume a Render
> feature that the free plan does not provide.

---

## 2. Service and free-tier limits

| Service | Limit (recorded 2026-12-05; Render and cron-job.org re-verified 2026-12-06) | Consequence for this design | Source |
|---|---|---|---|
| **Neon Free** | 100 projects per account | One project (+ branches) is plenty | <https://neon.com/docs/introduction/plans> |
| | 10 branches per project | Keep production + a migration/test branch; no per-feature branching | same |
| | **100 CU-hours per project/month** | 0.25 CU awake = 400 h; 24/7 would exhaust it in ~17 days and suspend compute | same |
| | 1 GB storage per project | Store JSON/relational data only; never image bytes | same |
| | 5 GB egress per project/month | API responses are small; external images avoid the big transfer | same |
| | Scale-to-zero after 5 min idle | Cold start of a few hundred ms; enables the CU math below | same |
| | 6 h point-in-time recovery (PITR) | Provider capability only. No backups or DR are implemented (U-14); PITR is not relied upon as a project backup strategy or guarantee | same |
| | 1 manual snapshot | Provider capability only, not a project backup strategy (U-14) | same |
| **Firebase Spark / Identity Platform** | 3,000 DAU on the Identity Platform no-cost tier | Adequate for a demo marketplace; one project serves ordinary and admin auth | <https://cloud.google.com/identity-platform/quotas>, <https://cloud.google.com/identity-platform/pricing> |
| | SMS multi-factor **requires Blaze** | Not used: admin sign-in is passwordless email-link with no SMS MFA. The Blaze requirement stays a cost guardrail (moot while no MFA is required) | <https://firebase.google.com/docs/auth/limits> |
| | TOTP (not used) | TOTP MFA is an Identity Platform capability, but admin authentication is passwordless email-link with no TOTP, MFA, SMS or recovery codes (U-02). Admin security rests on the email-link flow, local `AdminAccount` checks and manual provisioning | <https://cloud.google.com/identity-platform/docs/multi-tenancy> |
| **Render Free** **[CONFIRMED]** | 0.1 CPU / 512 MB RAM | Fine for a demo NestJS API; bounded batches only, no heavy in-process work | <https://render.com/docs/free> |
| | **750 free instance-hours per workspace per calendar month** | 31-day month = 744 h, so a continuously awake service uses ~99% of the allowance | same |
| | Spins down after 15 min without inbound traffic | Cold start on the next request; a 15-min heartbeat sits exactly on the sleep boundary and can race | same |
| | ~1 min to spin up | First request after sleep is slow; health checks and the scheduler must tolerate it | same |
| | Ephemeral filesystem; no persistent disks | No local durable state; everything durable lives in PostgreSQL | same |
| | No one-off jobs; no shell access | Migrations and operator commands run from CI or another environment, not a Render one-off job | same |
| | Outbound bandwidth and build minutes are separate included amounts | JSON API traffic is small; images bypass Render; keep deploys infrequent and cache Docker layers | same |
| | No card on file | Exceeding limits **suspends** rather than bills | same |
| **cron-job.org** (free) | Minimum interval **1 minute** | Fine-grained enough for a wake-up trigger; the cadence is two daily requests, the second 2–5 minutes after the first (section 3) | <https://cron-job.org/en/>, <https://help.cron-job.org/> |
| | **60 executions/hour per job** | One job at a 1-min interval is the cap; do not add unnecessary polling | same |
| | 30-second execution timeout | The endpoint acknowledges promptly and processes a bounded batch; it must not hold the request open | same |
| | POST and arbitrary custom headers supported | Send the shared secret in a custom header, never in the URL or repository | same |
| **Vercel Hobby** | Cron at most **once per day**; no persistent process | Vercel cannot host the worker or a fine-grained scheduler | <https://vercel.com/docs/cron-jobs/usage-and-pricing> |
| | Bandwidth/build limits | **[UNRESOLVED]** not verified here; read the Hobby plan page before relying on any number | <https://vercel.com/docs/plans/hobby> |
| **GitHub Actions** | `schedule` minimum interval 5 min | Usable as a fallback tick | <https://docs.github.com/en/actions/using-workflows/events-that-trigger-workflows#schedule> |
| | Scheduled workflows disabled after **60 days** of repository inactivity (public repos) | Fallback only; it silently stops | same |
| | Public repos: free standard runners | No billing risk for CI | <https://docs.github.com/en/billing/managing-billing-for-github-actions> |

> **One Firebase project:** ordinary and admin identities share one project, but
> admins have separate Firebase user records and the local `AdminAccount` row is
> the authority. Admin provisioning is manual and privileged. Sharing a project
> does not give an ordinary token admin rights; the API enforces that check.

---

## 3. Neon CU-hour math and scheduler cadence

Neon bills compute in **CU-hours**: 1 CU running for 1 hour. The minimum compute
size is 0.25 CU, so:

```
100 CU-hours ÷ 0.25 CU = 400 awake hours per month
a 31-day month        = 744 hours
always awake          = 744 × 0.25 = 186 CU-hours  →  allowance gone in ~17 days
```

Because compute scales to zero after 5 minutes idle, a periodic tick only keeps
it awake for roughly 5 minutes after each request. The table below is
quota-sensitivity analysis, not the chosen cadence:

| Cadence (analysis) | Awake per tick | Awake hours/month | CU-hours/month | Render hours/month | Effect |
|---|---|---|---|---|---|
| 15 min | ~5 min | ~248 | **~62** | ~744 / 750 | API stays warm; safety net is tight; Render allowance nearly exhausted |
| 30 min | ~5 min | ~124 | **~31** | braked by sleep | Render can sleep between ticks; jobs may be delayed up to 30 min |
| No tick | 0 | 0 | 0 | minimal | No periodic safety net; only request-triggered work |
| Always warm | continuous | 744 | 186 (> 100) | 744 | Neon suspends mid-month; **not viable** |

Assumptions and caveats:

- Figures are **[PROPOSED]** estimates, not measurements. Real user traffic
  extends the 5-minute idle window on every request, and autoscaling to 2 CU
  during load doubles the burn while scaled out.
- Branches share the project's CU-hour allowance. A migration or test branch
  left awake burns the same 100 CU-hours, so keep one production compute or
  measure branch usage before relying on the figures above.
- A 15-minute heartbeat is *exactly* Render's 15-minute sleep threshold, so
  jitter can still let the service sleep. A slightly shorter interval costs more
  hours; a slightly longer one accepts cold starts.
- cron-job.org sends the tick, so scheduler limits are separate from database
  CU-hours: the free service allows a 1-minute minimum interval, 60
  executions/hour per job and a 30-second execution timeout. A tick that the API
  answers with a bounded batch does not hold the request open; only the API's
  database queries wake Neon compute. See <https://cron-job.org/en/>.

**Cadence [CONFIRMED, owner 2026-12-08].** The scheduler sends **two requests
per day**, the second **2–5 minutes after the first** as a fallback wake-up
(U-08 resolved). Request-triggered reconciliation runs alongside this scheduled
recovery. Due work is persisted and drained in bounded batches; after **six
attempts or 24 hours** a job goes to **evidence-backed manual review**. Execution
is **best effort, not guaranteed**: both scheduled requests may fail on a cold
start, and later runs recover. Exact clock times are an operational setting, not
a product decision; cron-job.org allows a 1-minute minimum. The table above
analyses quota sensitivity only: a fine-grained heartbeat would buy
near-continuous API availability and a tight job safety net, but it would use
almost all of the Render allowance and roughly twice the Neon compute, so it is
not the chosen arrangement.

**Request-triggered reconciliation keeps UX latency low regardless of
cadence.** A payment inquiry runs on the user's request path (or immediately
after checkout), not on the scheduler's clock. The scheduler is a safety net for
orphaned work, not the primary latency mechanism.

---

## 4. Background processing operations

The design is a **PostgreSQL-backed durable job table** plus a **heartbeat**
that nudges the dispatcher. It is not a message broker and not a job queue
service.

### 4.1 Trigger path

1. **cron-job.org** sends a scheduled authenticated HTTPS request (POST) to the
   backend's protected dispatcher endpoint (`/internal/jobs/run`) on its
   cadence. cron-job.org supports POST and arbitrary custom headers; the shared
   secret travels in a custom header (for example `CRON_SECRET`), **never** in
   the URL or the repository.
2. The endpoint authenticates the request (constant-time secret compare,
   rate limit), starts bounded processing in the existing backend process, and
   acknowledges promptly with **202 Accepted** or **200 OK**.
3. The response means the **trigger was accepted**, not that jobs succeeded.
   Job outcomes are recorded in the `jobs` table and its attempt/audit records.
4. If it cannot authenticate or accept work (bad secret, overload, database
   unavailable, migration in progress), it must return **401/403/429/503**
   (with `Retry-After` where useful). It must never return a success status it
   did not earn.
5. Repeated or concurrent cron requests are normal. The scheduler sends two
   requests per day, the second 2–5 minutes after the first as a fallback
   wake-up; request-triggered reconciliation runs alongside this scheduled
   recovery. The dispatcher, not the scheduler, owns de-duplication.

### 4.2 Delivery semantics

- From the API's point of view this is effectively **at-least-once**: the same
  tick can arrive more than once or overlap. The dispatcher must be idempotent.
- **202/200 means accepted**, not completed. Clients and operators must not
  read it as "jobs ran successfully".
- **401/403/429/503 means not accepted.** A rejection must be honest rather
  than a false acknowledgement.
- Execution is **best effort, not guaranteed**: both scheduled requests may
  fail on a cold start, and later runs recover.
- There is no scheduler-provided invocation ID to use as an idempotency key.
  Leases, claims and job state make a duplicate tick harmless: concurrent or
  repeated requests must not duplicate processing.
- The scheduler sends two daily requests, the second 2–5 minutes after the
  first; exact clock times are an operational setting. Avoid unnecessary
  polling.

### 4.3 No queue semantics

The trigger **carries no job payload**. It is a tick, not a message. All work
lives in the `jobs` table, written in the same transaction as the business change
(transactional outbox). A tick merely asks the API to drain due work.

There is **no queue plugin, no separate worker deployment or service, and no
architectural background module**. PostgreSQL stores durable job records;
processing uses leases/claims, idempotency, bounded batches, and retry/recovery.
The host may sleep, restart or terminate at any time; interrupted work must be
recoverable from PostgreSQL.

Dispatcher loop (see [`diagrams/flow-background-jobs.mmd`](diagrams/flow-background-jobs.mmd)):

1. Reap expired leases.
2. Claim due jobs with `SELECT … FOR UPDATE SKIP LOCKED` and a lease, within a
   bounded max-jobs/max-time budget per tick so one heartbeat cannot run
   unbounded work on a 512 MB instance.
3. Process each job idempotently. The background job inventory is exactly:
   `FIREBASE_DELETE_IDENTITY`, `PAYMENT_RECONCILE` (including stale undispatched
   `INITIATED` recovery), `REFUND_PROCESS` and `NOTIFICATION_FANOUT` (bounded
   in-app notification recipient re-resolution). Payloads carry local IDs only,
   never provider UIDs, emails or subjects.
4. Mark succeeded with `completed_at`, or reschedule with capped exponential
   backoff and jitter; exhausted jobs become `DEAD_LETTER`.

Work that is **synchronous, not a background job**: cart mutation, checkout
T1/T2, ordinary order transitions, inventory adjustment, account/store closure
transactions, and admin actions.

- **Notifications add no service or provider.** The `notifications` table is
  bounded by admin-configurable retention (default 30 days, bounds 1–365,
  persisted in `system_settings`) and a purge job (through the existing
  dispatcher), and admin operational alerts are in-app notifications, not an
  external pager or email.

Related business invariants: store lifecycle is **ACTIVE -> PAUSED -> CLOSED
only** (PAUSED -> ACTIVE is allowed; there is no direct ACTIVE -> CLOSED; PAUSED
accepts no new orders; a merchant closes only after all stores are CLOSED and
there are no obligations). Shopping is per Store: one persistent cart per
Customer per Store, each checkout creates one independent Order for that Store,
and shipping is calculated per Store order (₹40, free at ≥₹500 subtotal).

### 4.4 Why not `pg_cron` on Free

`pg_cron` runs inside the PostgreSQL compute. Neon Free **suspends compute after
5 minutes idle**, and a suspended compute cannot fire cron entries. On Free,
`pg_cron` is therefore unreliable as a scheduler: it silently misses ticks
whenever the database is asleep, which is most of the time. See
<https://neon.com/docs/extensions/pg_cron>.

### 4.5 Why PostgreSQL is the durable queue

- Jobs are committed **atomically with the business state** that requires them
  (no lost job when the transaction commits, no phantom job when it rolls back).
- State survives process death, redeploys and Render sleep.
- `FOR UPDATE SKIP LOCKED` gives safe concurrent claiming without a broker.
- Leases + backoff + terminal states give retry, dead-letter inspection and
  manual reconciliation.
- It adds **no paid service and no always-on worker**, which is exactly what the
  zero-spend constraint requires.

Limits of this approach: throughput is bounded by one database and one API
instance, and there is no exactly-once delivery. Idempotency at the job level is
mandatory. This is acceptable at portfolio scale and is not production-grade
queueing.

**Mock determinism.** The mock payment outcome is deterministic for a given
attempt/idempotency key. A restart between T1 and T2 must be tested explicitly:
the retried call returns the same outcome and the guarded T2 applies it once.
`UNKNOWN` is reconciled by inquiry, never restocked.

### 4.6 Admin visibility and code organisation

The admin console has a dedicated **background-processes dashboard**, not a
simple log list: scheduler status and last trigger, trigger history (time,
source `cron`/`request`/`admin`, accepted or rejected, processed count,
duration), queue health (pending, running, dead-letter counts), a filterable job
list, job detail (attempts, current lease, sanitized error class, redacted
payload) and a rate-limited, audited manual trigger plus audited dead-letter
retry/re-drive. It exposes no secrets, provider UIDs, emails or raw payloads.

Job code is organised as **one Jobs module with internal services**
(dispatcher, handler registry, query services), with handler implementations
owned by their domain modules and no separate deployment or worker. This is
**owner-approved (U-20 resolved, 2026-12-09)**.

---

## 5. Migrations and connection modes

| Concern | Setting |
|---|---|
| Runtime queries | `DATABASE_URL` → Neon **pooled** endpoint (PgBouncer **transaction** mode) |
| Migrations | `DIRECT_URL` → Neon **direct/unpooled** endpoint, run by `prisma migrate deploy` |
| Migration timing | A **separate CI/operator step**, never the app's start command |

Rules:

- **`prisma migrate deploy` must use the direct URL.** PgBouncer transaction
  pooling breaks the session-level behaviour migrations rely on (locks,
  prepared statements, advisory locks).
- **Runtime uses pooled transaction mode.** Transaction pooling does not
  preserve session state: do **not** rely on session advisory locks,
  `LISTEN`/`NOTIFY`, session-scoped `SET`, or long-lived prepared statements.
  Use transaction-scoped advisory locks only if genuinely needed.
- **Run migrations separately from application start.** Starting migrations in
  every container boot races multiple instances, holds locks through cold starts,
  and can leave the API half-up. A migration step runs from CI or another
  environment that has `DIRECT_URL`, executes
  `pnpm --filter @ecom-v1/api db:deploy`, then the API redeploys. Render Free has
  no one-off jobs and no shell access, so do not assume a Render one-off job.
- **Destructive migrations are an accepted risk.** No backups or disaster
  recovery are implemented (owner U-14): Neon's 6 h PITR and its single manual
  snapshot are residual provider capabilities, not relied upon or guaranteed.
- Never paste real connection strings into issues, logs or committed files. See
  [`../operations/local-development.md`](../operations/local-development.md) for
  the local entrypoint.

**Toolchain and installs [CONFIRMED].** The actual toolchain is Node 24.22.2,
npm 12.2.3 and pnpm 11.5.2. This repository uses pnpm with a frozen lockfile and
`ignoreScripts: true`. If npm is used, `npm ci` is the clean-install command; the
pnpm equivalent is `pnpm install --frozen-lockfile`. Do not assume an npm config
option works without checking it against npm 12.2.3.

**Dependency/supply-chain direction [CONFIRMED].** Minimise dependencies; use a
lockfile and deterministic clean install; require a seven-day minimum release
age for new versions with documented security-fix exceptions; allow no
unapproved lifecycle scripts; verify package identity, source, maintainers and
provenance; run vulnerability and signature checks where supported; install in
isolation without secrets; and never run unreviewed `npx ...@latest` or remote
shell installers. The full policy is in ADR-016.

### 5.1 Backup and disaster recovery (accepted risk)

**No backups or DR are implemented [CONFIRMED, owner 2026-12-08, U-14].** This
project does not implement backups, offsite storage, retention policies or
disaster recovery. **Data loss is accepted.** It is a zero-spend personal
portfolio project with no production data, and the cost and operational surface
of a real backup/restore regime is disproportionate.

Neon's **6 h PITR** and its **single manual snapshot** are residual **provider
capabilities**. They are not a project backup strategy, are not relied upon,
and are not guaranteed: they do not cover a lost project, a late-discovered
destructive migration or corruption beyond the PITR window, and no restore has
been tested here.

> **Informational only, not a task and not a provider choice.** If this were a
> production system, reasonable strategies would include automated encrypted
> offsite PostgreSQL backups, a defined retention window, periodic restore
> testing and written recovery procedures with named owners. No provider is
> chosen and **no RPO/RTO is set**.

---

## 6. Environment and secrets

| Variable | Kind | Secret? | Where | Notes |
|---|---|---|---|---|
| `DATABASE_URL` | Pooled Neon URL | **Yes** | Render env | Runtime only; PgBouncer transaction mode |
| `DIRECT_URL` | Unpooled Neon URL | **Yes** | CI/operator migration environment only | Never injected into the long-running API |
| `FIREBASE_PROJECT_ID` | Project ID | No | API/web | One project serves ordinary and admin identities |
| `FIREBASE_SERVICE_ACCOUNT` | Service-account JSON | **Yes** | Render secret env | One project service account; never committed |
| `NEXT_PUBLIC_FIREBASE_*` | Client config | No (public by design) | Vercel env | API keys are identifiers, not secrets; restrict with authorized domains |
| `CRON_SECRET` | Shared secret | **Yes** | cron-job.org custom header + Render | Sent as a custom header, never in the URL; constant-time compare |
| `TOMBSTONE_SECRET` | HMAC key | **No** | Render | Not needed: the owner resolved there is no permanent HMAC tombstone (U-18, 2026-12-08); the temporary pending-deletion record replaces it |
| `CORS_ORIGINS` | Allowlist | No | Render | Exact Vercel origin(s) + localhost in dev; never `*` with credentials |
| `NODE_ENV`, `PORT` | Runtime | No | Render | Standard |

Secret handling:

- No secret in the repository, fixtures, test snapshots, error messages or
  Pino output. Configure log redaction for headers, tokens and connection
  strings.
- Use the platform secret stores (Render, Vercel) and rotate on a schedule or
  after any suspected exposure.
- Firebase client API keys are public but should be restricted to authorized
  domains/referrers; the Admin service account is the real secret.
- The cron secret is shared by exactly two systems (cron-job.org and the API);
  rotate with a dual-accept window (accept old and new briefly), then remove the
  old value.

---

## 7. Availability and failure modes

| Failure | Impact | Mitigation | Residual risk |
|---|---|---|---|
| **Firebase Authentication down** | Sign-in fails; token verification may fail for all authenticated API calls | Fail closed; Admin SDK caches Google public keys, so already-issued tokens may still verify while cached, but **login and key rotation do not work** from cache; surface a clear 503 | Users locked out until recovery |
| **Firebase admin APIs degraded** | Admin console and privileged actions fail; ordinary sign-in may continue | Fail closed on admin routes; retry; the local `AdminAccount` remains the authority | Admin operations blocked |
| **Neon down / suspended** | API unavailable (sole database); readiness returns 503; scheduler gets 503 + `Retry-After` | Retry; no HA on Free. PITR/snapshot are residual provider capabilities, not a project backup strategy (U-14) | Full outage until Neon recovers or quota resets |
| **API host down or asleep** (Render Free **[CONFIRMED]**) | API unavailable or ~1 min cold start; a scheduler tick may fail | Health checks, next scheduled tick or fallback wake-up, expect cold start in the demo path | Latency; no second instance |
| **Vercel down** | Web unavailable; API still reachable directly | None needed for the API | Web outage only |
| **Scheduler down (cron-job.org)** | Safety-net jobs delayed; no periodic drain | Manual authenticated request; request-triggered reconciliation still handles payment inquiries; optional second fallback tick | Orphaned jobs until manual run |
| **Cron secret mismatch** | Every tick 401s silently | Monitor dispatcher auth failures; rotate carefully | Jobs stall |
| **Image host down** | Broken product images | Placeholder fallback (GALL-08); validate URLs at ingest; use multiple hosts | Cosmetic |
| **Provider quota exhausted** | Neon compute suspends mid-month; Render suspends; Firebase 429s; Vercel blocks | Monitor usage; lower cadence; owner-approved upgrade | Mid-month outage |

There is **no high availability, no multi-region and no SLA**. A single Neon
project, a single API instance and free tiers mean planned and unplanned
downtime is normal.

### 7.1 Monitoring and alerting

**[PROPOSED] Concrete minimum** (the manual monthly review alone is not enough):

- **Uptime/heartbeat:** Better Stack's free personal plan for the API health
  endpoint and scheduler heartbeat **only if** its current terms allow a
  verified zero-spend cap and no card is required; the owner must verify the
  current plan terms before enabling it (`master-document.md` §4). Otherwise a
  GitHub Actions scheduled check calls `/health/ready` and the dispatcher with
  the `CRON_SECRET` header and raises an **operator alert by email/webhook**.
  That alert is monitoring infrastructure outside the product notification
  system: product notifications are in-app only.
- **Alerts:** API `/health/ready` failure; dispatcher `401`/auth failures;
  `DEAD_LETTER` job count above zero; scheduler staleness (no tick for more than
  two cadence periods); quota usage approaching the Neon/Render/Firebase caps.
- **Quota review weekly, not monthly:** Neon CU-hours and egress, API-host
  instance-hours and bandwidth, Firebase DAU, Vercel usage. On free tiers the
  failure mode is mid-month suspension, not a bill.

No alerting provider is approved; the zero-spend condition is the constraint.

---

## 8. Cost risks and guardrails

| Risk | Trigger | Impact | Guardrail | Owner approval |
|---|---|---|---|---|
| **Firebase Blaze upgrade** | Enabling billing to get SMS MFA or higher quotas | Card on file + automatic charges | Never enable Blaze without approval; stay on Spark features | Required |
| **SMS MFA** | Requiring SMS second factor | Forces Blaze | Not used: admin sign-in is passwordless email-link (no TOTP, MFA, SMS or recovery codes); enabling SMS MFA would force Blaze | Required |
| **Neon overage/suspension** | >100 CU-h or >5 GB egress | Compute suspends until reset | Conservative cadence, no keep-alive pings, no image bytes, monitor | Required for paid |
| **Render 750 h suspension** | A service kept awake all month or multiple services | API suspended until next month | Single service; let it sleep; monitor instance-hours | Required for paid |
| **Vercel limits** | Heavy builds or bandwidth | Deploy/cron blocked | Daily cron only; static-heavy pages | Required for Pro |
| **Egress** | Large responses or logs | Neon 5 GB cap; Render outbound bandwidth is a separate included amount | External images; paginate; compress | Monitor |
| **Build minutes** | Frequent redeploys | Render build-minute allowance is a separate included amount | Deploy from CI artefacts; cache layers | Monitor |
| **Scheduler limits or outage** | cron-job.org down, or more than 60 executions/hour per job | Wake-ups missed or throttled | One job per wake-up path; optional fallback tick; manual authenticated request; monitor staleness | No paid upgrade assumed |

**Card-on-file nuance:** with no payment method, Neon and Render **suspend**
rather than bill when limits are exceeded. That is a safety property, not a
promise of uptime. Verify the account really has no card: if one is ever added,
overages can become charges. Firebase and Vercel can also bill once upgraded.
"Do not assume a free tier is permanent" applies to every row above.

---

## 9. Acceptable compromises

For a portfolio project, the following are acceptable **[PROPOSED]**:

- Cold starts (Render ~1 min, Neon a few hundred ms).
- A coarse background safety net (two daily scheduler requests, best effort)
  rather than near-real-time jobs.
- Single region, single database, single API instance.
- No high availability, no SLA, no autoscaling.
- Occasional planned downtime during deploys and migrations.
- External image hosts with placeholder fallbacks.
- Admin onboarding being manual.
- Provider or region data loss without backups (U-14): accepted for this
  portfolio project; Neon's 6 h PITR and one manual snapshot are residual
  provider capabilities, not relied upon or guaranteed.

Unacceptable even at portfolio scale **[CONFIRMED invariants]**:

- **Overselling** stock.
- **Double charging** (idempotency broken).
- **Application-caused data loss** (bugs, cascade deletes, bad migrations)
  affecting orders, payments or pending-deletion records.
- **Stale-token access** after deletion/suspension (local denial must win).
- **Silent payment failure** (unknown must never be reported as failed or
  succeeded).
- **Unrecoverable deletion** (identity/pending-deletion inconsistency).

Cost cutting never justifies any of these.

---

## 10. Operational runbook

All commands are examples; substitute real values from the platform dashboards
and never echo secrets.

1. **Provision the database.** Create the Neon project, note the pooled and
   direct connection strings, and create the production branch. Keep image bytes
   out of the database.
2. **Configure Firebase.** Create one Firebase project and enable email/password
   for ordinary users. Admins are separate Firebase user records in the same
   project; admin authorization rests on the local `AdminAccount` check, not a
   second project. Download the project's Admin service account. Admin
   provisioning is manual and privileged.
3. **Create the first admin.** Create the admin Firebase user out-of-band with
   the Admin SDK (or console), then provision the local `admin_accounts` row.
   Verify no ordinary token can reach admin routes. See §10.1 for the
   single-admin bootstrap and recovery procedure.
4. **Run the expand migration first.** No backup is implemented (owner U-14); a
   destructive change is an accepted risk, not a rehearsed restore. From
   protected CI or the operator's
   secret store (never inline in a shell), run
   `pnpm --filter @ecom-v1/api db:deploy` with `DIRECT_URL` injected as an
   environment secret. Migrations are expand/contract: this step adds only
   backwards-compatible schema.
5. **Deploy the API.** Build the Docker image, set every secret from section 6,
   configure the health check on `/health/ready`, and deploy to **Render Free
   [CONFIRMED]**. Never run migrations in the start command. Render Free has no
   shell access or one-off jobs; run operator commands from CI or a local
   environment with the required secrets.
6. **Deploy the web app to Vercel.** Set the public Firebase configs and the API
   base URL, add the Vercel origin to `CORS_ORIGINS`, and restrict Firebase API
   keys to authorized domains.
7. **Run the contract migration later.** After the new API is verified and old
   instances are drained, run the second migration that removes the old schema.
   Never combine expand and contract in one deploy.
8. **Configure the scheduler.** Create a cron-job.org job that POSTs to the
   dispatcher endpoint. Add `CRON_SECRET` as a custom header on the job (never in
   the URL), and keep the same value in the API's environment. The free service
   allows a 1-minute minimum interval, 60 executions/hour per job and a
   30-second execution timeout. The cadence is two daily requests, the second 2–5 minutes after the first; exact clock times are an operational setting.
9. **Verify scheduler liveness.** Run the cron-job.org job manually (or send an
   authenticated request from the operator shell); confirm the endpoint returns
   202/200, due jobs drain within the bounded tick, and the response does not
   claim more than "accepted". Confirm 401/403/429/503 when it cannot
   authenticate or accept (for example when the database is unavailable), and
   that the response never falsely claims acceptance. Repeat the manual check if
   alerting reports scheduler staleness.
10. **Rotate secrets.** Add the new value alongside the old, deploy, verify, then
    remove the old and revoke it. Do the same for the Firebase service account.
    There is no tombstone secret to rotate: the owner resolved that no permanent
    HMAC tombstone is retained (U-18, 2026-12-08).
11. **Reconcile dead-letter jobs.** Query jobs that exhausted backoff or have
    expired leases, inspect their sanitized error class, and re-drive them
    idempotently or mark them with an audited outcome. Never blind-retry a
    payment job without checking the attempt ledger.
12. **Inspect audit.** Review the append-only privileged-action audit for admin
    actor, action, resource and non-PII detail. Confirm no secret or PII leaked
    into the detail payload.
13. **Weekly quota review.** Check Neon CU-hours and egress, API-host
    instance-hours and bandwidth, Firebase DAU, and Vercel usage against the
    table in section 2. Reduce scheduler requests further before limits are hit.

### 10.1 Single-admin bootstrap and recovery

The project assumes **one administrator**. There is no second-admin assumption: this procedure must work when the sole admin is the only operator.

- **Access the owner holds:** Firebase project-owner access to the console (the same Firebase project as ordinary users) and direct database access to the deployed PostgreSQL (Neon) through the secret store or a protected operator session.
- **Bootstrap the first admin:** create the administrator's separate Firebase user record out-of-band (console or Admin SDK) with the owner-controlled email address, then insert the matching `admin_accounts` row (`firebase_uid`, email, role, `ACTIVE`, `created_by = 'bootstrap'`). Verify that an ordinary token cannot reach admin routes and that an admin token cannot act as an ordinary identity.
- **Recover a lost sole-admin mailbox:** in-band email-link recovery is impossible. From the Firebase project-owner console, create or reset the admin Firebase user identity, then run one audited one-off database procedure that inserts or updates the replacement `admin_accounts` row to the new `firebase_uid` and disables the old row. Write an `audit_events` entry (operator actor, action, old/new admin account id, reason, timestamp) with no secrets or unnecessary PII.
- **No automated self-service path:** there is no public admin signup, no second-admin requirement and no recovery code. This operator procedure is the only recovery path for a sole admin.
- **After recovery:** sign in with a fresh email link, confirm last-admin protection is active, and rotate the Firebase service account if it may have been exposed.

---

## 11. Open points

- **[UNRESOLVED]** Vercel Hobby bandwidth and build limits (not verified here).
- **[PROPOSED]** Exact job backoff, lease duration and dead-letter threshold.

---

## Sources

Verified against official documentation on 2026-12-05; Render and cron-job.org
re-verified 2026-12-06. Limits change.

- Neon plans: <https://neon.com/docs/introduction/plans>
- Neon connection pooling: <https://neon.com/docs/connect/connection-pooling>
- Neon `pg_cron`: <https://neon.com/docs/extensions/pg_cron>
- Firebase Auth limits: <https://firebase.google.com/docs/auth/limits>
- Firebase ID-token verification: <https://firebase.google.com/docs/auth/admin/verify-id-tokens>
- Identity Platform quotas and pricing: <https://cloud.google.com/identity-platform/quotas>, <https://cloud.google.com/identity-platform/pricing>
- Identity Platform multi-tenancy: <https://cloud.google.com/identity-platform/docs/multi-tenancy>
- Render free tier: <https://render.com/docs/free>
- cron-job.org: <https://cron-job.org/en/>, <https://help.cron-job.org/>
- Vercel cron usage and pricing: <https://vercel.com/docs/cron-jobs/usage-and-pricing>
- Vercel Hobby plan: <https://vercel.com/docs/plans/hobby>
- GitHub Actions `schedule`: <https://docs.github.com/en/actions/using-workflows/events-that-trigger-workflows#schedule>
- GitHub Actions billing: <https://docs.github.com/en/billing/managing-billing-for-github-actions>
- PostgreSQL `SELECT` / row locking: <https://www.postgresql.org/docs/current/sql-select.html>
- PgBouncer pooling modes: <https://www.pgbouncer.org/features.html>
- Prisma Migrate in production: <https://www.prisma.io/docs/orm/prisma-migrate/workflows/development-and-production>
