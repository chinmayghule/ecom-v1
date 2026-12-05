# ADR-002: Separate Firebase Project for Administrators

- **Status:** Proposed (administrator isolation confirmed; mechanism needs approval)
- **Date:** 2026-12-05
- **Decision owner:** project owner (isolation) / architecture baseline (mechanism)

## Context

Administrators are a confirmed separate privileged category: no public signup,
no ordinary-user escalation, no shared credentials, isolated from customer and
merchant flows (`docs/architecture/README.md`). Phase 1 currently grants admin by
matching a verified email against an environment-configured allowlist
(`AUTH-05`, `ADMIN_EMAILS`). That couples admin access to ordinary sign-up and to
a mutable email claim. Discrepancy D3 records that the confirmed isolated-admin
decision supersedes the allowlist.

`docs/architecture/diagrams/system-context.mmd` and `container-architecture.mmd`
already model two identity providers, `Firebase ordinary` and `Firebase admin`.

## Decision

- **Confirmed:** Administrators are isolated from ordinary identities; no
  allowlist-based escalation from an ordinary account.
- **Proposed (recommended):** Use a **separate Firebase project** for
  administrators.
- **Proposed:** The API verifies admin tokens against the admin project and
  ordinary tokens against the ordinary project, at the route level, checking
  issuer and audience. An ordinary token must not authenticate an admin route,
  and an admin token must not act as a customer or merchant.
- **Proposed:** Public signup is disabled in the admin project. Admin accounts
  are created only out-of-band through the Firebase Admin SDK.
- **Proposed:** Local `admin_accounts` (keyed by `firebase_uid`, with email,
  status) mirrors provisioned admins; the API still authorizes from local state.
- **Proposed:** The last active administrator cannot be removed or disabled
  without first provisioning a replacement.
- **Proposed:** Admin sign-in uses the `/admin` console with the admin project's
  client configuration; the web app holds two Firebase configurations.
- **Proposed:** Enable MFA (TOTP) for admins where the plan supports it.

## Alternatives considered

| Option | Isolation | Cost / complexity | Assessment |
|---|---|---|---|
| **Separate Firebase project** | Strongest: distinct user pools, keys, config | Two configs and emulators; still free on Spark | Recommended |
| Identity Platform tenant | Strong logical separation | Requires Identity Platform; quotas/pricing apply | Viable fallback if a single project is mandated |
| Custom claims in one project | Weak: one pool; a claim misconfiguration or compromise crosses the boundary | One config | Rejected for admin isolation |
| Email allowlist (current) | Weakest: ordinary sign-up + mutable email | Simplest | Rejected by D3 |

## Consequences and trade-offs

- Two Firebase configurations, two Admin SDK app instances, and two emulator
  setups must be managed and tested.
- Admin onboarding is deliberately manual and slower; that is the intended
  trade-off for isolation.
- The admin project has no public signup, so a lost admin credential needs an
  out-of-band recovery procedure.
- MFA availability depends on plan/provider support; verify before claiming it.
  If unavailable, security rests on isolation, disabled signup and strong
  credentials.

## Evidence

- `docs/architecture/README.md` (admin isolation; D3)
- `docs/architecture/diagrams/system-context.mmd`, `container-architecture.mmd`
- `docs/architecture/diagrams/erd.mmd` (`ADMIN_ACCOUNT`, no `IDENTITY` link)
- `.planning/REQUIREMENTS.md` (`AUTH-05`, `ADMN-*`)
- `.planning/PROJECT.md` (admin privileges are separate)
- Firebase multi-tenancy: <https://cloud.google.com/identity-platform/docs/multi-tenancy>
- Identity Platform quotas/pricing: <https://cloud.google.com/identity-platform/quotas>,
  <https://cloud.google.com/identity-platform/pricing>

## Follow-up / approval required

Owner approval is required for the mechanism (separate project vs tenant),
admin provisioning/recovery procedure, MFA requirement, and the last-admin
policy. The isolation requirement itself is confirmed.
