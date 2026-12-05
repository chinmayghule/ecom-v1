# ADR-013: Zero-Spend Deployment Topology

- **Status:** Proposed (cost and operations approval)
- **Date:** 2026-12-05
- **Decision owner:** architecture baseline (proposed); owner approval required

## Context

The project has a hard zero-spend constraint: no paid subscriptions, custom domain, unavoidable charges or automatic overages without explicit owner approval. It is also a portfolio-scale demonstration, so occasional cold starts and quota ceilings are acceptable where a production system would demand an SLA. The target stack is a NestJS API, a Next.js web app, Neon PostgreSQL, two Firebase projects and a PostgreSQL-backed job queue.

## Decision

Proposed zero-spend topology:

| Component | Service and plan | Role | Known constraint |
|---|---|---|---|
| API | Render Free (Docker, no card) **[PROPOSED, U-08]** | NestJS REST API, job dispatcher, mock payment | Spins down when idle; 750 instance hours/month; cold starts. Host selection is unresolved; `master-document.md` says not to assume Render. |
| Web | Vercel Hobby | Next.js App Router frontend | Provider hostname only; Hobby cron is too limited for a 15-minute backend tick |
| Database | Neon Free PostgreSQL | Sole application database, jobs table | 100 CU-hours/month; autosuspend; connection limits |
| Identity | Firebase Spark, two projects | Ordinary identities; administrators | Auth quotas; no paid services |
| Scheduler | Neon Function schedule trigger | Invokes a Neon Function that sends an HMAC heartbeat to the job dispatcher | Fires at scale-to-zero; a cold start may wake compute and the API may be asleep. Cadence 15 vs 30 minutes unresolved (U-08); needs owner approval |
| Images | External gallery URLs | Product images | No image hosting or storage cost |

Supporting rules:

- Firebase has two projects, one for ordinary identities and one for administrators; a token from one cannot authenticate the other's routes.
- External images are linked, never uploaded or proxied through the application.
- The deployment must keep a practical local/demo fallback using Docker Compose.
- No component may be configured to auto-upgrade or auto-pay; quotas are monitored rather than overage-billed.
- Neon, the Neon Function and the API host are pinned to one supported region (owner confirms which).
- Monitoring, backup/restore and quota alerting are **not yet designed** here; their minimum shape is proposed in `operations-cost.md` §7.1 and §5.1, with offsite backup and RPO/RTO under U-14.

## Alternatives considered

- **Oracle Always Free.** Rejected: card verification is required, and idle resources can be reclaimed; the free allowance is not a dependable no-card guarantee.
- **Fly.io.** Rejected: payment details are required and auto-pay terms conflict with the zero-spend rule.
- **Koyeb / Railway / Cloud Run.** Rejected: each requires a card or credit commitment for the API workload.
- **Cloudflare Workers for the API.** Rejected: free-plan CPU limits (on the order of 10 ms per request) do not fit a NestJS monolith or checkout transactions.
- **Vercel cron for the job tick.** Rejected: Hobby cron frequency is insufficient and it couples backend scheduling to the frontend deployment.
- **Paid managed queue or worker.** Rejected by the zero-spend constraint; see [ADR-011](ADR-011-durable-postgres-job-queue.md).
- **Custom domain.** Rejected: provider hostnames are free and the owner has not approved a domain purchase.

## Consequences and trade-offs

- Cold starts add latency to the first API request after idle; acceptable for a demo, not for an SLA.
- Render's 750 hours and Neon's 100 CU-hours are shared monthly budgets; a busy month can exhaust them. A 15-minute heartbeat nearly consumes the Render allowance, so 30 minutes is the proposed starting cadence.
- Free tiers carry no availability guarantee and can change limits without notice; limits must be re-verified before deployment.
- Neon autosuspend does not stop the schedule trigger, but a cold start can add latency; Render sleep can add about a minute to the first request. Request-triggered reconciliation reduces the impact.
- Firebase Spark quotas constrain authentication volume but are ample for a portfolio demo.
- The topology is acceptable for a portfolio demonstration, not for production traffic or contractual availability.

## Evidence

- `docs/architecture/README.md` — proposed zero-spend topology (line 50) and provider links.
- `.planning/REQUIREMENTS.md` — OPS-05, OPS-06.
- `.planning/PROJECT.md` — zero-spend budget and hosting constraints.
- `master-document.md` — frontend/backend hosting and zero-spend constraint (lines 181-185).
- Render free tier: <https://render.com/docs/free>.
- Vercel Hobby plan: <https://vercel.com/docs/plans/hobby>.
- Neon plans and Functions allowances: <https://neon.com/docs/introduction/plans>.
- Neon Function Triggers (fires at scale-to-zero): <https://neon.com/docs/compute/functions/triggers/overview>.
- Firebase Auth limits and pricing: <https://firebase.google.com/docs/auth/limits>, <https://firebase.google.com/pricing>.
- Oracle Always Free: <https://www.oracle.com/cloud/free/>.
- Fly.io pricing: <https://fly.io/docs/about/pricing/>.
- Cloudflare Workers limits: <https://developers.cloudflare.com/workers/platform/limits/>.

## Follow-up / approval required

- Owner must approve the topology (including the API host, U-08), the Neon Function schedule trigger and the no-custom-domain decision.
- Re-verify every free-tier limit immediately before deployment; they are time-sensitive.
- Decide the quota-monitoring and graceful-degradation behaviour when a monthly allowance is exhausted, and the concrete alerting channel (`operations-cost.md` §7.1).
- Approve the backup destination and RPO/RTO (U-14) and the restore-drill procedure (`operations-cost.md` §5.1).
- Confirm the single region for the Neon project, Neon Function and API host.
