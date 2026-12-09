# ADR-016: Dependency and npm Supply-Chain Security

- **Status:** Confirmed starting policy; Mermaid renderer policy confirmed; Proposed tooling details (no renderer selected)
- **Date:** 2026-12-08
- **Decision owner:** project owner (policy, including the Mermaid renderer policy) / architecture baseline (tooling details)

## Context

Every dependency is executable third-party code in the build, the test run and
often the deployed application. npm-style ecosystems add install-time lifecycle
scripts, transitive trees and mutable version ranges, which makes them a direct
supply-chain attack surface. The repository already disables lifecycle scripts
globally and uses pnpm, so the policy must match the actual toolchain rather than
a generic npm workflow.

Toolchain verified on 2026-12-06: Node 24.22.2, npm 12.2.3, pnpm 11.5.2. The
repository declares `packageManager: pnpm@11.5.2` in `package.json`.

## Decision

Confirmed starting policy:

1. **Dependency minimisation.** Prefer built-in platform, language and framework
   capabilities. Do not add a package for a trivial helper. Evaluate maintenance,
   security and transitive cost for every direct dependency. Apply the same
   policy to dev tools, CLI utilities, plugins and agent-skill installers.
2. **Package installation.** Use a lockfile and a deterministic clean install:
   `npm ci` where npm is used; for this repository (pnpm 11.5.2) the equivalent is
   `pnpm install --frozen-lockfile`.
3. **Release age.** Require a minimum of seven days between a new version's
   publication and its adoption, with documented exceptions for urgent security
   fixes.
4. **Lifecycle scripts.** Prevent unapproved install scripts. Require strict,
   package-and-version-specific approval for packages that genuinely need them.
   The repository already sets `ignoreScripts: true` and uses explicit
   `allowBuilds`.
5. **No unreviewed remote execution.** Do not run unreviewed `npx ...@latest`,
   arbitrary remote shell installers, or equivalent.
6. **Identity and provenance review.** Verify package identity, source,
   maintainers, release history and the transitive dependency tree.
7. **Checks.** Run vulnerability checks and signature/provenance verification
   where supported.
8. **Provenance is not a safety proof.** Missing provenance is a manual-review
   condition, not proof of compromise. Provenance verifies origin and build
   claims; it does not prove the code is harmless.
9. **Isolation.** Install and test in an isolated environment without application
   secrets.
10. **Least exposure.** Never expose credentials, production secrets or
    unnecessary filesystem permissions to install scripts.

### Documented pipeline

| Stage | Required practice |
|---|---|
| **Acquire** | Identify the exact package name and version. Confirm the registry and source. Prefer a pinned version over a range. Do not fetch from an unverified URL. |
| **Review** | Check maintainers, release history, repository, download/provenance signals and the full transitive tree. Read install scripts and diffs for anything new or surprising. Treat a missing provenance attestation as a trigger for manual review. |
| **Install** | Install from the lockfile in a clean, isolated environment without application secrets. Use `pnpm install --frozen-lockfile` (or `npm ci` where npm is used). Keep lifecycle scripts disabled unless a specific package and version is approved. |
| **Check** | Run `pnpm audit` or `npm audit` where supported. Use `npm audit signatures` where the registry and lockfile support it. These are examples of available checks, not guarantees of safety. |
| **Update** | Respect the seven-day release age, review the changelog and diff, re-run audits and tests, and update the lockfile deliberately. |
| **Remove** | Delete unused dependencies promptly to reduce attack surface, and regenerate the lockfile. |

Tooling notes:

- Use the pnpm workflow in this repository. Do not silently switch to npm.
- Exact package-manager option names for release-age enforcement and script
  allow-listing must be verified against pnpm 11.5.2 before being documented as
  configuration. Any specific npm option must be verified against npm 12.2.3.
- `npm audit signatures` and provenance checks depend on registry support and on
  the lockfile containing the relevant metadata; they may not be available for
  every package.

### Diagram generation (Mermaid) — owner-approved policy

Mermaid diagrams (`.mmd` sources under `docs/architecture/diagrams/`) may be
rendered with a pinned, security-reviewed Mermaid renderer **used in an isolated
environment for diagram generation only**. The renderer is **not** an
application runtime dependency: it must not be added to the application
dependency graph, shipped with the application, or run with application secrets.

Before any renderer is used:

1. Verify the package and its dependencies: identity, provenance, the full
   transitive tree and install scripts.
2. Pin the exact version.
3. Render the diagrams and visually inspect the output.

No Mermaid renderer package has been selected, installed or verified in this
round. The committed SVG renders therefore remain stale until that follow-up is
done; no package is named here and none is approved by this ADR.

## Alternatives considered

- **Trust `npx ...@latest` and `curl | bash` installers.** Rejected: unpinned
  remote execution cannot be reviewed and routinely runs with the user's full
  permissions.
- **Allow all lifecycle scripts.** Rejected: install scripts are a primary
  code-execution path for supply-chain attacks.
- **Disable scripts globally with no exception mechanism.** Rejected: some
  packages genuinely need build steps (for example native engines). The answer is
  strict per-package approval, not a blanket exception.
- **Rely on provenance alone.** Rejected: provenance attests to origin and build,
  not to benign behaviour.
- **Rely on audits alone.** Rejected: audits match known advisories; they miss
  novel malicious packages.
- **Zero third-party dependencies.** Rejected as impractical; minimisation plus
  review is the workable policy.
- **Automatic dependency updates without review.** Rejected: conflicts with the
  release-age and review requirements.

## Consequences and trade-offs

- The seven-day delay can leave a known vulnerability unfixed briefly; the
  documented security-fix exception handles that case.
- Per-package script approvals add friction and require a record of why each
  package is trusted.
- Provenance and signature checks may be unavailable for some legitimate
  packages, so manual review takes longer instead of failing closed automatically.
- An isolated install environment adds setup work but prevents secrets from
  reaching install scripts.
- Lockfile-based installs are reproducible but make upgrades deliberate, which
  is the intended trade-off.

## Evidence

- `package.json` — `packageManager: pnpm@11.5.2`, `engines.node: 24.22.2`.
- `pnpm-workspace.yaml` — `ignoreScripts: true` and explicit `allowBuilds`.
- npm audit: <https://docs.npmjs.com/cli/commands/npm-audit>
- npm ci: <https://docs.npmjs.com/cli/commands/npm-ci>
- npm provenance: <https://docs.npmjs.com/generating-provenance-statements>
- pnpm audit: <https://pnpm.io/cli/audit>
- pnpm supply-chain guidance: <https://pnpm.io/supply-chain-security>
- Verified toolchain versions on 2026-12-06; re-verify before changing
  configuration.

## Follow-up / approval required

- Select, verify and pin a Mermaid renderer under the diagram policy above
  (isolated environment; identity, provenance, transitive tree and install
  scripts checked), then re-render and visually inspect the diagrams. The
  committed SVGs remain stale until this is done.
- Verify the exact pnpm 11.5.2 option names for minimum release age and script
  allow-listing, then document them.
- Define the exception process and the approver for urgent security updates.
- Decide the isolated install/test environment.
- Confirm which signature/provenance checks are available for the registries in
  use.
- Resolve the placeholder `allowBuilds` entries; no package should be approved
  without a recorded reason.
