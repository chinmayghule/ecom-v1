# Unresolved Owner Decisions

**Status:** open register, companion to [`README.md`](README.md). **Date:** 2026-12-05.

This register lists only genuine owner decisions or missing owner input: items where the answer changes product behaviour, security posture, legal exposure, cost or scope, and where the architecture lead cannot decide alone. Ordinary technical choices and settled decisions are not listed (see [Not unresolved](#not-unresolved)).

An item closes when the owner records a decision in this file or an ADR under [`decisions/`](decisions/) with date and rationale. It is then marked **RESOLVED**, moved to the confirmed list, and removed from the open set. Until then the baseline labels it **[UNRESOLVED]**.

## U-01 Administrator isolation mechanism
**Question.** Is administrator isolation implemented with a separate Firebase project, an Identity Platform tenant, or custom claims in the ordinary project?
**Why it matters.** Isolation is confirmed, but the mechanism sets credential blast radius, quotas, billing tier and deployment/runbook burden.
**Options.** Separate Firebase project (baseline proposal); Identity Platform tenant; custom `admin` claims in the ordinary project.
**Evidence.** `README.md` line 44 ([PROPOSED] two projects); discrepancy D3 (allowlist superseded). Re-verify current Firebase/Identity Platform limits from the links in `README.md`.
**Recommendation.** Separate Firebase project: cleanest isolation, ordinary user pool untouched. Custom claims do not isolate the pool; a tenant depends on Identity Platform billing.
**Cost/complexity.** Two client configs, two service accounts, duplicated provisioning and runbooks. Tenant adds an Identity Platform dependency; claims are cheapest but weakest.
**Approval needed.** Owner confirms the mechanism.

## U-02 Administrator MFA and recovery
**Question.** Which MFA is required for administrators, and how is recovery handled?
**Why it matters.** Admin accounts act across all tenants; one admin with no recovery path is both a compromise risk and a lockout risk.
**Options.** TOTP (recommended); SMS (Firebase requires Blaze for phone-based MFA); no MFA beyond a strong password.
**Evidence.** Firebase MFA support and Spark/Identity Platform cost are not fully confirmed in this repository; verify against the Firebase Auth limits link.
**Recommendation.** TOTP, with at least two administrators or a documented break-glass procedure, securely stored recovery codes, and a hard guard against removing or demoting the last administrator.
**Cost/complexity.** TOTP enrolment and recovery-code UI; SMS has per-message cost; break-glass needs secure custody and an audit trail.
**Approval needed.** Owner approves the method, the last-admin rule and the recovery procedure.

## U-03 Jurisdiction and legal retention
**Question.** Which jurisdiction(s) govern the platform, and what legal retention applies to orders, address snapshots, audit records and the identity tombstone?
**Why it matters.** It sets retention periods, deletion exceptions, what the privacy and terms pages (CATL-07) may claim, and whether the permanent tombstone and indefinite business-record retention are acceptable.
**Options.** Owner names the jurisdiction and obtains legal review; interim retain-for-referential-integrity policy; later a formal retention schedule with timed anonymization or legal hold.
**Evidence.** `docs/identity/account-deletion.md` §"Legal retention not implemented": no period was supplied and none was invented.
**Recommendation.** Obtain legal input before publishing privacy/terms pages; keep the current no-invented-retention stance meanwhile.
**Cost/complexity.** Legal review; possible schema and job changes (timed anonymization, legal hold, reopen path).
**Approval needed.** Owner supplies the jurisdiction and the legal retention decision.

## U-04 Multi-store order model
**Question.** Is a multi-store purchase one order with per-store fulfilments, or one order per store?
**Why it matters.** It changes payment (one charge vs several), shipping (₹40 flat is currently per order), cancellation/refund granularity, merchant visibility and admin operations.
**Options.** One order with an `order_store_fulfilment` row per store (baseline proposal); split into one order per store at checkout.
**Evidence.** `README.md` line 49 and D7 (current schema has a single `Order.storeId`); `order-state.mmd` requires *every* store fulfilment to be shipped before `SHIPPED`.
**Recommendation.** One order with per-store fulfilments and one payment. The owner should also decide whether a customer may cancel one fulfilment while the order stays paid, and confirm shipping is charged once per order.
**Cost/complexity.** A richer fulfilment state machine and merchant UI. Split orders are simpler per merchant but duplicate payment and shipping and fragment the customer view.
**Approval needed.** Owner approves the order model and the partial-cancellation and shipping-fee rules.

## U-05 Delivery confirmation actor
**Question.** Who marks an order `DELIVERED`: the customer, an administrator, or the merchant?
**Why it matters.** `DELIVERED` is terminal and affects obligations, retention and authorization; a self-interested party should not control it alone.
**Options.** Customer confirms receipt; admin marks delivered; merchant marks delivered.
**Evidence.** MERC-07 says only that the merchant marks orders shipped. ORDR-05 includes `SHIPPED → DELIVERED`, but no requirement names the actor.
**Recommendation.** Customer confirms delivery, with an admin override; the merchant cannot self-declare delivery. Audit every transition.
**Cost/complexity.** Customer confirmation UI and an admin override/dispute path; merchant-only is cheapest but weakest.
**Approval needed.** Owner approves the actor and the override authority.

## U-06 Admin account/store management scope
**Question.** What concrete actions do ADMN-01 ("manage accounts") and ADMN-02 ("manage merchants/stores") include?
**Why it matters.** "Manage" is open-ended and can drift into enterprise moderation, which the requirements explicitly exclude.
**Options.** Minimum: view, revoke sessions, take down products (ADMN-04), manage categories/gallery. Extended: suspend/reactivate accounts, pause stores.
**Evidence.** ADMN-01/02 and ADMN-04; the out-of-scope table excludes an enterprise admin/moderation platform.
**Recommendation.** Implement the minimum set plus product takedown. Account suspension (with reason and audit) is proposed but needs approval; admin-initiated store pause needs explicit approval. Do not build a general moderation queue.
**Cost/complexity.** Every action needs authorization, audit, reversal semantics and UI; suspension and pause interact with the closure state machine.
**Approval needed.** Owner approves the final action list.

## U-07 Payment service-unavailable semantics
**Question.** When the mock payment service is unavailable, does the attempt become `FAILED` (restock) or `UNKNOWN` (hold stock)?
**Why it matters.** It changes customer messaging and whether stock is released or held until reconciliation.
**Options.** Typed pre-dispatch unavailability → `FAILED` and restock; conservative `UNKNOWN` and hold.
**Evidence.** `README.md` line 36 (four mock scenarios); `payment-attempt-state.mmd` line 3 (`INITIATED → FAILED` for known pre-dispatch unavailability).
**Recommendation.** `FAILED`/restock only when unavailability is proven *before* any charge could occur; anything after dispatch is `UNKNOWN`. The adapter contract must make that boundary explicit.
**Cost/complexity.** Low, if the adapter distinguishes pre-dispatch from ambiguous failure.
**Approval needed.** Owner confirms the semantics.

## U-08 Backend host and scheduler cadence
**Question.** Which backend host, and how often does the job heartbeat run?
**Why it matters.** It affects zero-spend feasibility, cold-start latency and how quickly payment reconciliation happens.
**Options.** Render Free (750 instance hours/month, spins down) vs Oracle Always Free (more capacity, more operations); heartbeat every 15 vs 30 minutes.
**Evidence.** `README.md` line 50 proposes Render Free; free-tier figures are time-sensitive and must be re-verified (README external evidence).
**Recommendation.** Render Free for operational simplicity. Use 15 minutes if the free quota allows, otherwise 30 minutes with request-triggered reconciliation for latency.
**Cost/complexity.** Oracle needs patching, networking and monitoring; a shorter interval uses more invocations but reduces reconciliation delay.
**Approval needed.** Owner approves host and cadence, or delegates after a quota check.

## U-09 Email verification policy
**Question.** Is a verified email required for all authenticated access, or only for checkout and context creation?
**Why it matters.** Firebase users start unverified; gating affects onboarding UX and abuse resistance.
**Options.** Verified for every authenticated request; verified only to create a Customer/Merchant context and to check out (public browsing open); no requirement.
**Evidence.** `flows.md` §1 provisions only the identity on the first authenticated request and creates Customer/Merchant contexts explicitly; `requirements-traceability.md` AUTH-01 records email verification as **[PROPOSED, U-09]**. AUTH-01/04 state no verification policy.
**Recommendation.** Require a verified email to create a context and to check out; allow public browsing.
**Cost/complexity.** Firebase verification email plus resend UX; no extra email provider needed.
**Approval needed.** Owner approves the policy.

## U-10 Dormant paused stores after merchant closure
**Question.** The confirmed rule allows merchant closure when every store is `PAUSED` or `CLOSED`. Who may reactivate or close a store left `PAUSED` and dormant after the merchant context is closed?
**Why it matters.** No merchant context remains to act on the store; it must not sell, and its products and orders must stay retained. Leaving it unreachable is a data-ownership dead end.
**Options.** Admin-only reactivation/closure with audit (recommended); leave dormant and read-only forever; automatic closure (rejected: the confirmed rule forbids automatic cleanup).
**Evidence.** `.planning/PROJECT.md` and `README.md` line 31 confirm "no `ACTIVE` store"; `store-lifecycle.mmd` shows `PAUSED` as a valid closure precondition; `identity-lifecycle.mmd` was corrected to the same wording.
**Recommendation.** Admin-only, audited handling of dormant stores. Do not auto-close, cancel, fulfil or refund anything.
**Cost/complexity.** Small admin action and audit surface; no new background job.
**Approval needed.** Owner confirms who may act on dormant stores after merchant closure.

## U-11 Test database
**Question.** May tests and local development use a Docker PostgreSQL while Neon remains the sole production database?
**Why it matters.** "Neon is the sole primary application database" could be read as forbidding any other PostgreSQL instance.
**Options.** Local Docker Postgres for tests/dev (recommended); Neon branches; a shared Neon dev database.
**Evidence.** OPS-05 requires Docker/Compose; `README.md` line 29 states Neon is the sole primary application database. No conflict is stated.
**Recommendation.** Confirm the constraint applies to deployed application data; use Docker Postgres for local tests/dev (Neon branches optionally for previews).
**Cost/complexity.** Low; testcontainers or Compose.
**Approval needed.** Owner confirmation. This is a clarification, not a blocker.

## U-12 Session revocation policy
**Question.** Do we rely on local status plus one-hour token expiry, or also call `checkRevoked` on sensitive routes?
**Why it matters.** Deleted or suspended accounts must be denied immediately, but `checkRevoked` costs a Firebase call per request.
**Options.** Local status only; `checkRevoked` on every request; hybrid.
**Evidence.** `README.md` line 33 (local denial while a token is still valid); `flow-account-closure.mmd` note.
**Recommendation.** Local authorization on every request, plus `checkRevoked` (or refresh-token revocation) on admin and sensitive actions such as password/email change and account closure.
**Cost/complexity.** Extra network latency on sensitive routes only, versus all routes.
**Approval needed.** Owner approves the hybrid policy.

## U-13 PAUSED store sales behaviour
**Question.** Does a `PAUSED` store stop new sales, or remain sellable while temporarily paused?
**Why it matters.** It controls storefront visibility, cart/checkout availability and whether a paused store can safely satisfy the merchant-closure gate.
**Options.** Non-selling and reactivatable (baseline); sellable with reduced visibility; no defined behaviour.
**Evidence.** The confirmed rules define `ACTIVE`/`PAUSED`/`CLOSED` and allow merchant closure with paused stores, but do not state whether `PAUSED` blocks sales. `flows.md` treats it as non-selling **[PROPOSED]**.
**Recommendation.** `PAUSED` stops new sales and preserves order access, matching the ordinary meaning of pause and the closure gate.
**Cost/complexity.** Small availability filter; no extra infrastructure.
**Approval needed.** Owner confirms the sales behaviour.

## U-14 Offsite backup destination and RPO/RTO
**Question.** Where do off-Neon backups go, how long are they kept, and what recovery point/time objectives (RPO/RTO) apply?
**Why it matters.** Neon Free provides 6 h PITR and one manual snapshot. A lost project, an accidental destructive migration discovered late, or a bug that corrupts rows beyond the window would lose orders, payment ledgers and tombstones. RPO/RTO drive the backup cadence and the restore procedure.
**Options.** Encrypted logical dump to free object storage on a schedule (destination to be chosen); Neon branch snapshots; rely on PITR only. RPO from hours to a day; RTO depends on how often restore is rehearsed.
**Evidence.** `operations-cost.md` §2 (6 h PITR, one snapshot), §5.1, §10 runbook; `security-reliability.md` data-loss invariant; `domain-model.md` §9 (retained business records).
**Recommendation.** Daily encrypted logical dump off Neon plus a rehearsed restore drill; provisional target RPO ≤ 24 h and RTO ≤ 4 h, owner to confirm.
**Cost/complexity.** Storage is small for this dataset; the real cost is writing and testing the restore runbook. No paid service is assumed.
**Approval needed.** Owner chooses the destination, dump retention and the RPO/RTO targets. No legal retention period is implied.

## Not unresolved
Confirmed decisions that this register must not reopen:
- Firebase Authentication as the identity provider (email/password first).
- PostgreSQL on Neon as the sole primary application database; no Firestore, no dual-write.
- One root identity may own a Customer Account, a Merchant Account, or both; separate context IDs share one credential.
- Merchant Account → many Stores.
- Store lifecycle `ACTIVE`/`PAUSED`/`CLOSED`; `CLOSED` is irreversible.
- Merchant closure requires no `ACTIVE` store and no outstanding seller obligations, with no automatic cancellation, fulfilment or refund.
- Customer closure is blocked while outstanding orders exist; it removes the profile and address book but preserves order-owned address snapshots; the root identity is deleted only when the final context closes.
- Administrators are an isolated privileged category: no public signup, no ordinary escalation, no shared credentials.
- Phase 1.1 is excluded.
- Money is integer paise; shipping is ₹40 flat, free at a ₹500 subtotal; totals are backend-derived.
- Carts are authenticated-customer-only and never reserve stock; checkout uses an atomic conditional stock decrement.
- Product images come only from the admin-curated gallery; merchants do not upload.
- Payment is a deterministic mock with success, known failure, lost response and service unavailability; `UNKNOWN` is never treated as `FAILED`.

Mechanism-level details *inside* these confirmed areas (for example, which admin isolation mechanism) remain open above; the principle itself is settled.
