import { Injectable } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { PrismaService } from '../common/database/prisma.service';

function isUniqueViolation(error: unknown): boolean {
  return error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002';
}

/** Bounded whole-transaction retries for the orphan-placeholder race (MEDIUM-03). */
const BEGIN_DELETION_MAX_ATTEMPTS = 3;

/**
 * Focused persistence for local-first account deletion (ADR-004, D-08/D-09).
 *
 * ONE transaction denies local access: the user becomes DELETION_PENDING
 * with email/displayName cleared and firebase_uid retained, a PendingDeletion
 * row keyed by the LOCAL user id only is upserted, and an audit event is
 * appended. The provider call happens only after this commit. Finalization
 * (provider deletion confirmed or user-not-found) clears the UID, removes
 * the pending row and retains the user row for FK/audit integrity.
 * Audit details carry stable code classes only — never UID or email.
 */
@Injectable()
export class AccountLifecycleRepository {
  constructor(private readonly prisma: PrismaService) {}

  /** D-10 app check (mirrors IdentityRepository): an admin UID must never
   * enter the ordinary deletion placeholder flow. */
  async findAdminByFirebaseUid(firebaseUid: string): Promise<{ readonly id: string } | undefined> {
    const row = await this.prisma.adminAccount.findUnique({
      where: { firebaseUid },
      select: { id: true },
    });
    return row ?? undefined;
  }

  /**
   * Begin deletion for a verified Firebase UID. Provisioned users transition
   * ACTIVE -> DELETION_PENDING (repeat calls on DELETION_PENDING are safe:
   * the upsert never duplicates the pending row and no second audit event is
   * appended). Orphan identities (verified, never provisioned) get a minimal
   * placeholder user {firebaseUid only, DELETION_PENDING} in the same flow.
   */
  async beginDeletion(firebaseUid: string): Promise<{ readonly userId: string }> {
    // MEDIUM-03: two concurrent orphan deletions can both observe "no user"
    // and race the placeholder insert; the loser gets P2002 on
    // users_firebase_uid_key. PostgreSQL leaves the aborted transaction
    // failed, so the catch MUST sit outside the $transaction callback: the
    // whole transaction re-runs, the retry's findUnique sees the winner's
    // DELETION_PENDING row, and the existing-user branch (transitioned
    // guard) upserts idempotently with no second audit event. Non-P2002
    // errors propagate unchanged; after the budget the last error propagates.
    for (let attempt = 1; ; attempt++) {
      try {
        return await this.prisma.$transaction(async (tx) => {
          const existing = await tx.user.findUnique({
            where: { firebaseUid },
            select: { id: true, lifecycleStatus: true },
          });

          let userId: string;
          let transitioned = false;
          if (existing === null) {
            const created = await tx.user.create({
              data: {
                firebaseUid,
                email: null,
                displayName: null,
                lifecycleStatus: 'DELETION_PENDING',
              },
              select: { id: true },
            });
            userId = created.id;
            transitioned = true;
          } else {
            userId = existing.id;
            // WR-06: derive `transitioned` from the update's OWN predicate,
            // not the stale read above. Two concurrent calls can both read
            // ACTIVE; the loser's updateMany blocks on the row lock and
            // re-evaluates `lifecycleStatus: 'ACTIVE'` against the winner's
            // committed DELETION_PENDING row, so count=0 and no second
            // transition event is appended. DELETION_PENDING rows need no
            // profile change — the transition already cleared them atomically.
            const updated = await tx.user.updateMany({
              where: { id: userId, lifecycleStatus: 'ACTIVE' },
              data: {
                lifecycleStatus: 'DELETION_PENDING',
                email: null,
                displayName: null,
              },
            });
            transitioned = updated.count === 1;
          }

          await tx.pendingDeletion.upsert({
            where: { userId },
            create: { userId, attempts: 0, status: 'PENDING', nextAttemptAt: new Date() },
            update: {},
          });

          if (transitioned) {
            await tx.lifecycleEvent.create({
              data: {
                userId,
                eventType: 'PROFILE_ANONYMIZED',
                outcome: 'DELETION_PENDING',
              },
            });
          }
          return { userId };
        });
      } catch (error: unknown) {
        if (!isUniqueViolation(error) || attempt >= BEGIN_DELETION_MAX_ATTEMPTS) {
          throw error;
        }
        // P2002 loser: retry the whole transaction; the winner row is now
        // visible and the existing-user branch above resolves idempotently.
      }
    }
  }

  /**
   * Finalize after confirmed provider deletion (or user-not-found): the user
   * becomes ANONYMIZED, firebase_uid is cleared, and the pending row is
   * removed — all in one transaction.
   */
  async finalizeDeletion(userId: string): Promise<void> {
    await this.prisma.$transaction(async (tx) => {
      // IN-01: guard on the update's own predicate. Concurrent sync + sweep
      // finalization (or the sweep's UID-null branch) can both reach here;
      // the loser's updateMany re-evaluates DELETION_PENDING against the
      // winner's committed ANONYMIZED row, gets count=0, and appends no
      // second ANONYMIZED event. Unknown ids no-op instead of throwing P2025.
      const updated = await tx.user.updateMany({
        where: { id: userId, lifecycleStatus: 'DELETION_PENDING' },
        data: {
          lifecycleStatus: 'ANONYMIZED',
          email: null,
          displayName: null,
          firebaseUid: null,
        },
      });
      if (updated.count === 0) return;
      await tx.pendingDeletion.deleteMany({ where: { userId } });
      await tx.lifecycleEvent.create({
        data: { userId, eventType: 'PROFILE_ANONYMIZED', outcome: 'ANONYMIZED' },
      });
    });
  }

  /**
   * Record a failed provider attempt against the pending row: attempts+1,
   * sanitized error class, next_attempt_at from capped backoff. Local denial
   * is untouched — a provider failure NEVER restores access (T-1.2-09).
   */
  async recordDeletionFailure(
    userId: string,
    errorCode: string,
    nextAttemptAt: Date,
  ): Promise<void> {
    await this.prisma.$transaction(async (tx) => {
      await tx.pendingDeletion.update({
        where: { userId },
        data: {
          attempts: { increment: 1 },
          lastErrorCode: errorCode,
          nextAttemptAt,
          status: 'PENDING',
        },
      });
      await tx.lifecycleEvent.create({
        data: {
          userId,
          eventType: 'PROVIDER_REVOCATION_FAILED',
          outcome: 'FAILED',
          detail: errorCode,
        },
      });
    });
  }

  /** UID resolution at attempt time only (D-09): the pending row never copies it. */
  async findFirebaseUidByUserId(userId: string): Promise<string | null> {
    const row = await this.prisma.user.findUnique({
      where: { id: userId },
      select: { firebaseUid: true },
    });
    return row?.firebaseUid ?? null;
  }

  /**
   * Claim due pending rows for one sweep run. Each row is claimed with an
   * atomic conditional update (next_attempt_at pushed to a short lease) so a
   * concurrent or crashed runner cannot double-drive it; a crashed attempt
   * becomes due again when the lease lapses. Returns claimed rows carrying
   * the LOCAL user id only.
   */
  async claimDuePendingDeletions(
    now: Date,
    batch: number,
    leaseMs: number,
  ): Promise<readonly { readonly userId: string; readonly attempts: number }[]> {
    const due = await this.prisma.pendingDeletion.findMany({
      where: {
        status: 'PENDING',
        OR: [{ nextAttemptAt: null }, { nextAttemptAt: { lte: now } }],
      },
      select: { id: true, userId: true, attempts: true, nextAttemptAt: true },
      orderBy: [{ nextAttemptAt: 'asc' }, { createdAt: 'asc' }],
      take: batch,
    });

    const claimed: { userId: string; attempts: number }[] = [];
    const leaseUntil = new Date(now.getTime() + leaseMs);
    for (const row of due) {
      const result = await this.prisma.pendingDeletion.updateMany({
        where: {
          id: row.id,
          status: 'PENDING',
          ...(row.nextAttemptAt === null
            ? { nextAttemptAt: null }
            : { nextAttemptAt: row.nextAttemptAt }),
        },
        data: { nextAttemptAt: leaseUntil },
      });
      if (result.count === 1) {
        claimed.push({ userId: row.userId, attempts: row.attempts });
      }
    }
    return claimed;
  }
}
