# ADR-002: Administrator Identity Isolation Inside One Firebase Project

- **Status:** Confirmed
- **Date:** 2026-12-05 (corrected 2026-12-06; owner decisions 2026-12-08)
- **Decision owner:** project owner

## Context

Administrators are a confirmed separate privileged category: no public signup,
no ordinary-user escalation, no shared credentials, isolated from customer and
merchant flows. Phase 1 granted admin by matching a verified email against an
environment-configured allowlist (`AUTH-05`, `ADMIN_EMAILS`), which couples admin
access to ordinary sign-up and a mutable email claim.

An earlier baseline revision proposed a **second Firebase project** for
administrators. The owner has since decided against that: one Firebase project
serves ordinary and admin authentication, with separate Firebase user records
for administrators.

## Decision

- **Confirmed:** There is **one Firebase project** for ordinary and admin
  authentication. Do not create a separate admin Firebase project.
- **Confirmed:** Administrators have **separate Firebase user records and
  credentials** from ordinary users. An administrator is never the same Firebase
  user as an ordinary identity; the single-project email uniqueness consequence
  is described below.
- **Confirmed:** `AdminAccount` records live in PostgreSQL.
- **Confirmed:** Admin provisioning is manual or otherwise privileged. There is
  no public admin signup.
- **Confirmed:** An ordinary Identity must never also be an `AdminAccount`.
- **Confirmed:** Ordinary accounts cannot escalate themselves to admin.
- **Confirmed:** Admin authorization is decided from the local PostgreSQL
  `AdminAccount` record, never from an email allowlist and never from Firebase
  custom claims.
- **Confirmed:** Custom claims may be used as a convenience for UI behaviour
  only. They are never the authorization authority.
- **Confirmed:** The API verifies the Firebase ID token against the single
  project, then loads the local `AdminAccount` by `firebase_uid`. An ordinary
  token with no active `AdminAccount` row cannot authenticate an admin route.
- **Confirmed (owner, 2026-12-08, U-02 resolved):** Administrator
  authentication uses **passwordless email-link sign-in**. There is no TOTP,
  MFA, SMS or recovery codes. Ordinary users start with email/password (see
  [ADR-001](ADR-001-firebase-authentication.md)).
- **Confirmed recovery (U-02):** request a fresh email link to the registered
  admin address. For a single-admin arrangement the mailbox is the
  authentication boundary; there is no TOTP or recovery code. If the sole
  administrator loses the mailbox, in-band recovery is impossible and recovery
  requires out-of-band operator access to the Firebase project owner console
  and the database to provision a replacement admin identity. Where another
  active administrator exists, that administrator may provision the
  replacement out-of-band through the Admin SDK instead. Last-admin protection
  remains: the system must not allow removal or suspension of the final active
  administrator.
- **Bootstrap/recovery runbook (RESOLVED, owner 2026-12-09):** the single-admin runbook is documented in [`../operations-cost.md`](../operations-cost.md) §10.1. The owner holds Firebase project-owner console access and database access; a replacement `AdminAccount` (with its separate Firebase admin user) is seeded by an audited one-off procedure. It does not assume a second administrator exists.

## Administrator scope

- **Confirmed (owner, 2026-12-08, U-06 resolved):** the admin console provides
  the minimum operational scope:
  - account/identity visibility and session revocation;
  - merchant/store/obligation visibility;
  - product takedown;
  - category management;
  - image-gallery management;
  - order/payment/job visibility;
  - audit history.
  There are no broad arbitrary state overrides and no additional admin powers.
  [ADR-001](ADR-001-firebase-authentication.md) classifies some operations
  (including payment manual review and refund retry) as sensitive for revocation
  checking; that classification does not itself grant an admin-console
  capability beyond this scope.

## Background processes

- **Note (2026-12-08):** background execution is best-effort, so the admin
  console should provide a dedicated background-processes section with trigger
  history, queue health, manual trigger, job detail and audited retry.

## Alternatives considered

| Option | Isolation | Cost / complexity | Assessment |
|---|---|---|---|
| **One Firebase project, separate admin user records, local `AdminAccount` authority** | Strong logical separation; authorization is local | One client config and one Admin SDK app; admin provisioning is manual | **Selected by the owner** |
| Separate Firebase project | Strongest pool separation | Two configs, two service accounts, duplicated runbooks | Rejected: owner decided one project |
| Identity Platform tenant | Strong logical separation | Requires Identity Platform; quotas/pricing apply | Rejected: owner decided one project |
| Email allowlist (current Phase 1) | Weakest: ordinary sign-up plus mutable email | Simplest | Rejected: superseded |
| Custom claims as authority | Weak: a claim misconfiguration grants admin | One config | Rejected: claims are UI convenience only |

## Enforcement of ordinary/admin UID disjointness

The invariant "an ordinary Identity is never an `AdminAccount`" is **Confirmed**.
The current target schema does **not** enforce it: `identities.firebase_uid` and
`admin_accounts.firebase_uid` are independent unique keys with no cross-table
guard. The following controls are **required [PROPOSED]**, not implemented:

- Identity provisioning rejects a UID that already exists in `admin_accounts`.
- The admin authentication guard rejects a UID that has an ordinary
  `identities` row.
- Database defense-in-depth: a shared UID registry with a type discriminator and
  a unique constraint, an exclusion constraint, or a trigger.
- Tests for both guards in both directions and for the database control.

The mechanism is **[PROPOSED]**; the invariant itself is confirmed and is not
reopened here.

## Consequences and trade-offs

- One Firebase project means one client configuration and one Admin SDK app.
  Isolation rests on separate user records plus local `AdminAccount`
  authorization, not on separate user pools.
- **Practical consequence of one project:** a Firebase user is identified by a
  unique email within that project, so an email address can belong to only one
  Firebase user. An administrator who also wants an ordinary customer or
  merchant identity therefore needs a distinct email for each Firebase user
  record. The intended UX is that administrators sign in to the admin console
  with their admin identity only, and use a separate ordinary identity (with
  its own email) for storefront or merchant flows; the two are never mixed in
  one session. This is a consequence of the confirmed single-project decision,
  not a new decision.
- Admin provisioning is deliberately manual and slower; that is the intended
  trade-off.
- Passwordless email-link sign-in removes MFA and recovery-code burden, but
  makes access depend on the registered admin mailbox. A lost single-admin
  mailbox is recovered only by out-of-band operator access, not by self-service.
- Last-admin protection is a required guard: losing the final administrator
  would leave no in-band recovery path.
- A lost admin credential is recovered with a fresh email link, or, when the
  mailbox is lost, by out-of-band operator provisioning of a replacement
  identity (another active administrator if one exists, otherwise Firebase
  project owner plus database access) (U-02 resolved).
- If a custom claim is used for UI hints, the server must still ignore it for
  authorization. A stale or forged claim changes nothing.

## Bootstrap note (2026-12-09, Phase 1.2 D-11)

The `BOOTSTRAP_ADMIN_EMAIL` environment variable seeds **only the first**
`AdminAccount` row, and only at zero rows: if any `AdminAccount` already
exists the bootstrap is inert and returns immediately. It is inert thereafter
— changing the variable later never grants, alters or revokes an
administrator. The `AdminAccount` row remains the sole admin authority
(AdminAuthGuard attaches it; there is no email-allowlist grant). This note is
an addendum only; the decision text above is unchanged.

## Evidence

- `docs/architecture/README.md` (confirmed direction)
- `docs/architecture/diagrams/system-context.mmd`, `container-architecture.mmd`
- `docs/architecture/diagrams/erd.mmd` (`ADMIN_ACCOUNT`, no `IDENTITY` link)
- `.planning/REQUIREMENTS.md` (`AUTH-05`, `ADMN-*`)
- `.planning/PROJECT.md` (admin privileges are separate)

## Follow-up / approval notes

The isolation model, single-project decision, passwordless admin sign-in,
recovery path and administrator scope are owner-approved (2026-12-08) and not
reopened. The mechanism that enforces ordinary/admin UID disjointness remains
[PROPOSED] and awaits approval; it does not reopen the invariant. Email-link
delivery depends on the registered admin mailbox, which is an operational
dependency.
