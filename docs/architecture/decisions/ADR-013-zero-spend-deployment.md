# ADR-013: Zero-Spend Deployment Topology

- **Status:** Confirmed direction (hosting, scheduler and no-backup scope for the portfolio project) / Proposed details
- **Date:** 2026-12-05 (corrected 2026-12-06; updated 2026-12-08)
- **Decision owner:** project owner (hosting, scheduler and backup scope) / architecture baseline (details)

## Context

The project has a hard zero-spend constraint: no paid subscriptions, custom
domain, unavoidable charges or automatic overages without explicit owner
approval. It is also a portfolio-scale demonstration, so occasional cold starts
and quota ceilings are acceptable where a production system would demand an SLA.
The target stack is a NestJS API, a Next.js web app, Neon PostgreSQL, Firebase
Authentication and a PostgreSQL-backed job table.

The owner has approved **Render Free** as the initial backend host and
**cron-job.org** as the scheduler that wakes the backend.

## Decision

Topology:

| Component | Service and plan | Role | Known constraint |
|---|---|---|---|
| API | **Render Free** (owner-approved) | NestJS REST API, job processing, mock payment | Spins down after 15 min idle; ~1 min wake; 750 instance hours/workspace/month; 0.1 CPU / 512 MB; ephemeral filesystem; no one-off jobs or shell. |
| Web | Vercel Hobby | Next.js App Router frontend | Provider hostname only; Hobby cron is too limited for a fine-grained backend tick |
| Database | Neon Free PostgreSQL | Sole application database for deployed data, jobs table; local development and testing use Docker PostgreSQL (owner, 2026-12-08) | 100 CU-hours/month; autosuspend; connection limits |
| Identity | Firebase Spark, **one project** | Ordinary identities and administrator user records | Admin authorization is local `AdminAccount`; public admin signup disabled |
| Scheduler | **cron-job.org** | Scheduled authenticated HTTPS POST to a protected backend endpoint | Wake-up trigger only; free service supports custom headers and a 1-minute minimum interval; 30-second execution timeout |
| Images | External gallery URLs | Product images | No image hosting or storage cost |

Supporting rules:

- **cron-job.org is a wake-up trigger, not the job processor.** The protected
  endpoint starts bounded processing in the existing backend process and
  acknowledges promptly (`202 Accepted` or `200 OK`). The response means the
  trigger was accepted, not that all jobs succeeded. If it cannot authenticate or
  accept the request, it returns `401`/`403`/`429`/`503` rather than falsely
  claiming acceptance.
- The cron request uses **POST**, a **protected HTTPS endpoint**, and a **secret
  custom header**. The secret is never placed in the URL or the repository.
- **Owner decision (2026-12-08):** two daily scheduler requests, the second
  approximately 2–5 minutes after the first as a fallback. Request-triggered
  reconciliation runs alongside scheduled recovery, and due work is persisted
  and processed in bounded batches. The exact clock times are an operational
  setting, not an open product decision. Execution is best-effort: a cold start
  may make both requests fail, and later runs recover the backlog.
- There is **no queue plugin, no separate worker deployment and no separate
  worker service**. PostgreSQL stores durable job records; processing uses
  leases/claims, idempotency, bounded batches and retry/recovery.
- External images are linked, never uploaded or proxied through the application.
- The deployment keeps a practical local/demo fallback using Docker Compose.
- No component may be configured to auto-upgrade or auto-pay; quotas are
  monitored rather than overage-billed.
- Neon, the API host and cron-job.org are pinned to one supported region where
  the provider allows it (owner confirms which).
- **Owner decision (2026-12-08):** the project does **not** implement backups,
  offsite storage, retention policies or disaster recovery. Data loss is an
  accepted risk for this portfolio project. Neon Free's 6 h PITR and single
  manual snapshot are residual provider capabilities, not a project backup
  strategy, and are not relied upon or guaranteed. Monitoring and quota
  alerting are still not designed here; their minimum shape is proposed in
  `operations-cost.md` §7.1 and §5.1.

## Alternatives considered

- **Oracle Always Free.** Rejected: card verification is required, and idle
  resources can be reclaimed.
- **Fly.io.** Rejected: payment details are required.
- **Koyeb / Railway / Cloud Run.** Rejected: each requires a card or credit
  commitment for the API workload.
- **Cloudflare Workers for the API.** Rejected: free-plan CPU limits do not fit a
  NestJS monolith or checkout transactions.
- **Vercel cron for the job tick.** Rejected: Hobby cron frequency is
  insufficient and it couples backend scheduling to the frontend deployment.
- **Neon Functions as scheduler.** Rejected by the owner: removed from the
  baseline.
- **Paid managed queue or worker.** Rejected by the zero-spend constraint.
- **Custom domain.** Rejected: provider hostnames are free and the owner has not
  approved a domain purchase.

## Consequences and trade-offs

- Cold starts add latency to the first API request after idle; acceptable for a
  demo, not for an SLA.
- Render's 750 hours and Neon's 100 CU-hours are shared monthly budgets; a busy
  month can exhaust them. Render suspends free services at the cap rather than
  billing when no payment method exists.
- Free tiers carry no availability guarantee and can change limits without
  notice; limits must be re-verified before deployment.
- cron-job.org gives a reliable external tick without a separate runtime, but it
  is a third-party dependency; a missed tick only delays the safety net because
  request-triggered dispatch still runs.
- Render Free has no one-off jobs or shell, so migrations must run from CI or
  another environment with `DIRECT_URL`, not from a Render one-off job.
- Firebase Spark quotas constrain authentication volume but are ample for a
  portfolio demo.
- **Data loss is an accepted risk (owner, 2026-12-08).** With no backups,
  offsite copies, retention policy or disaster recovery, a lost Neon project, an
  accidental destructive migration discovered late, or corruption beyond the
  PITR window loses orders, payment ledgers and deletion records permanently.
  Neon's 6 h PITR and single manual snapshot are residual provider capabilities,
  not a project backup strategy, and are not relied upon or guaranteed.
- Backups and DR are outside scope because this is a zero-spend portfolio
  project with no production data and no SLA: the storage, tooling, restore
  testing and operational surface would be disproportionate to the value at
  risk. This is an explicit owner decision, not an oversight.

## Informational: backup and recovery in a production deployment

The following is guidance only. It is **not** a decision, a provider choice, a
target, or a deferred implementation task for this project.

A production deployment of this system would typically add automated,
encrypted offsite PostgreSQL backups, a retention schedule, periodic restore
testing, and a documented recovery procedure with named owners. The point is
that recovery is rehearsed, not merely configured. None of this is planned or
required here.

## Evidence

- `docs/architecture/README.md` and provider links
- `.planning/REQUIREMENTS.md` (OPS-05, OPS-06)
- `.planning/PROJECT.md` (zero-spend budget and hosting constraints)
- `master-document.md` (hosting and zero-spend constraint)
- Render free tier: <https://render.com/docs/free>
- Vercel Hobby plan: <https://vercel.com/docs/plans/hobby>
- Neon plans: <https://neon.com/docs/introduction/plans>
- cron-job.org FAQ: <https://cron-job.org/en/faq>
- Firebase Auth limits and pricing: <https://firebase.google.com/docs/auth/limits>,
  <https://firebase.google.com/pricing>

## Follow-up / approval required

- Re-verify every free-tier limit immediately before deployment; they are
  time-sensitive.
- Decide quota-monitoring, graceful degradation and the alerting channel
  (`operations-cost.md` §7.1).
- Confirm the single region for Neon, Render and cron-job.org.
