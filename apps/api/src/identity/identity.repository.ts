import { createHmac } from 'node:crypto';
import { Injectable } from '@nestjs/common';
import type { ApplicationCapability } from '../common/auth/auth.types';
import { PrismaService } from '../common/database/prisma.service';

/**
 * Keyed permanent tombstone digest (owner resolution 2026-11-17): an HMAC of
 * the Firebase UID with a server-side secret. No raw Firebase UID,
 * email or other PII is ever stored in the tombstone table. Plan 08 writes the
 * same digest in the same transaction as anonymization.
 *
 * TOMBSTONE_SECRET is immutable key material: validateEnv() rejects weak values,
 * but rotating or losing it makes every stored digest stop matching, which
 * would re-open deleted subjects. Rotation requires a key-version migration
 * that re-hashes all existing tombstones (see docs/identity/account-deletion.md).
 */
export function subjectDigestFor(firebaseUid: string, tombstoneSecret: string): string {
  return createHmac('sha256', tombstoneSecret).update(firebaseUid, 'utf8').digest('hex');
}

export interface LocalUserRecord {
  readonly id: string;
  readonly firebaseUid: string | null;
  readonly email: string | null;
  readonly displayName: string | null;
  readonly lifecycleStatus: 'ACTIVE' | 'DELETION_PENDING' | 'ANONYMIZED';
  readonly capabilities: ReadonlyArray<{ readonly capability: ApplicationCapability }>;
}

export interface CreateLocalUserInput {
  readonly firebaseUid: string;
  readonly email: string;
  readonly displayName: string;
}

const USER_SELECT = {
  id: true,
  firebaseUid: true,
  email: true,
  displayName: true,
  lifecycleStatus: true,
  capabilities: { select: { capability: true } },
} as const;

/**
 * Focused data access for local identity. Deliberately not a generic base
 * repository: the unique-subject conflict handling and capability writes are
 * the behaviour that matters here (CODING_CONVENTIONS.md).
 */
@Injectable()
export class IdentityRepository {
  constructor(private readonly prisma: PrismaService) {}

  async isTombstoned(_subjectDigest: string): Promise<boolean> {
    // Interim (Plan 01.2-02): IdentityTombstone model/table dropped in 0002.
    // Pending-deletion denial replaces this check in Plan 05; return false so
    // the not-yet-rewritten lifecycle flow still compiles/runs read-only.
    return false;
  }

  async findByFirebaseUid(firebaseUid: string): Promise<LocalUserRecord | undefined> {
    const row = await this.prisma.user.findUnique({
      where: { firebaseUid },
      select: USER_SELECT,
    });
    return row ?? undefined;
  }

  /** D-10 app check: an admin UID must never provision as an ordinary user. */
  async findAdminByFirebaseUid(firebaseUid: string): Promise<{ readonly id: string } | undefined> {
    const row = await this.prisma.adminAccount.findUnique({
      where: { firebaseUid },
      select: { id: true },
    });
    return row ?? undefined;
  }

  /** D-09: pending-deletion rows are keyed by local user id only. */
  async findPendingDeletionByUserId(
    userId: string,
  ): Promise<{ readonly id: string } | undefined> {
    const row = await this.prisma.pendingDeletion.findUnique({
      where: { userId },
      select: { id: true },
    });
    return row ?? undefined;
  }

  /** Atomic create: the CUSTOMER baseline capability is written with the user. */
  async createUser(input: CreateLocalUserInput): Promise<LocalUserRecord> {
    return this.prisma.user.create({
      data: {
        firebaseUid: input.firebaseUid,
        email: input.email,
        displayName: input.displayName,
        capabilities: {
          create: [{ capability: 'CUSTOMER' as const }],
        },
      },
      include: { capabilities: { select: { capability: true } } },
    });
  }

  async grantCapability(userId: string, capability: ApplicationCapability): Promise<void> {
    await this.prisma.userCapability.upsert({
      where: { userId_capability: { userId, capability } },
      create: { userId, capability },
      update: {},
    });
  }

  async revokeCapability(userId: string, capability: ApplicationCapability): Promise<void> {
    await this.prisma.userCapability.deleteMany({ where: { userId, capability } });
  }
}
