import {
  ForbiddenException,
  Inject,
  Injectable,
  Optional,
  ServiceUnavailableException,
  UnauthorizedException,
} from '@nestjs/common';
import {
  FirebaseAuthInvalidError,
  FirebaseAuthUnavailableError,
  type FirebaseTokenVerifier,
} from '../common/auth/auth.types';
import { AccountLifecycleRepository } from './account-lifecycle.repository';
import {
  PROVIDER_ACCOUNT_DELETION,
  deletionBackoffMs,
  type AccountDeletionResult,
  type DeleteAccountInput,
  type ProviderAccountDeletion,
} from './account-lifecycle.types';
import { FirebaseAccountDeletionService } from './firebase-account-deletion';

const AUTHENTICATION_FAILED = 'Authentication is required.';
const AUTH_UNAVAILABLE = 'Authentication is temporarily unavailable.';
/** Stable, non-sensitive admin-deletion refusal (HIGH-03): the exception
 * filter renders any ForbiddenException as 403 FORBIDDEN. */
const ADMIN_DELETION_FORBIDDEN =
  'Administrator accounts cannot be deleted through this endpoint.';

/**
 * Local-first account deletion (ADR-004, D-13/D-18), one endpoint for
 * provisioned and orphan identities.
 *
 * Order is locked:
 *  1. Service entry re-verifies the bearer token with checkRevoked and
 *     confirms the Firebase user exists (this service is the named D-18
 *     caller; the global guard does ordinary signature verification only).
 *     Revoked/invalid -> 401, unavailable -> 503 fail-closed. NO transaction
 *     has run yet, so a failed pre-check writes nothing. An AdminAccount
 *     UID is refused there too (403, HIGH-03/D-10) — admins use the
 *     separate Phase 6 flow (D-12), never this endpoint.
 *  2. ONE transaction denies local access (DELETION_PENDING, profile
 *     cleared, pending row) and commits BEFORE any provider call.
 *  3. Exactly one sync provider deleteUser attempt outside the transaction:
 *     success or user-not-found finalizes ANONYMIZED (UID cleared) -> 204;
 *     failure records attempt/error-class/next_attempt_at -> 202. Provider
 *     failure NEVER restores ACTIVE or the profile.
 */
@Injectable()
export class AccountLifecycleService {
  constructor(
    private readonly repository: AccountLifecycleRepository,
    @Optional()
    @Inject(PROVIDER_ACCOUNT_DELETION)
    private readonly deleter?: ProviderAccountDeletion,
  ) {}

  async deleteAccount(
    input: DeleteAccountInput,
    verifier: FirebaseTokenVerifier,
  ): Promise<AccountDeletionResult> {
    let identity;
    try {
      identity = await verifier.verifyIdToken(input.token, { checkRevoked: true });
    } catch (error: unknown) {
      if (error instanceof FirebaseAuthUnavailableError) {
        throw new ServiceUnavailableException(AUTH_UNAVAILABLE);
      }
      throw new UnauthorizedException(AUTHENTICATION_FAILED);
    }
    const firebaseUid = identity.firebaseUid;
    if (firebaseUid.length === 0) {
      throw new UnauthorizedException(AUTHENTICATION_FAILED);
    }

    try {
      await verifier.getUser(firebaseUid);
    } catch (error: unknown) {
      if (error instanceof FirebaseAuthUnavailableError) {
        throw new ServiceUnavailableException(AUTH_UNAVAILABLE);
      }
      if (error instanceof FirebaseAuthInvalidError && error.code === 'auth/user-not-found') {
        // Provider user already gone: the local denial + sync attempt below
        // still run, and the sync attempt's user-not-found finalizes (D-13).
      } else {
        throw new UnauthorizedException(AUTHENTICATION_FAILED);
      }
    }

    // HIGH-03: mirror provisioning's D-10 admin rejection. An administrator
    // must use the separate admin flow (Phase 6, D-12), never this endpoint;
    // without this check the placeholder insert hits the disjointness
    // trigger as an unhandled 500. No transaction/provider call on this path.
    if ((await this.repository.findAdminByFirebaseUid(firebaseUid)) !== undefined) {
      throw new ForbiddenException(ADMIN_DELETION_FORBIDDEN);
    }

    // WR-04: mirror provisioning — a bootstrap creating the AdminAccount
    // between the check above and beginDeletion makes the placeholder
    // insert hit the disjointness trigger (not the P2002 the repository
    // retries). Catch ANY beginDeletion failure, re-read the admin side,
    // and map a hit to the same deliberate 403 instead of a 500.
    let userId: string;
    try {
      ({ userId } = await this.repository.beginDeletion(firebaseUid));
    } catch (error: unknown) {
      if ((await this.repository.findAdminByFirebaseUid(firebaseUid)) !== undefined) {
        throw new ForbiddenException(ADMIN_DELETION_FORBIDDEN);
      }
      throw error;
    }

    const deleter = this.deleter ?? new FirebaseAccountDeletionService(verifier);
    const outcome = await deleter.deleteProviderUser(firebaseUid);
    if (outcome.status === 'FAILED') {
      await this.repository.recordDeletionFailure(
        userId,
        outcome.errorCode ?? 'PROVIDER_DELETE_FAILED',
        new Date(Date.now() + deletionBackoffMs(1)),
      );
      return { code: 'DELETION_PENDING', lifecycleStatus: 'DELETION_PENDING' };
    }

    await this.repository.finalizeDeletion(userId);
    return { code: 'ACCOUNT_ANONYMIZED', lifecycleStatus: 'ANONYMIZED' };
  }
}
