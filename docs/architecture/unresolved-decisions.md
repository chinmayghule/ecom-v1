# Unresolved Owner Decisions

**Status:** owner-decision register, companion to [`README.md`](README.md). **Date:** 2026-12-08 (updated 2026-12-09). Every item is now decided by the owner and is kept below for traceability; **U-19** and **U-20** were resolved on 2026-12-09.

This register lists genuine owner decisions or missing owner input: items where the answer changes product behaviour, security posture, legal exposure, cost or scope, and where the architecture lead cannot decide alone. Ordinary technical choices and settled decisions are not listed (see [Not unresolved](#not-unresolved)).

An item closes when the owner records a decision with date and rationale. It is then marked **RESOLVED** and carried in [Resolved owner decisions](#resolved-owner-decisions) for traceability. An item that is only partly decided stays listed as **PARTIALLY RESOLVED** with the remaining part recorded. A recommendation is not a decision, and no agent preference closes an item.

## Status at a glance

| ID | Item | Status |
|---|---|---|
| U-02 | Administrator MFA and recovery | Resolved |
| U-03 | Jurisdiction and legal retention | Resolved |
| U-05 | Delivery confirmation actor | Resolved |
| U-06 | Admin account/store management scope | Resolved |
| U-07 | Payment service-unavailable semantics | Resolved |
| U-08 | Scheduler cadence and fallback requests | Resolved |
| U-09 | Email verification policy | Resolved |
| U-11 | Test database | Resolved |
| U-12 | Session revocation policy | Resolved |
| U-14 | Offsite backup destination and RPO/RTO | Resolved |
| U-15 | Payment inquiry retry policy and manual-review authority | Resolved |
| U-16 | Inventory hold during an inconclusive payment | Resolved |
| U-17 | Public Image Credits page | Resolved |
| U-18 | Explicit identity provisioning and tombstone permanence | Resolved |
| U-19 | Store-closure verification mechanism | Resolved |
| U-20 | Background-jobs code organisation | Resolved |
| M4 | Cold-start recovery | Resolved |
| M6 | Checkout concurrency | Resolved |
| M7 | Orphan Firebase identities | Resolved |

## U-02 Administrator MFA and recovery
**Status:** RESOLVED (owner, 2026-12-09). The single-admin bootstrap/recovery runbook is documented; the recovery route is corrected for a single-admin arrangement.
**Question.** Which MFA is required for administrators, and how is recovery handled?
**Decision.**
- Administrator authentication uses **passwordless email-link sign-in** (Firebase email-link).
- There is **no TOTP, MFA, SMS or recovery codes**.
- The separate admin Firebase identity and the local `AdminAccount` authorization authority are **unchanged**.
- Recovery is a **fresh email link to the registered admin address**.
- For a **single-admin arrangement**, access to that mailbox is the **authentication boundary**. If the sole administrator loses the mailbox, in-band recovery is impossible: recovery requires **out-of-band operator access** to the Firebase project owner console and the database to provision a replacement admin identity.
- Where another active administrator exists, that administrator may provision the replacement identity out-of-band instead.
- **Last-admin protection stays**: an administrator cannot be removed or demoted if that would leave none.
**Why it matters.** Admin accounts act across all tenants; a single admin with no recovery path is both a compromise risk and a lockout risk.
**Bootstrap/recovery runbook (RESOLVED, owner 2026-12-09).** The single-admin runbook is documented in [`operations-cost.md`](operations-cost.md) §10.1: the owner holds Firebase project-owner console access and database access, and a replacement `AdminAccount` (with its separate Firebase admin user) is seeded by an audited one-off procedure. The runbook does not assume that a second administrator exists.
**Evidence (at decision time).** Firebase MFA support and Spark/Identity Platform cost were not fully confirmed in this repository.
**Cost/complexity.** Email-link sign-in UI, a last-admin guard, and a documented out-of-band replacement procedure. No TOTP enrolment, SMS cost or recovery-code store.

## U-03 Jurisdiction and legal retention
**Status:** RESOLVED (owner, 2026-12-08).
**Question.** Which jurisdiction(s) govern the platform, and what legal retention applies to orders, address snapshots, audit records and identity deletion records?
**Decision.** This is a **personal portfolio project, not a commercial product**. No jurisdiction-specific legal-retention policy or legal-compliance implementation is required. No jurisdiction or retention period is invented. Records are still retained for **referential integrity**, and the existing technical deletion model is unchanged.
**Why it matters.** It previously seemed to set retention periods, deletion exceptions, what the privacy and terms pages (CATL-07) may claim, and whether indefinite business-record retention was acceptable.
**Evidence.** `docs/identity/account-deletion.md` §"Legal retention not implemented".
**Cost/complexity.** None: this removes legal review and retention-job work from scope.
**Scope note.** Document the project as a portfolio project, not a commercial service with legal-retention obligations. Revisit only if it becomes commercial.

## U-05 Delivery confirmation actor
**Status:** RESOLVED (owner, 2026-12-08).
**Question.** Who marks an order `DELIVERED`: the customer, an administrator, or the merchant?
**Decision.**
- The **system / simulated carrier confirms delivery**.
- **Customers may confirm receipt or report an issue.**
- **Admin corrections require evidence and an audit record.**
- The **merchant cannot self-declare delivery**.
**Why it matters.** `DELIVERED` is terminal and affects obligations, retention and authorization; a self-interested party should not control it alone.
**Evidence.** MERC-07 (merchant marks orders shipped); ORDR-05 includes `SHIPPED → DELIVERED`, but no requirement named the actor.
**Cost/complexity.** Carrier-confirmation handling, customer receipt/issue UI, and an evidenced admin-correction path with audit.

## U-06 Admin account/store management scope
**Status:** RESOLVED (owner, 2026-12-08).
**Question.** What concrete actions do ADMN-01 ("manage accounts") and ADMN-02 ("manage merchants/stores") include?
**Decision.** The documented **minimum operational scope**:
- account/identity visibility and session revocation;
- merchant/store/obligation visibility;
- product takedown;
- category management;
- image-gallery management;
- order/payment/job visibility;
- audit history.

No broad arbitrary state overrides and no unnecessary admin powers.
**Why it matters.** "Manage" is open-ended and can drift into enterprise moderation, which the requirements explicitly exclude.
**Evidence.** ADMN-01/02 and ADMN-04; the out-of-scope table excludes an enterprise admin/moderation platform.
**Cost/complexity.** Every action needs authorization, audit and reversal semantics; the scope deliberately stops short of suspension/pause state machines beyond what is listed.

## U-07 Payment service-unavailable semantics
**Status:** RESOLVED (owner, 2026-12-08).
**Question.** When the mock payment service is unavailable, does the attempt become `FAILED` (restock) or `UNKNOWN` (hold stock)?
**Decision.**
- Distinguish a **proven payment failure** from `UNKNOWN`.
- **Only a proven failure releases inventory.** An ambiguous outcome **retains the inventory hold**.
- **Pre-dispatch non-delivery must be proven by the adapter**; anything after dispatch without proof is `UNKNOWN`.
**Why it matters.** It changes customer messaging and whether stock is released or held until reconciliation.
**Evidence.** `README.md` line 36 (four mock scenarios); `payment-attempt-state.mmd` (`INITIATED → FAILED` for known pre-dispatch unavailability).
**Cost/complexity.** Low, provided the adapter contract makes the pre-dispatch/ambiguous boundary explicit.

## U-08 Scheduler cadence and fallback requests
**Status:** RESOLVED (owner, 2026-12-08) for cadence and approach.
**Question.** How often does the job heartbeat run, and should request-triggered reconciliation be used as a fallback?
**Decision.**
- Use **request-triggered reconciliation alongside scheduled recovery**.
- Keep the **two daily scheduler requests**, the **second 2–5 minutes after the first**.
- **Persist due work** and process **bounded batches**.
- **Six attempts or 24 hours** leads to **evidence-backed manual review**.
- **Do not claim guaranteed execution.**
- Exact clock times are an **operational setting**, not an open product decision.
**Why it matters.** Cadence affects how quickly payment reconciliation happens; request-triggered work reduces delay on a free tier that spins down.
**Evidence.** Render Free is the approved host (settled; see [Not unresolved](#not-unresolved)). Free-tier quota figures are time-sensitive and must be re-verified.
**Cost/complexity.** Bounded batches and persisted due work keep invocations economical while reducing reconciliation delay.

## U-09 Email verification policy
**Status:** RESOLVED (owner, 2026-12-08).
**Decision.** Email verification is **required before protected account usage**. **Public browsing remains available.**
**Why it matters.** Firebase users start unverified; gating affects onboarding UX and abuse resistance.
**Evidence (at decision time).** `flows.md` §1 provisioned only the identity on the first authenticated request and created Customer/Merchant contexts explicitly; `requirements-traceability.md` AUTH-01 recorded email verification as **[PROPOSED, U-09]**.
**Cost/complexity.** Firebase verification email plus resend UX; no extra email provider needed.

## U-11 Test database
**Status:** RESOLVED (owner, 2026-12-08).
**Decision.** **Docker PostgreSQL for local development and testing; Neon for deployed application data.**
**Why it matters.** "Neon is the sole primary application database" could be read as forbidding any other PostgreSQL instance; the owner clarified it applies to deployed application data.
**Evidence.** OPS-05 requires Docker/Compose; `README.md` line 29 states Neon is the sole primary application database.
**Cost/complexity.** Low; testcontainers or Compose.

## U-12 Session revocation policy
**Status:** RESOLVED (owner, 2026-12-08).
**Question.** Do we rely on local status plus one-hour token expiry, or also call `checkRevoked` on sensitive routes?
**Decision.** **Hybrid revocation**:
- **local account-state checks on every protected request**;
- **Firebase revocation checks for admin routes and sensitive operations**;
- **fail closed** when a required privileged check is unavailable.
**Why it matters.** Deleted or suspended accounts must be denied immediately, but `checkRevoked` costs a Firebase call per request.
**Evidence.** `README.md` line 33 (local denial while a token is still valid); `flow-account-closure.mmd` note.
**Cost/complexity.** Extra network latency on sensitive routes only, versus all routes.

## U-14 Offsite backup destination and RPO/RTO
**Status:** RESOLVED (owner, 2026-12-08).
**Question.** Where do off-Neon backups go, how long are they kept, and what recovery point/time objectives (RPO/RTO) apply?
**Decision.** **Do not implement backups, offsite storage, retention policies or disaster recovery.** Data loss is an **accepted project risk**. This is a **zero-spend portfolio project with no production data**. Neon's existing **6 h PITR plus one manual snapshot** are residual provider capabilities only: they are not a project backup strategy, are not relied upon, and are not guaranteed.
**Informational guidance only (no implementation task).** If this were a production system, reasonable strategies would include automated encrypted offsite PostgreSQL backups, a defined retention window, periodic restore testing, and written recovery procedures. No provider is chosen and **no RPO/RTO is set** by this register.
**Why it matters.** A lost project, an accidental destructive migration discovered late, or a bug that corrupts rows beyond the PITR window would lose orders, payment ledgers and deletion records.
**Evidence.** `operations-cost.md` §2 (6 h PITR, one snapshot), §5.1, §10 runbook; `security-reliability.md` data-loss invariant; `domain-model.md` §9 (retained business records).
**Cost/complexity.** None in scope. The residual risk is accepted rather than mitigated.

## U-15 Payment inquiry retry policy and manual-review authority
**Status:** RESOLVED (owner, 2026-12-08).
**Question.** After an inconclusive payment, what is the retry policy, which exact event moves an attempt to manual review, and what may an administrator do there? What evidence is sufficient to mark the final outcome, and what do customers and merchants see while it is unresolved?
**Decision.**
- Retry is bounded by **six payment attempts or 24 hours, whichever first**, then moves to **evidence-backed, audited manual review**.
- Admins **cannot manufacture payment outcomes or override insufficient evidence**; no additional admin powers beyond review.
- **Evidence for success:** a terminal gateway/inquiry result showing `SUCCEEDED`, with amount, provider reference, timestamp and matching idempotency key, corroborated by the local ledger.
- **Evidence for failure:** a terminal gateway/inquiry result showing `FAILED`/declined with no successful charge, or provider confirmation that no charge exists.
- A **timeout, absent inquiry or `UNKNOWN` is insufficient** evidence.
- **Messaging while unresolved:** the customer sees "payment is being confirmed, do not retry"; the merchant sees the order as not fulfilable; the admin sees the aged review queue. After a proven success or failure the ordinary confirmation/failure message applies.
- **Audit** the actor, attempt, prior state, evidence references, disposition and timestamp.
**Why it matters.** The attempt may already have charged the customer. Retrying too eagerly can double-charge; giving up too soon leaves stock and money in limbo.
**Evidence.** `payment-attempt-state.mmd` (`UNKNOWN` is never treated as `FAILED`); `README.md` line 36 (mock scenarios include lost response); `operations-cost.md` reconciliation note.
**Cost/complexity.** Modest: a retry scheduler, an admin review queue with audit, and customer/merchant messaging states.

## U-16 Inventory hold during an inconclusive payment
**Status:** RESOLVED (owner, 2026-12-08).
**Decision.** **Keep inventory held while the payment outcome is inconclusive. Release it only on a proven failure, not merely a timeout.**
**Why it matters.** Releasing stock risks overselling if the payment later succeeds; holding it indefinitely can strand inventory and block other customers. The owner chose the safe hold.
**Evidence.** `flows.md` §6–7 (an unresolved `UNKNOWN` is never restocked; timeout/lost response after dispatch stays `UNKNOWN` with stock held); `decisions/ADR-010-payment-attempt-ledger-unknown.md` (`UNKNOWN` is never treated as `FAILED`; an `UNKNOWN` attempt may hold stock); `domain-model.md` stock-decrement invariant.
**Cost/complexity.** Low; the hold ends when reconciliation or manual review proves success or failure.

## U-17 Public Image Credits page
**Status:** RESOLVED (owner, 2026-12-08).
**Decision.** **The public Image Credits page is required.**
**Why it matters.** Product images come from an admin-curated gallery that may include third-party or licensed sources; attribution can be a legal or courtesy obligation, and the page is user-visible scope.
**Evidence.** `README.md` image-gallery decision; the page was previously suggested but not decided.
**Cost/complexity.** Low: one static page and a maintained source list.

## U-18 Explicit identity provisioning and tombstone permanence
**Status:** RESOLVED (owner, 2026-12-08).
**Decision.**
- Identity provisioning is **explicit and fail-closed**.
- There is **no permanent HMAC tombstone**.
- The **local pending-deletion record and provider UID are retained until Firebase deletion is confirmed**, then the retained UID is cleared.
- There is **no email-based identity reconnection**.
**Why it matters.** Implicit provisioning can recreate or shadow an identity mid-deletion; a permanent tombstone may conflict with erasure expectations.
**Distinction to preserve.** The retained record is a **temporary pending-deletion record**, not a permanent pseudonymous tombstone. It exists only while provider deletion is outstanding.
**Evidence.** `docs/identity/account-deletion.md`; `flows.md` §1 (identity provisioned on first authenticated request); `identity-lifecycle.mmd`.
**Cost/complexity.** Moderate: provisioning checks, race handling and deleted-state guards.
**Note.** Legal retention is now settled by U-03: no jurisdiction-specific retention policy is required, and records are kept for referential integrity.

## U-19 Store-closure verification mechanism
**Status:** RESOLVED (owner, 2026-12-09).
**Question.** What explicit verification must a merchant complete before a Store is closed (`ACTIVE`/`PAUSED` → `CLOSED`, irreversible)?
**Decision.**
- Store closure must **not be a single-click delete**; it requires an explicit verification step.
- The merchant must **type the exact Store name**.
- The merchant must **tick explicit consequence-acknowledgement checkboxes** covering what closure means: the action is irreversible, the Store can no longer trade, outstanding seller obligations must already be resolved, and the merchant keeps read-only history access.
- The merchant must complete a **recent Firebase re-authentication** immediately before closure.
- **No email OTP** is used.
- The API **validates the entire proof server-side** (exact name, every required acknowledgement, fresh re-authentication) and **audits** the closure with actor, Store, prior/next state and the verification method.

**Why it matters.** `CLOSED` is irreversible and ends the Store's ability to trade; an accidental click would be destructive.
**Cost/complexity.** Modest: a confirmation flow, server-side validation, a re-authentication check and tests for the irreversible transition.

## U-20 Background-jobs code organisation
**Status:** RESOLVED (owner, 2026-12-09).
**Question.** Should background jobs be separate modules or internal services?
**Decision.** One **Jobs module** containing the dispatcher, the handler registry and the query services. **Handler implementations are owned by their domain modules.** There is a **single deployable** and **no separate worker**.
**Why it matters.** It shapes how job code is found, tested and extended, and whether the deployment grows an unnecessary worker process.
**Evidence.** Render Free is the approved host and scheduled jobs hit the existing backend (see [Not unresolved](#not-unresolved)); the decision keeps one deployable.

## M4 Cold-start recovery
**Status:** RESOLVED (owner, 2026-12-08).
**Decision.** Accept **best-effort cold-start recovery**. The two scheduled requests may both fail; later runs provide recovery. **Do not promise guaranteed job execution.**
**Why it matters.** A free-tier backend can be cold or unavailable at a scheduled tick; claiming guaranteed execution would overstate the system.
**Cost/complexity.** None beyond persisted due work (U-08) and honest operational documentation.

## M6 Checkout concurrency
**Status:** RESOLVED (owner, 2026-12-08).
**Decision.**
- Endpoint: **`POST /api/v1/checkout`**.
- The request body contains **`storeId`** and an **idempotency key**. Customer identity comes **only from the verified session**, never the client.
- Enforce **one order-placement operation per Customer at a time across all Stores** using a **database-backed, atomic, expiring lease/lock**.
- The lock covers only the **short-lived placement operation** and is released once the order and initial payment attempt are durably recorded, or placement definitively fails.
- An order whose payment is **`UNKNOWN` must not retain the placement lock**, so the Customer can place another order at another Store.
- Protect against **duplicate requests and crashes** with **persisted operation state and idempotency**; **lease expiry alone must never cause duplicate order creation**.
- **Order placement, persistent orders and independent payment attempts are distinct concepts.**
**Why it matters.** Concurrent checkout requests could double-create orders or double-charge a Customer; a long-held lock would also block a Customer whose first payment outcome is unknown.
**Cost/complexity.** Moderate: a lease table/row, idempotent operation records, and crash-recovery tests.

## M7 Orphan Firebase identities
**Status:** RESOLVED (owner, 2026-12-08).
**Decision.** Firebase identities without completed local account contexts are **allowed to remain**. There is **no automatic orphan-identity deletion**. Provide an **authenticated deletion path** for users who never completed provisioning.
**Why it matters.** Eager cleanup could delete an identity mid-provisioning; leaving them untouched is safe, and a self-service path still lets users remove an unwanted identity.
**Cost/complexity.** Low: an authenticated deletion endpoint with the same fail-closed guards as other identity operations.

## Resolved owner decisions

These decisions are authoritative and must not be reopened. The detailed entries above are kept for traceability.

- **U-02 (2026-12-08, runbook 2026-12-09):** Admin sign-in is passwordless email-link; no MFA/TOTP/SMS/recovery codes; separate admin Firebase identity and local `AdminAccount` authority unchanged; recovery by fresh email link; for a single admin the mailbox is the authentication boundary, and a lost sole-admin mailbox requires out-of-band operator access (Firebase project owner console + database) to provision a replacement; another active admin may do the same where one exists; last-admin protection stays. The single-admin bootstrap/recovery runbook is documented (`operations-cost.md` §10.1) with no second-admin assumption.
- **U-03 (2026-12-08):** Personal portfolio project; no jurisdiction-specific legal-retention policy or legal-compliance implementation required; no jurisdiction or retention period invented; records retained for referential integrity; technical deletion model unchanged.
- **U-05 (2026-12-08):** System/simulated carrier confirms delivery; customers may confirm receipt or report an issue; admin corrections require evidence and audit; merchant cannot self-declare delivery.
- **U-06 (2026-12-08):** Minimum operational admin scope (account/identity visibility and session revocation, merchant/store/obligation visibility, product takedown, category and gallery management, order/payment/job visibility, audit history); no broad arbitrary overrides.
- **U-07 (2026-12-08):** Distinguish proven payment failure from `UNKNOWN`; only proven failure releases inventory; ambiguous outcome keeps the hold; proven pre-dispatch non-delivery may fail, anything after dispatch without proof is `UNKNOWN`.
- **U-08 (2026-12-08):** Request-triggered reconciliation alongside scheduled recovery; two daily requests with the second 2–5 minutes later; persisted due work and bounded batches; six attempts or 24 hours then evidence-backed manual review; no guaranteed execution; exact clock times are an operational setting.
- **U-09 (2026-12-08):** Email verification is required before protected account usage; public browsing remains available.
- **U-11 (2026-12-08):** Docker PostgreSQL for local development and testing; Neon for deployed application data.
- **U-12 (2026-12-08):** Hybrid revocation: local account-state checks on every protected request; Firebase revocation checks for admin routes and sensitive operations; fail closed when a privileged check is unavailable.
- **U-14 (2026-12-08):** No backups, offsite storage, retention policies or disaster recovery; data loss is an accepted risk for this zero-spend portfolio project with no production data; Neon 6 h PITR plus one manual snapshot are residual provider capabilities only, not a backup strategy or guarantee; production strategies are informational only.
- **U-15 (2026-12-08):** Evidence-backed audited manual payment review; no manufactured outcomes or overrides of insufficient evidence; defined success/failure evidence; unresolved messaging for customer, merchant and admin; audit actor, attempt, prior state, evidence references, disposition and timestamp.
- **U-16 (2026-12-08):** Keep inventory held while the payment outcome is inconclusive; release only on a proven failure, never merely a timeout.
- **U-17 (2026-12-08):** The public Image Credits page is required.
- **U-18 (2026-12-08):** Explicit, fail-closed provisioning; no permanent HMAC tombstone; retain the local pending-deletion record and provider UID until Firebase deletion is confirmed, then clear the retained UID; no email-based identity reconnection.
- **M4 (2026-12-08):** Best-effort cold-start recovery; scheduled requests may both fail and later runs recover; no guaranteed job execution.
- **M6 (2026-12-08):** `POST /api/v1/checkout` with `storeId` and idempotency key; identity only from the verified session; one atomic expiring per-Customer placement lease across Stores; lock released after durable order/payment record or definitive failure; `UNKNOWN` payment does not retain it; persisted operation state and idempotency prevent duplicates; placement, orders and payment attempts are distinct.
- **M7 (2026-12-08):** Orphan Firebase identities may remain; no automatic deletion; authenticated deletion path for users who never completed provisioning.

- **U-19 (2026-12-09):** Store closure requires typing the exact Store name, explicit consequence-acknowledgement checkboxes and a recent Firebase re-authentication, validated server-side and audited; no email OTP.
- **U-20 (2026-12-09):** One Jobs module (dispatcher, handler registry, query services); handlers owned by domain modules; single deployable with no separate worker.

All register items are now resolved. Mechanism-level details *inside* these confirmed areas remain implementation details and are recorded in the design documents.

## Not unresolved
Confirmed decisions that this register must not reopen:
- Firebase Authentication as the identity provider. The Firebase auth emails (verification, email-link sign-in) are the only outbound email.
- PostgreSQL on Neon as the sole primary application database for deployed data; Docker PostgreSQL is approved for local development and testing; no Firestore, no dual-write.
- One root identity may own a Customer Account, a Merchant Account, or both; separate context IDs share one credential.
- Merchant Account → many Stores.
- Store lifecycle `ACTIVE`/`PAUSED`/`CLOSED`; `CLOSED` is irreversible; `PAUSED` accepts no new orders.
- Store closure is not a single-click delete; it requires typing the exact Store name, explicit consequence-acknowledgement checkboxes and a recent Firebase re-authentication, validated server-side and audited (U-19 resolved; no email OTP).
- Merchant closure requires every Store `CLOSED` and no outstanding seller obligations, with no automatic cancellation, fulfilment or refund.
- Customer closure is blocked while outstanding orders exist; it removes the profile and address book but preserves order-owned address snapshots; the root identity is deleted only when the final context closes.
- Administrators are an isolated privileged category: no public signup, no ordinary escalation, no shared credentials. One Firebase project with separate admin Firebase user records; local `AdminAccount` is the authority; no allowlist or custom claims.
- Administrator sign-in is passwordless email-link; there is no TOTP/MFA/SMS/recovery codes; for a single admin the registered mailbox is the authentication boundary; last-admin protection applies.
- Phase 1.1 is excluded.
- Money is integer paise; shipping is ₹40 flat, free at a ₹500 subtotal; totals are backend-derived.
- Carts are authenticated-customer-only and per-Store; checkout creates one order per Store with no combined checkout or order splitting, and carts never reserve stock; checkout uses an atomic conditional stock decrement.
- Product images come only from the admin-curated gallery; merchants do not upload. Gallery entries can be **deleted** (not archived); a deleted image URL may leave product references unavailable; the frontend renders a "no image found" fallback; deletion is **not blocked merely because products reference it**. The public Image Credits page is required.
- In-app notifications are in scope.
- Payment is a deterministic mock with success, known failure, lost response and service unavailability; `UNKNOWN` is never treated as `FAILED`; retry is capped at six attempts or 24 hours (whichever first) then evidence-backed audited manual review; inventory stays held until a proven failure.
- Email verification is required before protected account usage; public browsing remains available.
- Identity provisioning is explicit and fail-closed; there is no permanent HMAC tombstone; the pending-deletion record and provider UID are retained only until Firebase deletion is confirmed; no email-based reconnection.
- Session revocation is hybrid: local account-state checks on every protected request, Firebase revocation checks for admin routes and sensitive operations, fail closed when a privileged check is unavailable.
- Render Free is the approved backend host.
- Scheduled jobs run on cron-job.org against the existing backend with two daily requests (the second 2–5 minutes later as fallback), with PostgreSQL durable jobs; request-triggered reconciliation runs alongside scheduled recovery; exact clock times are an operational setting.
- Backups and disaster recovery are not implemented; data loss is an accepted risk for this zero-spend portfolio project with no production data; Neon 6 h PITR plus one manual snapshot are residual provider capabilities only, not a backup strategy or guarantee.
- This is a personal portfolio project; no jurisdiction-specific legal retention or legal-compliance implementation is required, and records are kept only for referential integrity under the existing technical deletion model.

Mechanism-level details *inside* these confirmed areas were resolved above; the principle itself is settled.
