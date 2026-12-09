# ADR-017: Versioning and Releases

- **Status:** Confirmed
- **Date:** 2026-12-08
- **Decision owner:** project owner

## Context

The repository is a portfolio-scale marketplace-lite system with two
deployable applications, `apps/api` (NestJS) and `apps/web` (Next.js, target),
one PostgreSQL database managed through Prisma migrations, and a
zero-spend deployment target. There is no team to coordinate and no
downstream consumer that needs a single project-wide version number.

Without a stated policy, versioning drifts in three common ways: a root
`package.json` counter that nobody remembers to bump, a backend version that
silently tracks the frontend, and an API whose path changes without any record
of what broke. This ADR fixes one simple policy so that a release can always be
reconstructed from Git, and so that each component's version means something
specific.

Both `package.json` files currently declare `0.0.0`; the API already exposes
its contract under `/api/v1` per
[ADR-005](ADR-005-modular-monolith-api-first.md); and the database has exactly
one Prisma migration directory so far.

## Decision

### Components and version sources

| Component | Version source | Scheme |
|---|---|---|
| Backend (`apps/api`) | its own `version` in `apps/api/package.json` | Semantic Versioning, independent |
| Frontend (`apps/web`) | its own `version` in `apps/web/package.json` | Semantic Versioning, independent |
| API contract | the URL path prefix (`/api/v1`) | URL-based versioning |
| Database schema | the Prisma migration history under `apps/api/prisma/migrations/` | migration head, no separate number |
| Project release | a Git release tag | tag + annotation, no project counter |

1. **Independent component versions.** Backend and frontend are versioned
   separately, each following [Semantic Versioning](https://semver.org/). They
   version independently even when they are released together on the same day.
   A change in one does not force a version bump in the other.
2. **API URL versioning.** The public REST contract is versioned in the URL,
   starting at `/api/v1/`. The major path segment is the API version; it is not
   tied to the backend's SemVer number.
3. **Database version is the migration history.** The Prisma migration history
   is the schema version. There is no separate database version number and no
   hand-maintained schema version constant. The "migration head" is the latest
   applied migration directory.
4. **Project releases are Git tags.** A release is identified by a Git release
   tag and its annotation. There is **no** separately maintained project-version
   counter: no root "project version" file and no root version bump.
5. **Coordinated releases record components.** When several components ship
   together, the Git release tag identifies the release and the release
   notes/tag annotation record the exact backend version, frontend version, API
   version and migration head it contains.
6. **Deploys identify components.** Downstream deploys identify images and
   artifacts by component version (for example `api@1.4.0`, `web@2.1.0`), not by
   a project-wide number.

### OpenAPI document version

The OpenAPI document's `info.version` (currently `0.1.0`, an unfrozen baseline)
is the **API contract version**. It is distinct from the backend component
SemVer and from the `/api/v1` URL major, and it is maintained as follows:

- bump it for additive or otherwise compatible contract changes;
- keep its major aligned with the URL major (`/api/v1` while the path is
  `/api/v1`);
- never use it as a project-wide release counter.

The exact scheme is a small open detail (see Follow-up), not owner-decided.

### When to bump

Semantic Versioning is `MAJOR.MINOR.PATCH`. For each application component the
meaning is:

- **MAJOR** — incompatible change to behaviour a consumer relies on. For the
  backend this means breaking behaviour (a changed response shape, a removed
  endpoint, a changed error contract, an incompatible config or database
  expectation). For the frontend this means a breaking change to how users or
  integrations use the UI (removed flow, incompatible state/URL semantics).
- **MINOR** — backward-compatible new functionality.
- **PATCH** — backward-compatible bug fixes, documentation, or internal
  changes with no observable contract change.

Two rules bound this:

- A **backend MAJOR** is for breaking behaviour of the backend as a component.
- An **API URL version bump** (`/api/v2`) is reserved for breaking the public
  API contract, and is a separate decision from the backend's own major. A
  backend refactor that keeps the contract can be a backend MAJOR without an
  API version bump, and a contract break requires both a new API path and a
  backend MAJOR.

The two are deliberately independent so that the API path describes the
external contract while the backend SemVer describes the deployable artifact.

## Alternatives considered

- **One project-wide version counter** (a root `version` bumped for every
  release). Rejected: it is a number nobody can derive, it does not say which
  component changed, and it duplicates information already in the Git tag.
- **Lockstep backend/frontend versions.** Rejected: the two deploy separately
  to different targets (Render/Vercel) and change at different rates; forcing
  them together creates meaningless bumps.
- **Tie the API URL version to the backend SemVer** (for example `/api/v1.4`).
  Rejected: it conflates the public contract with the implementation artifact
  and makes the path churn on every backend release.
- **A separate database version number** tracked by hand. Rejected: the Prisma
  migration history is already ordered, applied and reproducible; a second
  number would drift from it.
- **Date-based (CalVer) or build-number releases only.** Rejected: dates do
  not communicate compatibility, and SemVer already gives consumers a signal.

## Consequences and trade-offs

- Reconstructing a release means reading the Git tag annotation and the two
  `package.json` versions plus the migration head; there is no single number
  that summarises everything. This is deliberate: the components are genuinely
  independent.
- Two versions to keep meaningful instead of one; each must be bumped when its
  component changes, and reviewers must check the bump.
- Because the API path and the backend SemVer are independent, a release notes
  entry must state both to be unambiguous.
- The migration history as schema version means schema state is only as
  legible as the migration names; migrations should stay descriptively named
  and forward-only in the deployed environment.
- For a one-person portfolio project this is the smallest policy that stays
  honest; heavier release tooling is unnecessary.

## Evidence

- `apps/api/package.json` — `"version": "0.0.0"` (backend component version).
- `package.json` — `"version": "0.0.0"` at the root; under this ADR the root
  value is not a project release counter and is not bumped for releases.
- `apps/api/prisma/migrations/` — currently `0001_identity_foundation`; the
  migration head is the schema version.
- [ADR-005](ADR-005-modular-monolith-api-first.md) — REST contract under
  `/api/v1` described by a single OpenAPI document.
- Semantic Versioning 2.0.0: <https://semver.org/>

## Follow-up / approval required

- Nothing blocks the policy; it is owner-approved as recorded above.
- Open: whether `apps/web/package.json` will be created with its own `version`
  when the frontend is scaffolded (it does not exist yet), and whether CI should
  assert that a changed component's version was bumped before a release tag.
- Open: the exact Git tag naming convention (for example `release-2026-12-08`
  versus a component-qualified tag); the policy does not require a project
  number, so any convention that keeps tags unique and annotates the component
  versions is compatible.
- Open: the exact OpenAPI `info.version` scheme (for example whether a breaking
  contract change increments its major together with the URL bump). The
  constraints above (contract version, aligned with the URL major, not a
  project counter) apply regardless.
