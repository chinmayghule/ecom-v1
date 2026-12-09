# ADR-005: Modular Monolith with an API-First Contract

- **Status:** Proposed (modular-monolith stack direction; architecture details)
- **Date:** 2026-12-05
- **Decision owner:** architecture baseline

## Context

The application is a portfolio-scale marketplace-lite system with a small team
and a zero-spend deployment target. Phase 1 already ships a NestJS API
(`apps/api`) with a single code-first OpenAPI assembler
(`apps/api/src/openapi.ts`). No `apps/web` exists yet. The confirmed direction
fixes PostgreSQL (Neon) as the sole database and Firebase as the identity
provider; the application shape around them is proposed.

## Decision

- **Proposed:** A **modular monolith**: one NestJS API and one Next.js App
  Router web application.
- **Proposed:** The API is REST under `/api/v1`, described by a single OpenAPI
  document, which is the source of the client contract.
- **Proposed:** The frontend consumes a **generated client** from that document;
  it is not a second source of business rules. Guards and validation live in the
  API.
- **Proposed:** Module boundaries inside the API mirror the domain:
  identity/accounts, merchants/stores, catalogue/gallery, inventory, cart,
  checkout, payments, orders/fulfilment, administration, jobs, audit.
- **Proposed:** One deployable API process. Background work runs as ordinary
  internal services in that process, driven by the durable `jobs` table and a
  cron-job.org wake-up request. There is no separate worker service, queue
  plugin or architectural background module (see
  [ADR-011](ADR-011-durable-postgres-job-queue.md) and
  [ADR-004](ADR-004-local-first-identity-deletion.md) for the deletion job).
- **Proposed:** No microservices, no message broker, no Kubernetes.

## Alternatives considered

- **Microservices:** rejected; operational overhead, distributed transactions
  and cost are unjustified at this scale and team size.
- **Serverless functions per feature:** rejected as the primary shape; loses
  shared domain invariants and transaction boundaries, though the web frontend
  may still deploy serverlessly (Vercel).
- **tRPC:** rejected; couples client and server types but gives no language-
  neutral contract, and the project values a documented OpenAPI boundary.
- **GraphQL:** rejected; adds schema/resolver complexity for a CRUD-shaped API
  with no demonstrated need for flexible client-driven queries.

## Consequences and trade-offs

- A monolith must actively enforce module boundaries (folder/module structure,
  no cross-module direct repository access) or it degrades into a big ball of
  mud.
- One deployable API is simple to run and debug but scales as a unit.
- OpenAPI generation plus a drift gate keeps the client honest; the Phase 1
  document is an unfrozen `0.1.0` baseline and the generator is not yet built.
- Next.js is not yet in the repository; the current only app is `apps/api`.
- Transactional correctness (checkout, deletion) is easier inside one process
  and one database.

## Evidence

- `docs/architecture/README.md` (proposed architecture at a glance)
- `docs/architecture/diagrams/container-architecture.mmd`,
  `system-context.mmd`
- `apps/api/src/openapi.ts` (single OpenAPI assembler)
- `apps/api/src/main.ts`
- `apps/api/package.json` (NestJS, Prisma, PostgreSQL adapter)
- Render free tier: <https://render.com/docs/free>; Vercel Hobby:
  <https://vercel.com/docs/cron-jobs/usage-and-pricing>

## Follow-up / approval required

Owner approval is needed for the monolith shape, REST/OpenAPI contract policy,
module boundaries, and deployment topology. NestJS/PostgreSQL are already
evidenced in Phase 1; Next.js is a target proposal only.
