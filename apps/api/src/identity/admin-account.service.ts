import { Injectable, Optional } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import type { VerifiedFirebaseIdentity } from '../common/auth/auth.types';
import { validateEnv, type AppConfig } from '../common/config/env.validation';
import {
  AdminAccountRepository,
  type AdminAccountRecord,
} from './admin-account.repository';

/** Stable domain code for the last-admin refusal (T-1.2-07). */
export const LAST_ADMIN_PROTECTED_CODE = 'LAST_ADMIN_PROTECTED';

/** Thrown when disable/remove would leave zero ACTIVE AdminAccounts. */
export class LastAdminProtectionError extends Error {
  readonly code = LAST_ADMIN_PROTECTED_CODE;
  constructor() {
    super('Refusing to remove the last active administrator.');
    this.name = 'LastAdminProtectionError';
  }
}

export class AdminAccountNotFoundError extends Error {
  constructor() {
    super('Admin account not found.');
    this.name = 'AdminAccountNotFoundError';
  }
}

function normalizeEmail(email: string): string {
  return email.trim().toLowerCase();
}

function isUniqueViolation(error: unknown): boolean {
  return error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002';
}

/**
 * Separate administrator authority (AUTH-05, ADR-002, D-11/D-12).
 *
 * Authority is ONLY a local AdminAccount row — never an email allowlist and
 * never a Firebase custom claim. `BOOTSTRAP_ADMIN_EMAIL` is a first-boot-only
 * seed: it can create the very first row, and only while zero AdminAccount
 * rows exist. The count>0 early return happens BEFORE any env comparison, so
 * after the first row the env var is inert (changing/adding/removing it
 * grants nothing).
 *
 * `resolveBootstrapAdmin` MUST be called only from the admin guard, after
 * `verifyIdToken(token, { checkRevoked: true })` has passed (D-11/D-18) —
 * never from ordinary provisioning/resolution.
 */
@Injectable()
export class AdminAccountService {
  private readonly config: AppConfig;

  // Validated-config injection mirroring FirebaseTokenVerifierService
  // (@Optional AppConfig ?? validateEnv()): the bootstrap email comes only
  // from the validated, frozen AppConfig snapshot, never the raw
  // environment (MEDIUM-05).
  constructor(
    private readonly repository: AdminAccountRepository,
    @Optional() config?: AppConfig,
  ) {
    this.config = config ?? validateEnv();
  }

  /**
   * First-admin bootstrap resolution. All conjunctive (D-11): zero rows
   * (checked FIRST) — env BOOTSTRAP_ADMIN_EMAIL set and normalized-equal to
   * the verified email — emailVerified === true — no ordinary User row for
   * the UID. (checkRevoked is the caller's guard precondition.) Returns the
   * created/re-read winner row, or null when any condition fails. A unique
   * `firebase_uid` race loser re-reads and returns the winner's row.
   */
  async resolveBootstrapAdmin(
    identity: VerifiedFirebaseIdentity,
  ): Promise<AdminAccountRecord | null> {
    // Env-inert early return: once any AdminAccount exists the env var is
    // never consulted again (D-11). This check precedes ALL env comparison.
    if ((await this.repository.countAdminAccounts()) > 0) {
      return null;
    }
    // Validated snapshot only (MEDIUM-05): validateEnv already trimmed and
    // lowercased it, and the count>0 guard above keeps it inert afterwards.
    const bootstrapEmail = this.config.bootstrapAdminEmail;
    if (bootstrapEmail === undefined || bootstrapEmail.length === 0) return null;
    if (identity.emailVerified !== true) return null;
    if (identity.email === null || normalizeEmail(identity.email) !== bootstrapEmail) {
      return null;
    }
    // D-10 app check: an ordinary User row for this UID forbids admin.
    if (await this.repository.hasOrdinaryUser(identity.firebaseUid)) return null;

    try {
      // Row + LifecycleEvent audit written atomically by the repository
      // under the advisory lock; a concurrent winner means null here.
      return await this.repository.createBootstrapAdminWithAudit({
        firebaseUid: identity.firebaseUid,
        email: normalizeEmail(identity.email),
      });
    } catch (error: unknown) {
      // WR-04: mirror provisioning (identity.service): a concurrent
      // provisioning may have created the ordinary User row after our
      // pre-check, making the admin insert hit the disjointness trigger
      // (a RAISE EXCEPTION, not P2002). Re-check and deny cleanly (null)
      // instead of propagating a 500.
      if (await this.repository.hasOrdinaryUser(identity.firebaseUid)) return null;
      const winner = await this.repository.findByFirebaseUid(identity.firebaseUid);
      if (winner !== undefined) return winner.status === 'ACTIVE' ? winner : null;
      if (isUniqueViolation(error)) return null;
      throw error;
    }
  }

  /**
   * Admin principal resolution for the admin guard: an existing ACTIVE row
   * (with no ordinary User row for the UID — disjointness app-check) is the
   * principal; otherwise first-admin bootstrap may create one. Returns null
   * for DISABLED rows and every bootstrap rejection. Never falls back to an
   * ordinary principal (and the ordinary resolvers never fall back here).
   */
  async resolveAdminPrincipal(
    identity: VerifiedFirebaseIdentity,
  ): Promise<AdminAccountRecord | null> {
    const existing = await this.repository.findByFirebaseUid(identity.firebaseUid);
    if (existing !== undefined) {
      if (existing.status !== 'ACTIVE') return null;
      if (identity.emailVerified !== true) return null;
      if (await this.repository.hasOrdinaryUser(identity.firebaseUid)) return null;
      return existing;
    }
    return this.resolveBootstrapAdmin(identity);
  }

  /**
   * Disable an admin, refusing to leave zero ACTIVE admins (D-12). The
   * count-check and the write run in ONE locked transaction in the
   * repository (MEDIUM-02) — no count-then-write outside a transaction.
   */
  async disableAdmin(adminAccountId: string): Promise<AdminAccountRecord> {
    const result = await this.repository.disableAdminWithLastAdminGuard(adminAccountId);
    if (result.kind === 'not_found') throw new AdminAccountNotFoundError();
    if (result.kind === 'last_admin') throw new LastAdminProtectionError();
    return result.record;
  }

  /** Remove an admin, refusing to leave zero ACTIVE admins (D-12). */
  async removeAdmin(adminAccountId: string): Promise<void> {
    const result = await this.repository.removeAdminWithLastAdminGuard(adminAccountId);
    if (result.kind === 'not_found') throw new AdminAccountNotFoundError();
    if (result.kind === 'last_admin') throw new LastAdminProtectionError();
  }
}
