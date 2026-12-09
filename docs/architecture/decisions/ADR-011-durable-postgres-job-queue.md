# ADR-011: Durable PostgreSQL Jobs with a cron-job.org Wake-Up Trigger

- **Status:** Confirmed direction (owner-approved execution model, scheduler, admin dashboard and code organisation)
- **Date:** 2026-12-05 (corrected 2026-12-06; updated 2026-12-08)
- **Decision owner:** project owner (execution model, scheduler and admin dashboard) / architecture baseline (details and code-organisation recommendation)

## Context

Several workflows must survive a request crash and retry later: payment
reconciliation, refund processing and Firebase identity deletion. The
zero-spend constraint rules out a paid queue, a queue plugin and an always-on
worker. PostgreSQL is already the transactional source of truth, so a jobs table
written in the same transaction as the business change gives at-least-once
delivery without a second system. Handlers must therefore be idempotent.

The API runs on Render Free, which spins down after 15 minutes without inbound
traffic and may restart or terminate the process at any time. The scheduler must
therefore wake the existing backend, not run a separate worker.

## Decision

Confirmed direction:

1. Background execution is **custom application logic in the existing backend
   application**. There is no queue plugin, no separate worker deployment and no
   separate worker service.
2. PostgreSQL stores durable job records and their processing state.
3. A `jobs` table acts as a transactional outbox: a job is inserted in the same
   transaction as the business change it represents.
4. **cron-job.org** makes scheduled authenticated HTTP requests to the backend.
   It is a wake-up/dispatch trigger, not the job processor.
5. The cron request targets a **protected HTTPS endpoint**, using **POST** and a
   **secret custom header**. The secret is never placed in the URL or the
   repository.
6. **Owner decision (2026-12-08):** the scheduler makes **two daily requests**,
   the **second approximately 2–5 minutes after the first** as a fallback.
   Request-triggered reconciliation runs **alongside** scheduled recovery: due
   work is persisted in PostgreSQL and processed in bounded batches, and a
   request after commit may drain it earlier. The exact clock times are an
   **operational setting**, not an open product decision. Execution is
   **best-effort, not guaranteed**: a Render cold start may make both scheduled
   requests fail, and later runs provide recovery (M4 best-effort cold-start
   recovery, accepted). Do not add unnecessary frequent polling.
7. Payment inquiry is retried until **six attempts or 24 hours**, whichever comes
   first, then moves to **evidence-backed manual review** (owner, 2026-12-08; see
   U-15). No additional administrator powers are implied.
8. The protected endpoint starts bounded processing in the existing backend
   process and acknowledges the request promptly: a quick `202 Accepted` or an
   appropriate `200 OK`. The response means the **trigger was accepted**, not
   that all jobs succeeded.
9. If the endpoint cannot authenticate or accept the request, it must **not
   falsely claim acceptance**. It returns `401`/`403` for a bad secret, `429`
   when rate-limited, or `503` when it cannot process.
10. Processing uses database-backed leases/claims, idempotency, bounded batches
    and retry/recovery logic.
11. Assume the host may sleep, restart or terminate the process at any point.
    Interrupted work must be recoverable from PostgreSQL.
12. Concurrent or repeated cron requests must not cause duplicate processing.
13. There is no architectural `bg-module` and no separate background module.
    Ordinary internal services/functions are fine for code organisation; they
    are not a separate service. The code-organisation recommendation below keeps
    a single Jobs module with internal services.
14. Request-triggered dispatch after commit remains for low latency; the cron
    tick is a safety net.
15. `pg_cron` is not relied on. A GitHub Actions scheduled workflow is at most a
    fallback, because schedules can be delayed and are disabled after
    repository inactivity.
16. Completed jobs are retained 30 days; dead-letter rows 90 days after manual
    resolution [PROPOSED operational retention, not a legal period].

Proposed mechanics:

- Columns include `id`, `type`, `idempotency_key`, `status`, `attempts`,
  `max_attempts`, `run_at`, `lease_expires_at`, `locked_by`, `last_error`,
  `payload`, `created_at`, `updated_at`, `completed_at`, with a unique
  constraint on `(type, idempotency_key)`.
- Workers claim due rows with `FOR UPDATE SKIP LOCKED`, set a lease, and process
  outside the claim transaction.
- A reaper reclaims expired leases; a crashed worker must not strand a job.
- Retries use capped exponential backoff with jitter. Exhausted jobs move to a
  dead-letter state for manual inspection rather than retrying forever.
- Every handler is idempotent and guarded by the current business state, so
  duplicate delivery is harmless. Job payloads carry local IDs only, never
  provider UIDs, emails or subjects.
- Job `status` is `PENDING`, `RUNNING`, `SUCCEEDED`, `FAILED` or `DEAD_LETTER`;
  terminal rows set `completed_at`. Each tick is bounded by a max-jobs/max-time
  budget.

## Background job inventory

Grounded in the actual Stage 1 requirements. Work that belongs in an ordinary
request is not listed as a job.

| Job | Purpose / trigger | Schedule or request trigger | Batch / time limit | Retry, backoff, idempotency | Lease / crash recovery | External provider | Render asleep / unavailable | Admin / manual path |
|---|---|---|---|---|---|---|---|---|
| `FIREBASE_DELETE_IDENTITY` | Complete external Firebase user deletion after a local deletion. Enqueued by the deletion transaction (or crash-recovery scan) when the synchronous attempt failed. | Cron tick; also drained on request-triggered dispatch. | Small bounded batch (for example 10) within the tick budget. | Capped exponential backoff + jitter; idempotent because `user-not-found` is success and the local deletion marker is authoritative. | Lease expiry returns the job; the identity row records pending deletion. | Firebase Admin SDK. | Job waits; local access stays denied; external identity may remain up to roughly a day or longer. | Dead-letter is inspected and retried by an admin; audited. |
| `PAYMENT_RECONCILE` | Resolve an `UNKNOWN` payment attempt by inquiry, and recover a stale undispatched `INITIATED` attempt. Enqueued by checkout T1 and by an `UNKNOWN` T2. | Cron tick; customer inquiry; request-triggered dispatch. | Bounded batch; inquiry has a timeout. | Inquiry is authoritative only on a definite result; inconclusive reschedules with backoff. Guarded transitions make replay safe. | Lease expiry re-claims; `dispatched_at` prevents charging without the dispatch marker. | Mock gateway (in-process). | Job waits; order stays `PENDING_PAYMENT`; stock held. | Inquiry stops at six attempts or 24 hours (whichever first), then audited manual review with evidence; no additional admin powers (owner, 2026-12-08). Stock is held until a proven failure (U-16 resolved). |
| `REFUND_PROCESS` | Call the idempotent mock refund for a requested cancellation. Enqueued by the paid-cancellation request. | Cron tick; request-triggered dispatch. | Bounded batch. | Deterministic mock outcome per refund key; guarded refund/order transition; `UNKNOWN` reconciles rather than duplicating. | Lease expiry re-claims; the refund row is the durable state. | Mock gateway (in-process). | Job waits; order stays `PAID`; shipment blocked by the pending refund. | Definite failure or exhaustion needs an audited manual review; no additional admin powers (owner, 2026-12-08). |
| `NOTIFICATION_FANOUT` | Re-resolve in-app notification recipients for a large fan-out (for example gallery-asset deletion or an all-administrator alert) and insert rows idempotently. Enqueued in the same transaction as the business change by the Notifications service. | Cron tick; request-triggered dispatch. | Bounded batch. | Unique `(recipient_kind, recipient_id, dedupe_key)` plus `ON CONFLICT DO NOTHING`; replay-safe. | Lease expiry re-claims; recipients are re-resolved from PostgreSQL on each run, so replay is safe. | None (in-app only). | Job waits; notifications are delayed, not lost. | Dead-letter is inspected and retried by an admin; audited. |
| `NOTIFICATION_PURGE` | Delete notifications older than the current retention setting in bounded batches. Enqueued by the dispatcher schedule (or run as dispatcher housekeeping). | Cron tick. | Bounded batch. | Idempotent delete on `created_at < now() - retention_days`; safe to replay. | Lease expiry re-claims; the next run continues. | None. | Job waits; old rows persist until the next run. | Retention changes are audited in the admin settings API. |

Work that stays synchronous in the request: cart mutation, checkout T1/T2,
ordinary order transitions, inventory adjustment, account/store closure
transactions, and admin actions. The dispatcher's own lease reaping is part of a
tick, not a separate job.

## Code organisation: separate modules vs internal services

The owner asked whether the job system should be split into separate modules or
kept as internal services. This is a structural question, not a deployment one:
either way there is one backend process and no separate worker.

**Option A — separate jobs modules.** A `JobsModule` for dispatch, a
`JobHandlersModule` for every handler, and a `JobsAdminModule` for the dashboard
and manual controls, each with its own providers and dependencies.

- Strengths: sharp boundaries, a handler cannot accidentally depend on
  dispatcher internals, and each module is easy to test in isolation.
- Weaknesses: handler code drifts away from the domain it serves; several
  modules end up importing each other's providers; the extra indirection buys
  little when the whole system is one process with a shared database.

**Option B — one Jobs module with internal services.** A single `JobsModule`
containing a dispatcher, a handler registry, and an admin query/trigger service.
Handler implementations live in their owning domain modules and register
themselves with the registry. No separate deployment, worker or runtime.

- Strengths: one place owns the queue lifecycle (claim, lease, retry,
  dead-letter), while each handler stays close to its domain state and
  transactions. The registry keeps dispatch decoupled from handler
  implementations, and the admin service reuses the same query path as the
  dashboard.
- Weaknesses: the module can grow large if handler code is not disciplined about
  staying in its domain module; the registry contract must be explicit.

**Decision (owner, 2026-12-09; U-20 resolved): Option B.** One Jobs module with
internal services (dispatcher, handler registry, admin query/trigger service),
handler implementations owned by their domain modules, and no separate
deployment or worker. This matches the confirmed "custom logic in the existing
backend" direction and keeps handlers beside the business state they guard.

**Decision (owner, 2026-12-09; U-20 resolved).** The owner approved Option B; no further approval is pending for this structural choice.

## Administrative background-processes dashboard

**Confirmed requirement (owner, 2026-12-08).** The admin console has a
dedicated background-processes section. It is a real operational view, not a
simple log list. It shows:

- **Scheduler status** and the last trigger, including whether the scheduler is
  healthy and when it last fired.
- **Trigger history:** time, source (`cron`, `request` or `admin`), whether the
  request was accepted or rejected, processed count, and duration.
- **Queue health:** pending, running and dead-letter counts.
- **A filterable job list**, for example by type, status and time.
- **Job detail:** attempts, current lease, a sanitized error class, and a
  redacted payload view.
- **Manual trigger**, rate-limited and audited, plus **dead-letter retry/
  re-drive**, audited.

The dashboard must **not** expose secrets, provider UIDs, emails or raw
payloads. Payloads are redacted at the query boundary, not only in the UI, and
the error column shows an error class rather than raw provider text.

## Alternatives considered

- **In-memory queue or `setTimeout`.** Rejected: work is lost on restart.
- **Always-on worker process.** Rejected: exceeds the zero-spend envelope.
- **Paid managed queue (SQS, Upstash QStash, etc.).** Rejected: violates the
  zero-spend constraint.
- **Queue plugin.** Rejected by the owner: custom logic in the existing backend.
- **`pg_cron` as the scheduler.** Rejected: reliability across Neon compute
  autosuspend is not established.
- **GitHub Actions as the scheduler.** Rejected as primary: schedules are
  best-effort and disabled after inactivity.
- **Vercel cron.** Rejected as the backend trigger: it belongs to the web
  deployment and Hobby limits do not support a fine-grained cadence.
- **Neon Functions.** Removed from the baseline by the owner's decision.
- **cron-job.org.** Selected: free, supports custom headers, POST and
  minute-level schedules.

## Consequences and trade-offs

- Exactly-once is not promised; at-least-once plus idempotent handlers is the
  contract.
- Execution is best-effort, not guaranteed. A cold start can make both
  scheduled requests fail; the durable rows are recovered on a later run.
  M4 best-effort cold-start recovery is accepted.
- Job latency can be up to the schedule interval when no request triggers
  reconciliation; request-triggered reconciliation reduces it.
- The endpoint response is an acknowledgement, not a completion report; the
  `jobs` table is the truth.
- A single dispatcher endpoint is a security-sensitive surface and needs a
  secret-header check, constant-time comparison, rate limiting and replay
  resistance.
- If cron-job.org is unavailable, request-triggered work still runs and the
  backlog drains on the next tick.
- Render sleeping means a tick may pay a cold-start cost; the endpoint should
  still acknowledge within the cron provider's timeout.
- The admin dashboard widens the admin surface: every query must redact
  payloads, and every manual action must be audited and rate-limited.

## Evidence

- `docs/architecture/README.md`
- `docs/architecture/diagrams/flow-background-jobs.mmd`
- `.planning/REQUIREMENTS.md` (OPS-05, Stage 2 durability expectations)
- `.planning/PROJECT.md` (zero-spend hosting constraint)
- cron-job.org docs: <https://cron-job.org/en/faq>,
  <https://docs.cron-job.org/creating-cron-jobs.html>
- Render free tier: <https://render.com/docs/free>
- PostgreSQL `SELECT` locking (`SKIP LOCKED`):
  <https://www.postgresql.org/docs/current/sql-select.html>
- Transactional outbox:
  <https://microservices.io/patterns/data/transactional-outbox.html>

## Follow-up / approval required

- **Resolved (owner, 2026-12-09; U-20):** code organisation is one Jobs module
  with internal services; handlers are owned by domain modules; there is no
  separate worker or deployment.
- Approve the endpoint authentication details (header name, timestamp/replay
  window) and the dispatcher rate limits.
- Decide completed-job retention, dead-letter ownership and alerting.
- Evidence standard and customer/merchant messaging for an unresolved payment:
  **resolved** (U-15, owner 2026-12-08) and defined in ADR-010. Still open: the
  exact typed-proof representation for evidence-backed manual review.
