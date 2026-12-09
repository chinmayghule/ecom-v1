import { Injectable } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { PrismaService } from '../common/database/prisma.service';

export type AdminAccountStatus = 'ACTIVE' | 'DISABLED';

export interface AdminAccountRecord {
  readonly id: string;
  readonly firebaseUid: string;
  readonly email: string | null;
  readonly status: AdminAccountStatus;
  readonly createdAt: Date;
  readonly updatedAt: Date;
}

/**
 * Single documented key for the transaction-scoped advisory lock that
 * serializes first-admin bootstrap and last-admin mutations (MEDIUM-01/02).
 * `pg_advisory_xact_lock` is session-transaction scoped: it is released
 * automatically at commit/rollback, so a crashed holder cannot wedge the
 * singleton invariant. One key for both invariants keeps them mutually
 * exclusive with each other as well as with themselves.
 */
const ADMIN_MUTATION_LOCK_KEY = 727_272_727;

export type GuardedAdminMutationResult =
  | { readonly kind: 'ok'; readonly record: AdminAccountRecord }
  | { readonly kind: 'last_admin' }
  | { readonly kind: 'not_found' };

const ADMIN_SELECT = {
  id: true,
  firebaseUid: true,
  email: true,
  status: true,
  createdAt: true,
  updatedAt: true,
} as const;

/**
 * Focused data access for the separate administrator authority (ADR-002).
 * The AdminAccount row is the SOLE admin authority: no env allowlist and no
 * Firebase custom claim is ever read here. Bootstrap creation writes the row
 * and its append-only LifecycleEvent audit in one transaction.
 */
@Injectable()
export class AdminAccountRepository {
  constructor(private readonly prisma: PrismaService) {}

  async countAdminAccounts(): Promise<number> {
    return this.prisma.adminAccount.count();
  }

  async countActiveAdminAccounts(): Promise<number> {
    return this.prisma.adminAccount.count({ where: { status: 'ACTIVE' } });
  }

  async findByFirebaseUid(firebaseUid: string): Promise<AdminAccountRecord | undefined> {
    const row = await this.prisma.adminAccount.findUnique({
      where: { firebaseUid },
      select: ADMIN_SELECT,
    });
    return row ?? undefined;
  }

  async findById(id: string): Promise<AdminAccountRecord | undefined> {
    const row = await this.prisma.adminAccount.findUnique({
      where: { id },
      select: ADMIN_SELECT,
    });
    return row ?? undefined;
  }

  async listActiveAdminAccounts(): Promise<readonly AdminAccountRecord[]> {
    return this.prisma.adminAccount.findMany({
      where: { status: 'ACTIVE' },
      select: ADMIN_SELECT,
      orderBy: { createdAt: 'asc' },
    });
  }

  /** D-10 app check: an ordinary User row for this UID forbids admin authority. */
  async hasOrdinaryUser(firebaseUid: string): Promise<boolean> {
    const row = await this.prisma.user.findUnique({
      where: { firebaseUid },
      select: { id: true },
    });
    return row !== null;
  }

  async createAdminAccount(input: {
    readonly firebaseUid: string;
    readonly email: string | null;
  }): Promise<AdminAccountRecord> {
    return this.prisma.adminAccount.create({
      data: { firebaseUid: input.firebaseUid, email: input.email },
      select: ADMIN_SELECT,
    });
  }

  /** Take the shared admin-mutation advisory lock (first statement in tx). */
  private async acquireAdminMutationLock(tx: Prisma.TransactionClient): Promise<void> {
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(${ADMIN_MUTATION_LOCK_KEY})`;
  }

  /**
   * Bootstrap create + audit in ONE transaction, serialized by the advisory
   * lock (MEDIUM-01): the lock is taken first and the zero-row count is
   * re-read inside it, so two concurrent different-UID requests cannot both
   * observe zero rows — the loser sees the winner's row and returns null
   * (no second row, no second audit event). The LifecycleEvent carries
   * no userId (an admin is not an ordinary User), eventType CAPABILITY_GRANTED
   * with outcome ADMIN_BOOTSTRAP_CREATED and detail = the adminAccount id
   * only — never email or UID. A unique-violation loser aborts its whole
   * transaction, so exactly one audit event survives a concurrent race.
   */
  async createBootstrapAdminWithAudit(input: {
    readonly firebaseUid: string;
    readonly email: string | null;
  }): Promise<AdminAccountRecord | null> {
    return this.prisma.$transaction(async (tx) => {
      await this.acquireAdminMutationLock(tx);
      if ((await tx.adminAccount.count()) > 0) return null;
      // WR-04: recheck the ordinary-user side INSIDE the locked transaction.
      // The service pre-check sits outside the lock, so a concurrent
      // provisioning could create the User row in between and make the
      // admin insert hit the disjointness trigger (unhandled 500). Inside
      // the lock this recheck shrinks the window; the service-level catch
      // (mirroring provisioning) closes the residual race.
      const ordinaryUser = await tx.user.findUnique({
        where: { firebaseUid: input.firebaseUid },
        select: { id: true },
      });
      if (ordinaryUser !== null) return null;
      const created = await tx.adminAccount.create({
        data: { firebaseUid: input.firebaseUid, email: input.email },
        select: ADMIN_SELECT,
      });
      await tx.lifecycleEvent.create({
        data: {
          eventType: 'CAPABILITY_GRANTED',
          outcome: 'ADMIN_BOOTSTRAP_CREATED',
          detail: created.id,
        },
      });
      return created;
    });
  }

  /**
   * Disable an admin with the last-admin guard INSIDE one locked
   * transaction (MEDIUM-02): count-check and status write are atomic, so
   * concurrent disables of the last two ACTIVE admins cannot leave zero.
   */
  async disableAdminWithLastAdminGuard(id: string): Promise<GuardedAdminMutationResult> {
    return this.prisma.$transaction(async (tx) => {
      await this.acquireAdminMutationLock(tx);
      const target = await tx.adminAccount.findUnique({ where: { id }, select: ADMIN_SELECT });
      if (target === null) return { kind: 'not_found' } as const;
      if (target.status === 'DISABLED') return { kind: 'ok', record: target } as const;
      if ((await tx.adminAccount.count({ where: { status: 'ACTIVE' } })) <= 1) {
        return { kind: 'last_admin' } as const;
      }
      const updated = await tx.adminAccount.update({
        where: { id },
        data: { status: 'DISABLED' },
        select: ADMIN_SELECT,
      });
      return { kind: 'ok', record: updated } as const;
    });
  }

  /**
   * Remove an admin with the last-admin guard INSIDE one locked
   * transaction (MEDIUM-02), mirroring disableAdminWithLastAdminGuard.
   */
  async removeAdminWithLastAdminGuard(
    id: string,
  ): Promise<{ readonly kind: 'ok' } | { readonly kind: 'last_admin' } | { readonly kind: 'not_found' }> {
    return this.prisma.$transaction(async (tx) => {
      await this.acquireAdminMutationLock(tx);
      const target = await tx.adminAccount.findUnique({
        where: { id },
        select: { status: true },
      });
      if (target === null) return { kind: 'not_found' } as const;
      if (
        target.status === 'ACTIVE' &&
        (await tx.adminAccount.count({ where: { status: 'ACTIVE' } })) <= 1
      ) {
        return { kind: 'last_admin' } as const;
      }
      await tx.adminAccount.delete({ where: { id } });
      return { kind: 'ok' } as const;
    });
  }

  async setAdminStatus(id: string, status: AdminAccountStatus): Promise<AdminAccountRecord> {
    return this.prisma.adminAccount.update({
      where: { id },
      data: { status },
      select: ADMIN_SELECT,
    });
  }

  async deleteAdminAccount(id: string): Promise<void> {
    await this.prisma.adminAccount.delete({ where: { id } });
  }
}
