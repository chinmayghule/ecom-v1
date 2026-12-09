import { Injectable, UnauthorizedException, Optional } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import {
  type ApplicationCapability,
  type AuthenticatedUser,
  type IdentityResolver,
} from '../common/auth/auth.types';
import { validateEnv } from '../common/config/env.validation';
import { isAdminOnFirstCreate } from './admin-bootstrap.policy';
import { IdentityRepository, subjectDigestFor, type LocalUserRecord } from './identity.repository';
import type {
  ResolvedIdentity,
  ResolveVerifiedIdentityInput,
  UserProfile,
} from './identity.types';

/** Interim config slice (Plan 01.2-02): Plan 03/05 remove adminEmails/tombstoneSecret. */
export interface IdentityConfig {
  readonly adminEmails?: readonly string[];
  readonly tombstoneSecret?: string;
  readonly bootstrapAdminEmail?: string;
}

function derivedDisplayName(email: string | null, uid: string): string {
  const local = email?.split('@')[0]?.trim();
  return local !== undefined && local.length > 0 ? local : uid;
}

const AUTHENTICATION_FAILED = 'Authentication is required.';

const CAPABILITY_ORDER: readonly ApplicationCapability[] = ['CUSTOMER', 'MERCHANT', 'ADMIN'];

function isUniqueViolation(error: unknown): boolean {
  return error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002';
}

function toAuthenticatedUser(record: LocalUserRecord): AuthenticatedUser {
  const capabilities = record.capabilities
    .map((row) => row.capability)
    .sort((a, b) => CAPABILITY_ORDER.indexOf(a) - CAPABILITY_ORDER.indexOf(b));
  return Object.freeze<AuthenticatedUser>({
    id: record.id,
    firebaseUid: record.firebaseUid ?? '',
    clerkUserId: record.firebaseUid ?? '',
    lifecycleStatus: record.lifecycleStatus,
    email: record.email,
    displayName: record.displayName,
    capabilities: Object.freeze(capabilities),
  });
}

/**
 * Resolves a verified Clerk identity into exactly one local application user.
 *
 * First create is conflict-safe through the unique Clerk-subject constraint:
 * concurrent requests that lose the insert race fall back to a read of the
 * winner. Admin is granted only in the create branch from the verified-email
 * allowlist; later requests refresh only the local profile copies.
 */
@Injectable()
export class IdentityService implements IdentityResolver {
  private readonly adminEmails: readonly string[];
  private readonly tombstoneSecret: string;

  constructor(
    private readonly repository: IdentityRepository,
    @Optional() config?: IdentityConfig,
  ) {
    if (config !== undefined) {
      this.adminEmails = config.adminEmails ?? [];
      this.tombstoneSecret = config.tombstoneSecret ?? 'interim-unused-secret-plan02';
    } else {
      const resolved = validateEnv();
      this.adminEmails =
        resolved.bootstrapAdminEmail !== undefined ? [resolved.bootstrapAdminEmail] : [];
      this.tombstoneSecret = 'interim-unused-secret-plan02';
    }
  }

  async resolveVerifiedIdentity(input: ResolveVerifiedIdentityInput): Promise<ResolvedIdentity> {
    const { identity } = input;
    // Interim normalization (Plan 01.2-02; Plan 03 makes this Firebase-only
    // and read-only): legacy Clerk identities carry displayName, Firebase
    // identities do not (displayName is app-collected at provisioning).
    const isLegacy = 'clerkUserId' in identity;
    const uid = isLegacy ? identity.clerkUserId : identity.firebaseUid;
    const email = identity.email;
    const emailVerified = identity.emailVerified;
    const legacyDisplayName = isLegacy ? identity.displayName : undefined;

    // Interim: tombstone table dropped in 0002; isTombstoned is a stub until
    // Plan 05's pending-deletion denial replaces this check.
    const digest = subjectDigestFor(uid, this.tombstoneSecret);
    if (await this.repository.isTombstoned(digest)) {
      throw new UnauthorizedException(AUTHENTICATION_FAILED);
    }

    const existing = await this.repository.findByFirebaseUid(uid);
    if (existing !== undefined) {
      if (
        existing.lifecycleStatus === 'ANONYMIZED' ||
        existing.lifecycleStatus === 'DELETION_PENDING'
      ) {
        throw new UnauthorizedException(AUTHENTICATION_FAILED);
      }
      const refreshEmail = email ?? existing.email ?? '';
      const refreshName =
        legacyDisplayName ?? existing.displayName ?? derivedDisplayName(email, uid);
      await this.repository.refreshProfile(existing.id, refreshEmail, refreshName);
      const refreshed = await this.repository.findByFirebaseUid(uid);
      if (
        refreshed === undefined ||
        refreshed.lifecycleStatus === 'ANONYMIZED' ||
        refreshed.lifecycleStatus === 'DELETION_PENDING'
      ) {
        throw new UnauthorizedException(AUTHENTICATION_FAILED);
      }
      return { user: toAuthenticatedUser(refreshed), created: false };
    }

    const grantAdmin = isAdminOnFirstCreate(email ?? '', emailVerified, this.adminEmails);

    let created: LocalUserRecord;
    try {
      created = await this.repository.createUser({
        firebaseUid: uid,
        email: email ?? '',
        displayName: legacyDisplayName ?? derivedDisplayName(email, uid),
        grantAdmin,
      });
    } catch (error: unknown) {
      if (!isUniqueViolation(error)) throw error;
      const raced = await this.repository.findByFirebaseUid(uid);
      if (
        raced === undefined ||
        raced.lifecycleStatus === 'ANONYMIZED' ||
        raced.lifecycleStatus === 'DELETION_PENDING'
      ) {
        throw new UnauthorizedException(AUTHENTICATION_FAILED);
      }
      return { user: toAuthenticatedUser(raced), created: false };
    }
    return { user: toAuthenticatedUser(created), created: true };
  }

  /**
   * Thin, server-derived projection for the current-profile endpoint.
   *
   * Copies only the allowed fields; the Clerk subject and all lifecycle,
   * tombstone and provider internals never leave this boundary.
   */
  currentProfile(user: AuthenticatedUser): UserProfile {
    return Object.freeze<UserProfile>({
      id: user.id,
      email: user.email,
      displayName: user.displayName,
      capabilities: Object.freeze([...user.capabilities]),
    });
  }

  /** Explicit local admin/capability operations for later administrative use. */
  async grantCapability(userId: string, capability: ApplicationCapability): Promise<void> {
    await this.repository.grantCapability(userId, capability);
  }

  async revokeCapability(userId: string, capability: ApplicationCapability): Promise<void> {
    await this.repository.revokeCapability(userId, capability);
  }
}
