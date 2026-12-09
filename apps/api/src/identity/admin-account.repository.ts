import { Injectable } from '@nestjs/common';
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

  /**
   * Bootstrap create + audit in ONE transaction. The LifecycleEvent carries
   * no userId (an admin is not an ordinary User), eventType CAPABILITY_GRANTED
   * with outcome ADMIN_BOOTSTRAP_CREATED and detail = the adminAccount id
   * only — never email or UID. A unique-violation loser aborts its whole
   * transaction, so exactly one audit event survives a concurrent race.
   */
  async createBootstrapAdminWithAudit(input: {
    readonly firebaseUid: string;
    readonly email: string | null;
  }): Promise<AdminAccountRecord> {
    return this.prisma.$transaction(async (tx) => {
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
