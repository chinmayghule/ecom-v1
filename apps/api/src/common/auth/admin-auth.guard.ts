import {
  CanActivate,
  type ExecutionContext,
  ForbiddenException,
  Inject,
  Injectable,
  ServiceUnavailableException,
  UnauthorizedException,
} from '@nestjs/common';
import {
  FIREBASE_TOKEN_VERIFIER,
  FirebaseAuthInvalidError,
  FirebaseAuthUnavailableError,
  type FirebaseTokenVerifier,
  type VerifiedFirebaseIdentity,
} from './auth.types';
import { EMAIL_NOT_VERIFIED_CODE, extractBearerToken } from './firebase-auth.guard';
import { AdminAccountService } from '../../identity/admin-account.service';
import type { AdminAccountRecord } from '../../identity/admin-account.repository';

const AUTHENTICATION_FAILED = 'Authentication is required.';
const AUTH_UNAVAILABLE = 'Authentication is temporarily unavailable.';
const NOT_ADMIN = 'You are not permitted to perform this action.';

/** The separate administrator principal attached as `request.adminAccount`. */
export interface AuthenticatedAdmin {
  readonly id: string;
  readonly firebaseUid: string;
  readonly email: string | null;
  readonly status: AdminAccountRecord['status'];
}

interface AdminAuthRequest {
  readonly headers: Readonly<Record<string, unknown>>;
  firebaseIdentity?: VerifiedFirebaseIdentity;
  adminAccount?: AuthenticatedAdmin;
  // Deliberately NO `user` property: an admin principal never becomes an
  // ordinary principal (and vice versa) — there is no fallback either way.
}

function toAuthenticatedAdmin(record: AdminAccountRecord): AuthenticatedAdmin {
  return Object.freeze<AuthenticatedAdmin>({
    id: record.id,
    firebaseUid: record.firebaseUid,
    email: record.email,
    status: record.status,
  });
}

/**
 * Administrator guard (AUTH-05, D-12/D-18) — proven by test-fixture routes
 * only in 1.2; NO shipped admin controller uses it yet (Phase 6).
 *
 * Order is fail-closed at every step:
 *  1. `verifyIdToken(token, { checkRevoked: true })` via the seam — invalid
 *     or revoked -> 401, unavailable -> 503 (never allow on an unverified
 *     privileged check, T-1.2-08).
 *  2. Unverified email -> 403 `email_not_verified`.
 *  3. `AdminAccountService.resolveAdminPrincipal` — an existing ACTIVE
 *     AdminAccount row (with the D-10 no-ordinary-User app-check), or the
 *     first-admin bootstrap (zero rows + BOOTSTRAP_ADMIN_EMAIL match).
 *     Custom claims confer nothing; only the local row authorizes.
 *  4. No principal -> 403. On success ONLY `request.adminAccount` is set —
 *     never `request.user`, and CapabilityGuard ADMIN is never consulted as
 *     a fallback (T-1.2-06).
 */
@Injectable()
export class AdminAuthGuard implements CanActivate {
  constructor(
    @Inject(FIREBASE_TOKEN_VERIFIER) private readonly verifier: FirebaseTokenVerifier,
    private readonly adminAccountService: AdminAccountService,
  ) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const request = context.switchToHttp().getRequest<AdminAuthRequest>();
    const token = extractBearerToken(request.headers['authorization']);

    let identity: VerifiedFirebaseIdentity;
    try {
      identity = await this.verifier.verifyIdToken(token, { checkRevoked: true });
    } catch (error) {
      if (error instanceof FirebaseAuthUnavailableError) {
        throw new ServiceUnavailableException(AUTH_UNAVAILABLE);
      }
      if (error instanceof FirebaseAuthInvalidError) {
        throw new UnauthorizedException(AUTHENTICATION_FAILED);
      }
      throw new UnauthorizedException(AUTHENTICATION_FAILED);
    }
    request.firebaseIdentity = identity;

    if (identity.emailVerified !== true) {
      throw new ForbiddenException(EMAIL_NOT_VERIFIED_CODE);
    }

    const principal = await this.adminAccountService.resolveAdminPrincipal(identity);
    if (principal === null) {
      throw new ForbiddenException(NOT_ADMIN);
    }
    request.adminAccount = toAuthenticatedAdmin(principal);
    return true;
  }
}
