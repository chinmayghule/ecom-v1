import {
  BadRequestException,
  ForbiddenException,
  Injectable,
  ServiceUnavailableException,
  UnauthorizedException,
} from '@nestjs/common';
import { Prisma } from '@prisma/client';
import {
  FirebaseAuthInvalidError,
  FirebaseAuthUnavailableError,
  type ApplicationCapability,
  type AuthenticatedUser,
  type FirebaseTokenVerifier,
  type IdentityResolver,
} from '../common/auth/auth.types';
import { DISPLAY_NAME_MAX_LENGTH } from './dto/provision.dto';
import { IdentityRepository, type LocalUserRecord } from './identity.repository';
import type {
  ResolvedIdentity,
  ResolveVerifiedIdentityInput,
  UserProfile,
} from './identity.types';

/** Fail-closed resolution failure for a non-Firebase (legacy) identity shape. */
const AUTHENTICATION_FAILED = 'Authentication is required.';
const AUTH_UNAVAILABLE = 'Authentication is temporarily unavailable.';
const PROVISIONING_REQUIRED_CODE = 'provisioning_required';
const EMAIL_NOT_VERIFIED_CODE = 'email_not_verified';
const INVALID_DISPLAY_NAME = 'displayName is invalid.';

export interface ProvisionIdentityInput {
  readonly token: string;
  readonly displayName: string;
}

export interface ProvisionResult {
  readonly profile: UserProfile;
  readonly created: boolean;
}

function isUniqueViolation(error: unknown): boolean {
  return error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002';
}

/** IN-04: emails cross the token/provider trust boundary — compare normalized. */
function normalizeEmail(email: string | null | undefined): string | null {
  if (email === null || email === undefined) return null;
  const normalized = email.trim().toLowerCase();
  return normalized.length > 0 ? normalized : null;
}

const CAPABILITY_ORDER: readonly ApplicationCapability[] = ['CUSTOMER', 'MERCHANT'];

function toAuthenticatedUser(record: LocalUserRecord): AuthenticatedUser {
  // Defensive: a legacy ADMIN row (pre-migration-0003 data) must never surface
  // as an ordinary capability even before the enum is recreated (HIGH-02).
  const capabilities = record.capabilities
    .map((row) => row.capability as string)
    .filter(
      (capability): capability is ApplicationCapability =>
        capability === 'CUSTOMER' || capability === 'MERCHANT',
    )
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
   * Explicit, fail-closed provisioning (D-06/D-18) — the ONLY write path that
   * creates a local user. Re-verifies the token with checkRevoked, confirms
   * the Firebase user exists via the seam, requires a verified email, rejects
   * admin UIDs and pending-deletion identities, then race-safely creates on
   * the unique firebase_uid (unique-violation -> re-read -> existing profile).
   */
  async provision(
    input: ProvisionIdentityInput,
    verifier: FirebaseTokenVerifier,
  ): Promise<ProvisionResult> {
    const displayName = input.displayName.trim();
    if (displayName.length === 0 || displayName.length > DISPLAY_NAME_MAX_LENGTH) {
      throw new BadRequestException(INVALID_DISPLAY_NAME);
    }

    let identity;
    try {
      identity = await verifier.verifyIdToken(input.token, { checkRevoked: true });
    } catch (error) {
      if (error instanceof FirebaseAuthUnavailableError) {
        throw new ServiceUnavailableException(AUTH_UNAVAILABLE);
      }
      throw new UnauthorizedException(AUTHENTICATION_FAILED);
    }
    if (
      identity.email === null ||
      identity.email.length === 0 ||
      identity.emailVerified !== true
    ) {
      throw new ForbiddenException(EMAIL_NOT_VERIFIED_CODE);
    }

    let providerUser;
    try {
      providerUser = await verifier.getUser(identity.firebaseUid);
    } catch (error) {
      if (error instanceof FirebaseAuthUnavailableError) {
        throw new ServiceUnavailableException(AUTH_UNAVAILABLE);
      }
      if (error instanceof FirebaseAuthInvalidError) {
        throw new UnauthorizedException(AUTHENTICATION_FAILED);
      }
      throw new UnauthorizedException(AUTHENTICATION_FAILED);
    }
    // IN-04 (LOW-04): cross-check the getUser result at this trust-boundary
    // seam — the provider record must be the token's identity, and a
    // provider email that disagrees with the (verified) token email after
    // normalization is a 401, never silently stored.
    if (providerUser.uid !== identity.firebaseUid) {
      throw new UnauthorizedException(AUTHENTICATION_FAILED);
    }
    if (providerUser.disabled) {
      throw new UnauthorizedException(AUTHENTICATION_FAILED);
    }
    if (providerUser.emailVerified !== true) {
      throw new ForbiddenException(EMAIL_NOT_VERIFIED_CODE);
    }
    const tokenEmail = normalizeEmail(identity.email);
    const providerEmail = normalizeEmail(providerUser.email);
    if (providerEmail !== null && tokenEmail !== null && providerEmail !== tokenEmail) {
      throw new UnauthorizedException(AUTHENTICATION_FAILED);
    }
    const email = providerEmail ?? tokenEmail ?? identity.email;

    if ((await this.repository.findAdminByFirebaseUid(identity.firebaseUid)) !== undefined) {
      throw new ForbiddenException(PROVISIONING_REQUIRED_CODE);
    }

    const existing = await this.repository.findByFirebaseUid(identity.firebaseUid);
    if (existing !== undefined) {
      return Object.freeze<ProvisionResult>({
        profile: await this.existingActiveProfile(existing),
        created: false,
      });
    }

    let createdRecord: LocalUserRecord;
    try {
      createdRecord = await this.repository.createUser({
        firebaseUid: identity.firebaseUid,
        email,
        displayName,
      });
    } catch (error: unknown) {
      if ((await this.repository.findAdminByFirebaseUid(identity.firebaseUid)) !== undefined) {
        throw new ForbiddenException(PROVISIONING_REQUIRED_CODE);
      }
      if (!isUniqueViolation(error)) throw error;
      const raced = await this.repository.findByFirebaseUid(identity.firebaseUid);
      if (raced === undefined) {
        throw new UnauthorizedException(AUTHENTICATION_FAILED);
      }
      return Object.freeze<ProvisionResult>({
        profile: await this.existingActiveProfile(raced),
        created: false,
      });
    }
    return Object.freeze<ProvisionResult>({
      profile: this.currentProfile(toAuthenticatedUser(createdRecord)),
      created: true,
    });
  }

  /** Existing-profile return for repeat provisioning; pending/deletion-marked
   * identities are blocked (401 class), never re-provisioned (D-09). */
  private async existingActiveProfile(record: LocalUserRecord): Promise<UserProfile> {
    if (record.lifecycleStatus !== 'ACTIVE') {
      throw new UnauthorizedException(AUTHENTICATION_FAILED);
    }
    if ((await this.repository.findPendingDeletionByUserId(record.id)) !== undefined) {
      throw new UnauthorizedException(AUTHENTICATION_FAILED);
    }
    return this.currentProfile(toAuthenticatedUser(record));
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

  /**
   * Explicit local capability operations for later administrative use.
   * Ordinary capability granting can NEVER grant ADMIN (AUTH-05/D-11): admin
   * authority is a separate AdminAccount row, never an ordinary capability.
   */
  async grantCapability(userId: string, capability: ApplicationCapability): Promise<void> {
    // Type level excludes 'ADMIN' (ApplicationCapability); this runtime check
    // refuses a cast-through value so no caller can re-open the retired path.
    if ((capability as string) === 'ADMIN') {
      throw new ForbiddenException('ADMIN capability cannot be granted to an ordinary user.');
    }
    await this.repository.grantCapability(userId, capability);
  }

  async revokeCapability(userId: string, capability: ApplicationCapability): Promise<void> {
    await this.repository.revokeCapability(userId, capability);
  }
}
