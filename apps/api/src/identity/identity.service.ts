import { Injectable, UnauthorizedException } from '@nestjs/common';
import type {
  ApplicationCapability,
  AuthenticatedUser,
  IdentityResolver,
} from '../common/auth/auth.types';
import { IdentityRepository, type LocalUserRecord } from './identity.repository';
import type {
  ResolvedIdentity,
  ResolveVerifiedIdentityInput,
  UserProfile,
} from './identity.types';

/** Fail-closed resolution failure for a non-Firebase (legacy) identity shape. */
const AUTHENTICATION_FAILED = 'Authentication is required.';

const CAPABILITY_ORDER: readonly ApplicationCapability[] = ['CUSTOMER', 'MERCHANT', 'ADMIN'];

function toAuthenticatedUser(record: LocalUserRecord): AuthenticatedUser {
  const capabilities = record.capabilities
    .map((row) => row.capability)
    .sort((a, b) => CAPABILITY_ORDER.indexOf(a) - CAPABILITY_ORDER.indexOf(b));
  return Object.freeze<AuthenticatedUser>({
    id: record.id,
    firebaseUid: record.firebaseUid ?? '',
    lifecycleStatus: record.lifecycleStatus,
    email: record.email,
    displayName: record.displayName,
    capabilities: Object.freeze(capabilities),
  });
}

/**
 * Read-only local resolution for a verified Firebase identity (D-06/D-07).
 *
 * Resolution NEVER creates or refreshes a user row: a verified identity with
 * no local user resolves to `user: null` and the guard answers
 * `403 provisioning_required`. Local users come back as stored (including
 * DELETION_PENDING/ANONYMIZED, which the guard denies 401 before any other
 * branch). The only write path is the explicit provisioning flow (Plan
 * 01.2-03 Task 2); no admin authority is granted or read here.
 */
@Injectable()
export class IdentityService implements IdentityResolver {
  constructor(private readonly repository: IdentityRepository) {}

  async resolveVerifiedIdentity(input: ResolveVerifiedIdentityInput): Promise<ResolvedIdentity> {
    const { identity } = input;
    // Firebase-only (Plan 01.2-03): the legacy Clerk union member is rejected
    // closed rather than normalized; Clerk files are removed by Plan 06.
    if ('clerkUserId' in identity) {
      throw new UnauthorizedException(AUTHENTICATION_FAILED);
    }
    const existing = await this.repository.findByFirebaseUid(identity.firebaseUid);
    if (existing === undefined) {
      return Object.freeze<ResolvedIdentity>({ user: null, created: false });
    }
    return Object.freeze<ResolvedIdentity>({
      user: toAuthenticatedUser(existing),
      created: false,
    });
  }

  /**
   * Thin, server-derived projection for the current-profile endpoint.
   *
   * Copies only the allowed fields; the Firebase UID and all lifecycle/provider
   * internals never leave this boundary.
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
