# ADR-015: Frontend UI Stack

- **Status:** Confirmed tools; Proposed integration details
- **Date:** 2026-12-06
- **Decision owner:** project owner (tool selection) / architecture baseline (integration details)

## Context

The frontend is a Next.js App Router client ([ADR-005](ADR-005-modular-monolith-api-first.md))
with React 19. The owner has selected three complementary tools for building
accessible, modern UI, and this ADR records what each one is responsible for so
they are not treated as interchangeable. The exact integration, version pinning
and how the browser-guidance skill reaches project agents still need approval.

The facts below were verified on 2026-12-06. Version details are time-sensitive
and must be re-checked before implementation.

## Decision

Confirmed tools:

1. **Vercel Labs UI SDK** for accessible interaction behaviours.
2. **shadcn/ui** as the component system.
3. **Google Chrome "Modern Web Guidance"** skill for relevant frontend work.

Verified facts and responsibilities:

| Tool | What it is | Responsibility |
|---|---|---|
| Vercel Labs UI SDK | Official project `vercel-labs/ui` (<https://github.com/vercel-labs/ui>). React packages are `@ui-sdk/react` and `@ui-sdk/core`; current version is `0.1.0-beta.x` (beta, subject to change), Apache-2.0, React >=19 peer dependency, docs at <https://ui-sdk.dev>. It is a library of UI behaviours (accessibility, focus, keyboard, overlays), **not** a component library. | Owns accessible interaction behaviour. |
| shadcn/ui | The component system: components are copied into the project rather than consumed as a runtime package. It is a distinct tool from UI SDK. Supports React 19. | Owns visual components and styling. |
| Modern Web Guidance | The official Google Chrome skill set at `GoogleChrome/modern-web-guidance` (<https://github.com/GoogleChrome/modern-web-guidance>), documented at <https://developer.chrome.com/docs/modern-web-guidance>. | Informs modern web-platform choices; it is guidance, not a runtime dependency. |

Supporting rules:

- Do **not** substitute the independent `shadcn.io` catalogue or the Vercel AI
  SDK for shadcn/ui. They are different products.
- With pnpm (the repo uses pnpm 11.5.2 on Node 24.22.2), peer-dependency warnings
  from React 19 compatibility are not fatal. They must still be read, not ignored.
- The UI SDK is beta and may change. Pin an exact reviewed version; never float
  to `latest`.
- Modern Web Guidance defaults to Baseline Widely available. The baseline target
  must be configured in `AGENTS.md` so agents apply the intended target rather
  than the default implicitly.
- **No install is performed in this architecture round.** The packages and the
  skill installer were not run.

Making Modern Web Guidance available safely:

- The official install paths are the `modern-web-guidance` CLI
  (`npx modern-web-guidance@latest install`) or agent-specific installers such as
  `gh skill install GoogleChrome/modern-web-guidance` and `npx skills add ...`.
- We must **not** blindly execute an unpinned installer or an untrusted package
  command (see [ADR-016](ADR-016-dependency-supply-chain-security.md)).
- Prefer a verifiable, pinned source or release, inspect the installer before it
  runs, and record how the skill is made available to project agents. For
  example, vendor pinned skill files under `.opencode/skills/` with the source
  revision recorded.

## Alternatives considered

- **shadcn/ui alone, without UI SDK.** Rejected by the owner: shadcn/ui provides
  components, but accessible interaction behaviour (focus management, overlays,
  keyboard patterns) is the UI SDK's job.
- **UI SDK alone.** Rejected: it is a behaviour library, not a component system,
  so it does not replace shadcn/ui.
- **Another headless component library.** Not selected: the owner chose
  shadcn/ui as the component system.
- **The independent shadcn.io catalogue or the Vercel AI SDK.** Rejected: they
  are different tools from shadcn/ui and do not satisfy the decision.
- **Running the Modern Web Guidance installer directly with `npx ...@latest`.**
  Rejected: unpinned remote execution conflicts with the supply-chain policy.
  Vendor or pin the skill instead.
- **Hand-rolling all accessibility behaviour.** Rejected: duplicates a dedicated,
  owner-selected behaviour library.

## Consequences and trade-offs

- UI SDK is beta, so its API can change between releases. Pinning and a small
  upgrade-review routine are required.
- shadcn/ui copies components into the repository, so upgrades are manual and
  component code becomes project-owned. This is deliberate and allows local
  adaptation.
- React 19 peer warnings with pnpm are expected and non-fatal, but they can hide
  genuine incompatibilities; each warning needs a look.
- Vendoring the Modern Web Guidance skill adds repository files to keep in sync,
  but avoids executing an unpinned installer and gives project agents a
  reproducible source.

## Evidence

- `package.json` — `packageManager: pnpm@11.5.2`, `engines.node: 24.22.2`.
- Vercel Labs UI SDK: <https://github.com/vercel-labs/ui>, <https://ui-sdk.dev>
- shadcn/ui: <https://ui.shadcn.com>
- Modern Web Guidance: <https://github.com/GoogleChrome/modern-web-guidance>,
  <https://developer.chrome.com/docs/modern-web-guidance>
- Verified versions and package names on 2026-12-06; re-verify before installing.

## Follow-up / approval required

- Approve the integration details: which UI SDK packages are used, where
  shadcn/ui components live, and the exact pinned UI SDK version.
- Decide how Modern Web Guidance is vendored or pinned, and record the source
  revision.
- Configure the Baseline target in `AGENTS.md`.
- Re-verify React 19 compatibility and current versions before implementation.
