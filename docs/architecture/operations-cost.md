# Operations and Cost

**Status:** proposed for owner review (architecture baseline). Not an approved
deployment plan.
**Date:** 2026-12-05
**Related:** [`README.md`](README.md), [`system-architecture.md`](system-architecture.md),
[`security-reliability.md`](security-reliability.md),
[`decisions/ADR-001-firebase-authentication.md`](decisions/ADR-001-firebase-authentication.md),
[`decisions/ADR-002-separate-admin-firebase-project.md`](decisions/ADR-002-separate-admin-firebase-project.md),
[`../operations/local-development.md`](../operations/local-development.md)

Labels follow the baseline convention: **[CONFIRMED]** is an owner decision or
accepted requirement, **[PROPOSED]** is a recommendation awaiting approval,
**[UNRESOLVED]** is a missing input or genuine owner decision.

> Free-tier limits were recorded against provider documentation on 2026-12-05
> and are subject to change. Re-verify every number before deployment. This
> design targets a portfolio-scale demonstration, not production-grade
> reliability.

---

## 1. Deployment topology

**Zero-spend is [CONFIRMED]:** no paid subscriptions, no unavoidable usage
charges, no automatic paid overages. The specific provider mapping below is the
target topology in the architecture brief; the baseline still marks it
[PROPOSED] pending owner approval.

| Layer | Target | Plan / shape | Notes |
|---|---|---|---|
| Web | Next.js App Router on **Vercel** | Hobby (free), provider hostname | No persistent process; cron at most once per day |
| API | NestJS (Docker) on **Render** **[PROPOSED, U-08]** | Free web service, no card | Single instance; sleeps after 15 min idle. Host selection is unresolved; see [`unresolved-decisions.md`](unresolved-decisions.md) U-08. |
| Database | **Neon** PostgreSQL | Free project | Sole application database; scale-to-zero |
| Identity | **Firebase Authentication** | Spark (ordinary project) + separate admin project | Email/password first |
| Scheduler | **Neon Function schedule trigger** | Free | HMAC heartbeat only; not a queue |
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
- **Pin one region.** The Neon project, the Neon Function and the API host are
  pinned to one supported region (owner confirms which) so the scheduler does
  not pay cross-region latency.

> **[UNRESOLVED] Render selection (U-08).** Earlier stack research excluded
> Render because of a master-document hosting constraint and recommended Cloud
> Run, which requires a card on file. The target brief proposes Render Free, but
> the owner has not confirmed it. Do not treat Render as approved until U-08 is
> resolved.

---

## 2. Service and free-tier limits

| Service | Limit (recorded 2026-12-05) | Consequence for this design | Source |
|---|---|---|---|
| **Neon Free** | 100 projects per account | One project (+ branches) is plenty | <https://neon.com/docs/introduction/plans> |
| | 10 branches per project | Keep production + a migration/test branch; no per-feature branching | same |
| | **100 CU-hours per project/month** | 0.25 CU awake = 400 h; 24/7 would exhaust it in ~17 days and suspend compute | same |
| | 1 GB storage per project | Store JSON/relational data only; never image bytes | same |
| | 5 GB egress per project/month | API responses are small; external images avoid the big transfer | same |
| | Scale-to-zero after 5 min idle | Cold start of a few hundred ms; enables the CU math below | same |
| | 6 h point-in-time recovery (PITR) | Recover mistakes within 6 h; take a manual snapshot before risky migrations | same |
| | 1 manual snapshot | Use it sparingly, e.g. before a destructive migration | same |
| | **Functions:** 10 active, 400 waiting capacity-hours, 1M invocations/project | A 15-min heartbeat is ~2,976 invocations/month; far below 1M | <https://neon.com/docs/compute/functions>, <https://neon.com/docs/compute/functions/triggers/overview> |
| **Firebase Spark / Identity Platform** | 3,000 DAU on the Identity Platform no-cost tier | Adequate for a demo marketplace | <https://cloud.google.com/identity-platform/quotas>, <https://cloud.google.com/identity-platform/pricing> |
| | SMS multi-factor **requires Blaze** | Do not promise SMS MFA on Spark; it is a paid upgrade | <https://firebase.google.com/docs/auth/limits> |
| | TOTP caveat | TOTP MFA is an Identity Platform capability; confirm it is actually exposed for these projects before requiring it. If not, admin security rests on isolation, disabled signup and strong credentials | <https://cloud.google.com/identity-platform/docs/multi-tenancy> |
| **Render Free** (if selected, U-08) | 512 MB RAM / 0.1 CPU | Fine for a demo NestJS API; no heavy in-process work | <https://render.com/docs/free> |
| | **750 instance-hours per workspace/month** | 31-day month = 744 h, so a continuously awake service uses ~99% of the allowance | same |
| | Sleeps after 15 min without traffic | Cold start on the next request; a 15-min heartbeat sits exactly on the sleep boundary and can race | same |
| | ~1 min wake time | First request after sleep is slow; health checks and the scheduler must tolerate it | same |
| | 5 GB bandwidth | JSON API traffic; images bypass Render | same |
| | 500 build minutes | Keep deploys infrequent; cache Docker layers | same |
| | No card on file | Exceeding limits **suspends** rather than bills | same |
| **Vercel Hobby** | Cron at most **once per day**; no persistent process | Vercel cannot host the worker or a fine-grained scheduler | <https://vercel.com/docs/cron-jobs/usage-and-pricing> |
| | Bandwidth/build limits | **[UNRESOLVED]** not verified here; read the Hobby plan page before relying on any number | <https://vercel.com/docs/plans/hobby> |
| **GitHub Actions** | `schedule` minimum interval 5 min | Usable as a fallback tick | <https://docs.github.com/en/actions/using-workflows/events-that-trigger-workflows#schedule> |
| | Scheduled workflows disabled after **60 days** of repository inactivity (public repos) | Fallback only; it silently stops | same |
| | Public repos: free standard runners | No billing risk for CI | <https://docs.github.com/en/billing/managing-billing-for-github-actions> |

> **Admin project cost:** the second Firebase project is another free project,
> but it doubles configuration and may consume its own DAU quota. Whether DAU is
> counted per project or aggregated across projects is **[UNRESOLVED]**; verify
> before relying on the 3,000 DAU figure.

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
it awake for roughly 5 minutes after each request. That gives the cadence
trade-off:

| Cadence | Awake per tick | Awake hours/month | CU-hours/month | Render hours/month | Effect |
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
- Neon Functions are billed in **Capacity-Hours** (10 active / 400 waiting per
  project per month on Free), not database CU-hours. A function that queries
  Postgres wakes compute and counts as database usage; the heartbeat's HTTP
  call to the API does not itself consume database CU-hours, but the API's
  subsequent query does. See <https://neon.com/docs/introduction/plans>.

**Cadence trade-off.** A 15-minute heartbeat buys near-continuous API
availability and a tight job safety net, but it uses almost all of the Render
allowance and roughly twice the Neon compute of a 30-minute cadence. A
30-minute cadence lets Render sleep and halves Neon burn, at the cost of up to
30 minutes of delay for safety-net jobs and a cold start per tick.
**[PROPOSED]** Start at 30 minutes, rely on request-triggered reconciliation for
latency, and move to 15 minutes only for a demo window where the quota headroom
has been checked.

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

1. The **Neon Function schedule trigger** invokes the deployed **Neon
   Function** on its cadence. The trigger, not the API, owns retries of the
   invocation.
2. The Function sends an **HMAC-authenticated POST** to the API's non-public
   dispatcher endpoint (`/internal/jobs/run`). It signs the exact method, path,
   timestamp and body it sends.
3. The Function forwards `X-Neon-Trigger-Invocation-Id` on every call and
   rejects invocations that lack trigger context, so a direct call to the
   Function cannot mint a heartbeat.
4. The API verifies the signature (shared secret, timestamp window,
   constant-time compare), rate-limits the endpoint, and records handled
   invocation IDs for de-duplication.
5. The Function relays the API's non-2xx status and `Retry-After` back to the
   trigger, so a `503`/`429` causes a trigger retry instead of a lost tick.

### 4.2 Delivery semantics

- **At-least-once**, with retries for up to **72 hours**. A tick can arrive more
  than once; the dispatcher must be idempotent.
- When the API cannot accept work (database unavailable, migration in progress,
  overloaded), it returns **503 with `Retry-After`** so the trigger backs off
  instead of hammering a cold or unhealthy service.
- **`X-Neon-Trigger-Invocation-Id`** is the idempotency key for a tick. Record
  handled invocation IDs (or make the claim logic naturally idempotent) so a
  replay does not double-process.

### 4.3 No queue semantics

The trigger **carries no job payload**. It is a tick, not a message. All work
lives in the `jobs` table, written in the same transaction as the business change
(transactional outbox). A tick merely asks the API to drain due work.

Dispatcher loop (see [`diagrams/flow-background-jobs.mmd`](diagrams/flow-background-jobs.mmd)):

1. Reap expired leases.
2. Claim due jobs with `SELECT … FOR UPDATE SKIP LOCKED` and a lease, within a
   bounded max-jobs/max-time budget per tick so one heartbeat cannot run
   unbounded work on a 512 MB instance.
3. Process each job idempotently (Firebase identity deletion, payment
   reconciliation, refund). Payloads carry local IDs
   only, never provider UIDs, emails or subjects.
4. Mark succeeded with `completed_at`, or reschedule with capped exponential
   backoff and jitter; exhausted jobs become `DEAD_LETTER`.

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

---

## 5. Migrations and connection modes

| Concern | Setting |
|---|---|
| Runtime queries | `DATABASE_URL` → Neon **pooled** endpoint (PgBouncer **transaction** mode) |
| Migrations | `DIRECT_URL` → Neon **direct/unpooled** endpoint, run by `prisma migrate deploy` |
| Migration timing | A **separate job/step**, never the app's start command |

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
  and can leave the API half-up. A one-shot migration job runs
  `pnpm --filter @ecom-v1/api db:deploy` with `DIRECT_URL`, then the API
  redeploys.
- **Take a manual snapshot before a destructive migration** (only one snapshot is
  available on Free; 6 h PITR is the other safety net).
- Never paste real connection strings into issues, logs or committed files. See
  [`../operations/local-development.md`](../operations/local-development.md) for
  the local entrypoint.

### 5.1 Backup and restore

- **RPO/RTO are not yet approved** ([UNRESOLVED U-14](unresolved-decisions.md)).
  The interim stance is Neon's 6 h PITR plus the single manual snapshot taken
  before a destructive migration.
- **[PROPOSED]** A scheduled encrypted logical dump off Neon, plus a documented
  and rehearsed restore drill. A 6 h PITR window and an untested snapshot are
  not sufficient for the "no data loss" invariant (orders, payments,
  tombstones). The destination, dump retention and RPO/RTO are U-14.
- Record the date and result of the last successful restore drill in this
  runbook. No legal retention period is implied by the dump retention.

---

## 6. Environment and secrets

| Variable | Kind | Secret? | Where | Notes |
|---|---|---|---|---|
| `DATABASE_URL` | Pooled Neon URL | **Yes** | Render env | Runtime only; PgBouncer transaction mode |
| `DIRECT_URL` | Unpooled Neon URL | **Yes** | Migration job only | Never injected into the long-running API |
| `FIREBASE_ORDINARY_PROJECT_ID` | Project ID | No | API/web | Ordinary identities |
| `FIREBASE_ADMIN_PROJECT_ID` | Project ID | No | API/web | Admin identities |
| `FIREBASE_*_SERVICE_ACCOUNT` | Service-account JSON | **Yes** | Render secret env | One per project; never committed |
| `NEXT_PUBLIC_FIREBASE_*` | Client config | No (public by design) | Vercel env | API keys are identifiers, not secrets; restrict with authorized domains |
| `SCHEDULER_HMAC_SECRET` | Shared secret | **Yes** | Neon Function + Render | Verify signature and timestamp |
| `TOMBSTONE_SECRET` | HMAC key | **Yes** | Render | Keyed permanent tombstone; reject placeholders in production |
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
- The HMAC secret is shared by exactly two systems; rotate with a dual-accept
  window (accept old and new briefly), then remove the old value.

---

## 7. Availability and failure modes

| Failure | Impact | Mitigation | Residual risk |
|---|---|---|---|
| **Firebase ordinary down** | Sign-in fails; token verification may fail for all authenticated API calls | Fail closed; Admin SDK caches Google public keys, so already-issued tokens may still verify while cached, but **login and key rotation do not work** from cache; surface a clear 503 | Users locked out until recovery |
| **Firebase admin down** | Admin console unusable; ordinary flows unaffected | Same as above; isolated project limits blast radius | Admin lockout |
| **Neon down / suspended** | API unavailable (sole database); readiness returns 503; scheduler gets 503 + `Retry-After` | Retry, PITR, snapshot; no HA on Free | Full outage until Neon recovers or quota resets |
| **API host down or asleep** (Render Free proposed, U-08) | API unavailable or ~1 min cold start; scheduler tick fails then retries | Health checks, heartbeat retry, expect cold start in the demo path | Latency; no second instance |
| **Vercel down** | Web unavailable; API still reachable directly | None needed for the API | Web outage only |
| **Scheduler down** | Safety-net jobs delayed; no periodic drain | Manual HMAC invocation; request-triggered reconciliation still handles payment inquiries | Orphaned jobs until manual run |
| **HMAC secret mismatch** | Every tick 401s silently | Monitor dispatcher auth failures; rotate carefully | Jobs stall |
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
  the HMAC and notifies by email/webhook.
- **Alerts:** API `/health/ready` failure; dispatcher `401`/HMAC failures;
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
| **SMS MFA** | Requiring SMS second factor | Forces Blaze | Use TOTP/email or accept no MFA on Spark | Required |
| **Neon overage/suspension** | >100 CU-h or >5 GB egress | Compute suspends until reset | 30-min cadence, no keep-alive pings, no image bytes, monitor | Required for paid |
| **Render 750 h suspension** | A service kept awake all month or multiple services | API suspended until next month | Single service; let it sleep; monitor instance-hours | Required for paid |
| **Vercel limits** | Heavy builds or bandwidth | Deploy/cron blocked | Daily cron only; static-heavy pages | Required for Pro |
| **Egress** | Large responses or logs | Neon/Render 5 GB caps | External images; paginate; compress | Monitor |
| **Build minutes** | Frequent redeploys | Render 500-min cap | Deploy from CI artefacts; cache layers | Monitor |
| **Admin project** | Second Firebase project | Extra config and possible DAU | Minimal admin accounts; monitor quota | Required for Blaze |

**Card-on-file nuance:** with no payment method, Neon and Render **suspend**
rather than bill when limits are exceeded. That is a safety property, not a
promise of uptime. Verify the account really has no card: if one is ever added,
overages can become charges. Firebase and Vercel can also bill once upgraded.
"Do not assume a free tier is permanent" applies to every row above.

---

## 9. Acceptable compromises

For a portfolio project, the following are acceptable **[PROPOSED]**:

- Cold starts (Render ~1 min, Neon a few hundred ms).
- A 15–30 minute background safety net rather than near-real-time jobs.
- Single region, single database, single API instance.
- No high availability, no SLA, no autoscaling.
- Occasional planned downtime during deploys and migrations.
- External image hosts with placeholder fallbacks.
- Admin onboarding being manual.

Unacceptable even at portfolio scale **[CONFIRMED invariants]**:

- **Overselling** stock.
- **Double charging** (idempotency broken).
- **Data loss** (orders, payments, tombstones).
- **Stale-token access** after deletion/suspension (local denial must win).
- **Silent payment failure** (unknown must never be reported as failed or
  succeeded).
- **Unrecoverable deletion** (identity/tombstone inconsistency).

Cost cutting never justifies any of these.

---

## 10. Operational runbook

All commands are examples; substitute real values from the platform dashboards
and never echo secrets.

1. **Provision the database.** Create the Neon project, note the pooled and
   direct connection strings, and create the production branch. Keep image bytes
   out of the database.
2. **Configure Firebase projects.** Create the ordinary project and the separate
   admin project. Enable email/password for ordinary users. In the admin project,
   **disable public signup**. Download both Admin service accounts.
3. **Create the first admin.** Create the admin Firebase user out-of-band with
   the Admin SDK (or console), then provision the local `admin_accounts` row.
   Verify no ordinary token can reach admin routes.
4. **Snapshot and run the expand migration first.** Take the manual snapshot
   only if the change is destructive. From protected CI or the operator's
   secret store (never inline in a shell), run
   `pnpm --filter @ecom-v1/api db:deploy` with `DIRECT_URL` injected as an
   environment secret. Migrations are expand/contract: this step adds only
   backwards-compatible schema.
5. **Deploy the API.** Build the Docker image, set every secret from section 6,
   configure the health check on `/health/ready`, and deploy to the selected
   host (Render Free is **[PROPOSED, U-08]**). Never run migrations in the start
   command.
6. **Deploy the web app to Vercel.** Set the public Firebase configs and the API
   base URL, add the Vercel origin to `CORS_ORIGINS`, and restrict Firebase API
   keys to authorized domains.
7. **Run the contract migration later.** After the new API is verified and old
   instances are drained, run the second migration that removes the old schema.
   Never combine expand and contract in one deploy.
8. **Configure the scheduler.** Create the Neon Function and its schedule
   trigger, store the same HMAC secret on both sides, forward the invocation ID,
   and point it at the dispatcher endpoint.
9. **Verify scheduler liveness.** Invoke the function manually (or send a
   signed HMAC request from the operator shell); confirm the invocation ID is
   recorded, due jobs drain within the bounded tick, and the response reports a
   processed count. Confirm a 503 + `Retry-After` when the database is
   unavailable, and that the trigger retries it. Repeat the manual check if
   alerting reports scheduler staleness.
10. **Rotate secrets.** Add the new value alongside the old, deploy, verify, then
    remove the old and revoke it. Do the same for the Firebase service accounts.
    The tombstone key rotates only with the dual-read/re-hash migration.
11. **Reconcile dead-letter jobs.** Query jobs that exhausted backoff or have
    expired leases, inspect their sanitized error class, and re-drive them
    idempotently or mark them with an audited outcome. Never blind-retry a
    payment job without checking the attempt ledger.
12. **Inspect audit.** Review the append-only privileged-action audit for admin
    actor, action, resource and non-PII detail. Confirm no secret or PII leaked
    into the detail payload.
13. **Weekly quota review.** Check Neon CU-hours and egress, API-host
    instance-hours and bandwidth, Firebase DAU, and Vercel usage against the
    table in section 2. Lower the scheduler cadence before limits are hit.

---

## 11. Open points

- **[UNRESOLVED]** Owner confirmation of Render Free versus the earlier
  master-document hosting constraint.
- **[UNRESOLVED]** Vercel Hobby bandwidth and build limits (not verified here).
- **[UNRESOLVED]** Whether Firebase DAU is counted per project or aggregated
  across the ordinary and admin projects.
- **[UNRESOLVED]** TOTP MFA availability on the chosen Firebase/Identity
  Platform setup.
- **[PROPOSED]** Final scheduler cadence (15 vs 30 minutes) and the exact HMAC
  timestamp window.
- **[PROPOSED]** Exact job backoff, lease duration and dead-letter threshold.

---

## Sources

Verified against official documentation on 2026-12-05; limits change.

- Neon plans: <https://neon.com/docs/introduction/plans>
- Neon Functions: <https://neon.com/docs/compute/functions>
- Neon triggers: <https://neon.com/docs/compute/functions/triggers/overview>
- Neon connection pooling: <https://neon.com/docs/connect/connection-pooling>
- Neon `pg_cron`: <https://neon.com/docs/extensions/pg_cron>
- Firebase Auth limits: <https://firebase.google.com/docs/auth/limits>
- Firebase ID-token verification: <https://firebase.google.com/docs/auth/admin/verify-id-tokens>
- Identity Platform quotas and pricing: <https://cloud.google.com/identity-platform/quotas>, <https://cloud.google.com/identity-platform/pricing>
- Identity Platform multi-tenancy: <https://cloud.google.com/identity-platform/docs/multi-tenancy>
- Render free tier: <https://render.com/docs/free>
- Vercel cron usage and pricing: <https://vercel.com/docs/cron-jobs/usage-and-pricing>
- Vercel Hobby plan: <https://vercel.com/docs/plans/hobby>
- GitHub Actions `schedule`: <https://docs.github.com/en/actions/using-workflows/events-that-trigger-workflows#schedule>
- GitHub Actions billing: <https://docs.github.com/en/billing/managing-billing-for-github-actions>
- PostgreSQL `SELECT` / row locking: <https://www.postgresql.org/docs/current/sql-select.html>
- PgBouncer pooling modes: <https://www.pgbouncer.org/features.html>
- Prisma Migrate in production: <https://www.prisma.io/docs/orm/prisma-migrate/workflows/development-and-production>
