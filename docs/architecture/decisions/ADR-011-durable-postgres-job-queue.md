# ADR-011: Durable PostgreSQL Job Queue

- **Status:** Proposed (Neon Functions verified but not approved)
- **Date:** 2026-12-05
- **Decision owner:** architecture baseline (proposed); owner approval required

## Context

Several workflows must survive a request crash and retry later: payment reconciliation, refund processing and Firebase identity deletion. The zero-spend constraint rules out a paid queue and an always-on worker. PostgreSQL is already the transactional source of truth, so a jobs table written in the same transaction as the business change gives at-least-once delivery without a second system. Handlers must therefore be idempotent.

## Decision

Proposed design:

1. A `jobs` table acts as a transactional outbox. A job is inserted in the same transaction as the business change it represents.
2. Columns include `id`, `type`, `idempotency_key`, `status`, `attempts`, `run_at`, `lease_expires_at`, `last_error`, `payload`, `created_at` and `completed_at`, with a unique constraint on `(type, idempotency_key)`.
3. Workers claim due rows with `FOR UPDATE SKIP LOCKED`, set a lease, and process outside the claim transaction.
4. A reaper reclaims expired leases; a crashed worker must not strand a job.
5. Retries use capped exponential backoff with jitter. Exhausted jobs move to a dead-letter state for manual inspection rather than retrying forever.
6. Every handler is idempotent and guarded by the current business state, so duplicate delivery is harmless. Job payloads carry local IDs only, never provider UIDs, emails or subjects.
7. Job `status` is `PENDING`, `RUNNING`, `SUCCEEDED`, `FAILED` or `DEAD_LETTER`; terminal rows set `completed_at`. Each tick is bounded by a max-jobs/max-time budget.
8. A Neon Function schedule trigger invokes a deployed Neon Function on a fixed cadence; that function posts an HMAC-authenticated heartbeat to a non-public dispatcher endpoint. The function forwards `X-Neon-Trigger-Invocation-Id`, signs the exact request, relays non-2xx/`Retry-After` to the trigger, and rejects invocations without trigger context. The trigger fires even when the Postgres compute is scaled to zero; a cold start may wake the compute. The brief specifies 15 minutes; `operations-cost.md` proposes starting at 30 minutes because a 15-minute tick sits on the API host's sleep boundary and nearly exhausts its 750-hour monthly allowance. The cadence and host remain open owner decisions (U-08).
9. Request-triggered reconciliation runs immediately after relevant writes for low latency; the schedule is a backstop, not the primary path.
10. No always-on worker, in-memory queue or paid queue is adopted.
11. `pg_cron` is not relied on because its scheduling is not dependable across Neon compute suspension and it has not been verified for this use.
12. A GitHub Actions scheduled workflow is at most a fallback: schedules can be delayed and are disabled after repository inactivity, so it cannot be the sole trigger.
13. Completed jobs are retained 30 days; dead-letter rows 90 days after manual resolution [PROPOSED operational retention, not a legal period].

## Alternatives considered

- **In-memory queue or `setTimeout`.** Rejected: work is lost on restart and does not survive deployment.
- **Always-on worker process.** Rejected: exceeds the zero-spend and free-tier envelope and adds an idle service.
- **Paid managed queue (SQS, Upstash QStash, etc.).** Rejected: violates the zero-spend constraint.
- **`pg_cron` as the scheduler.** Rejected: reliability across compute autosuspend is not established; the extension is available but not a dependable trigger.
- **GitHub Actions as the scheduler.** Rejected as primary: scheduled runs are best-effort, can be delayed, and are disabled after inactivity.
- **Vercel cron.** Rejected as the backend trigger: it belongs to the web deployment and Hobby limits do not support a 15-minute cadence.
- **Cloudflare cron/Workers.** Rejected: would add a third runtime and CPU limits constrain the work.
- **Neon Function schedule trigger.** Selected as the proposed safety net; verified against Neon documentation, not yet owner-approved.

## Consequences and trade-offs

- Exactly-once is not promised; at-least-once plus idempotent handlers is the contract.
- Job latency can be up to the schedule interval when no request triggers reconciliation.
- The jobs table grows unless completed rows are archived; retention must be decided.
- A single dispatcher endpoint becomes a security-sensitive surface and needs HMAC verification and replay protection.
- If the schedule trigger is unavailable, request-triggered work still runs and backlog drains on the next tick.

## Evidence

- `docs/architecture/README.md` — proposed background-work design (line 47) and external links.
- `docs/architecture/diagrams/flow-background-jobs.mmd` — HMAC tick, reaper, claim, handler outcomes.
- `.planning/REQUIREMENTS.md` — OPS-05 (CI/CD) and Stage 2 durability expectations.
- `.planning/PROJECT.md` — zero-spend hosting constraint.
- Neon Functions and triggers: <https://neon.com/docs/compute/functions/triggers/overview>.
- Neon `pg_cron`: <https://neon.com/docs/extensions/pg_cron>.
- PostgreSQL `SELECT` locking (`SKIP LOCKED`): <https://www.postgresql.org/docs/current/sql-select.html>.
- Transactional outbox: <https://microservices.io/patterns/data/transactional-outbox.html>.
- Exponential backoff and jitter: <https://aws.amazon.com/blogs/architecture/exponential-backoff-and-jitter/>.
- GitHub Actions schedule caveats: <https://docs.github.com/en/actions/using-workflows/events-that-trigger-workflows#schedule>.

## Follow-up / approval required

- Owner must approve the Neon Function schedule trigger and the dispatcher endpoint exposure model.
- Decide completed-job retention, dead-letter ownership and alerting.
- Confirm the scheduler cadence (15 vs 30 minutes, U-08) and the HMAC/replay-protection details before implementation.
