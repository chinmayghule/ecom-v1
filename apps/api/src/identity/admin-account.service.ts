import { Injectable } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import type { VerifiedFirebaseIdentity } from '../common/auth/auth.types';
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
  constructor(private readonly repository: AdminAccountRepository) {}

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
    // Read per call so an env change is observable without a restart; the
    // count>0 guard above is what makes that change inert afterwards.
    const bootstrapEmail = normalizeEmail(process.env['BOOTSTRAP_ADMIN_EMAIL'] ?? '');
    if (bootstrapEmail.length === 0) return null;
    if (identity.emailVerified !== true) return null;
    if (identity.email === null || normalizeEmail(identity.email) !== bootstrapEmail) {
      return null;
    }
    // D-10 app check: an ordinary User row for this UID forbids admin.
    if (await this.repository.hasOrdinaryUser(identity.firebaseUid)) return null;

    try {
      // Row + LifecycleEvent audit written atomically by the repository.
      return await this.repository.createBootstrapAdminWithAudit({
        firebaseUid: identity.firebaseUid,
        email: normalizeEmail(identity.email),
      });
    } catch (error: unknown) {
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

  private async assertNotLastActiveAdmin(target: AdminAccountRecord): Promise<void> {
    if (target.status !== 'ACTIVE') return;
    if ((await this.repository.countActiveAdminAccounts()) <= 1) {
      throw new LastAdminProtectionError();
    }
  }

  /** Disable an admin, refusing to leave zero ACTIVE admins (D-12). */
  async disableAdmin(adminAccountId: string): Promise<AdminAccountRecord> {
    const target = await this.repository.findById(adminAccountId);
    if (target === undefined) throw new AdminAccountNotFoundError();
    await this.assertNotLastActiveAdmin(target);
    if (target.status === 'DISABLED') return target;
    return this.repository.setAdminStatus(adminAccountId, 'DISABLED');
  }

  /** Remove an admin, refusing to leave zero ACTIVE admins (D-12). */
  async removeAdmin(adminAccountId: string): Promise<void> {
    const target = await this.repository.findById(adminAccountId);
    if (target === undefined) throw new AdminAccountNotFoundError();
    await this.assertNotLastActiveAdmin(target);
    await this.repository.deleteAdminAccount(adminAccountId);
  }
}
