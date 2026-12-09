import {
  CanActivate,
  type ExecutionContext,
  ForbiddenException,
  Inject,
  Injectable,
  ServiceUnavailableException,
  UnauthorizedException,
} from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import {
  FIREBASE_TOKEN_VERIFIER,
  FirebaseAuthInvalidError,
  FirebaseAuthUnavailableError,
  IDENTITY_RESOLVER,
  type AuthenticatedUser,
  type FirebaseTokenVerifier,
  type IdentityResolver,
  type VerifiedFirebaseIdentity,
} from './auth.types';
import { ALLOW_UNPROVISIONED_KEY } from './allow-unprovisioned.decorator';
import { IS_PUBLIC_KEY } from './is-public.decorator';

interface AuthRequest {
  readonly headers: Readonly<Record<string, unknown>>;
  firebaseIdentity?: VerifiedFirebaseIdentity;
  /** Internal only: the raw bearer token, re-verified with checkRevoked by
   * privileged handlers (provisioning/deletion, D-18). Never serialized. */
  firebaseToken?: string;
  user?: AuthenticatedUser;
}

const AUTHENTICATION_FAILED = 'Authentication is required.';
const AUTH_UNAVAILABLE = 'Authentication is temporarily unavailable.';
const RESOLUTION_FAILED = 'The request identity could not be resolved.';

/** Stable 403 machine codes (D-07) — the only detail in these error bodies. */
export const PROVISIONING_REQUIRED_CODE = 'provisioning_required';
export const EMAIL_NOT_VERIFIED_CODE = 'email_not_verified';

/** Accept only an unambiguous single `Authorization: Bearer <token>` header. */
export function extractBearerToken(header: unknown): string {
  if (Array.isArray(header) || typeof header !== 'string') {
    throw new UnauthorizedException(AUTHENTICATION_FAILED);
  }
  const match = /^Bearer\s+(\S+)$/i.exec(header.trim());
  const token = match?.[1];
  if (token === undefined) {
    throw new UnauthorizedException(AUTHENTICATION_FAILED);
  }
  return token;
}

function hasPresentUnverifiedEmail(identity: VerifiedFirebaseIdentity): boolean {
  return identity.email !== null && identity.email.length > 0 && identity.emailVerified !== true;
}

/**
 * Global, deny-by-default authentication guard (Firebase), READ-ONLY (D-06).
 *
 * Locked precedence (Plan 01.2-03):
 *  1. invalid/expired/revoked token            -> 401
 *  2. DELETION_PENDING/ANONYMIZED local user   -> 401 (before provisioning)
 *  3. email present and emailVerified!==true  -> 403 email_not_verified
 *  4. no ACTIVE local user (not @AllowUnprovisioned) -> 403 provisioning_required
 *
 * The guard attaches request.firebaseIdentity (and the internal raw token for
 * checkRevoked re-verification) on every authenticated request and attaches
 * request.user only for a live local user. It never creates a user row. An
 * admin UID has no ordinary local user here, so it looks unprovisioned and
 * leaks nothing (Plan 04 owns admin principal resolution).
 */
@Injectable()
export class FirebaseAuthGuard implements CanActivate {
  constructor(
    private readonly reflector: Reflector,
    @Inject(FIREBASE_TOKEN_VERIFIER) private readonly verifier: FirebaseTokenVerifier,
    @Inject(IDENTITY_RESOLVER) private readonly resolver: IdentityResolver,
  ) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const handler = context.getHandler();
    const cls = context.getClass();
    const isPublic = this.reflector.getAllAndOverride<boolean>(IS_PUBLIC_KEY, [handler, cls]);
    if (isPublic === true) return true;
    const allowUnprovisioned =
      this.reflector.getAllAndOverride<boolean>(ALLOW_UNPROVISIONED_KEY, [handler, cls]) === true;

    const request = context.switchToHttp().getRequest<AuthRequest>();
    const token = extractBearerToken(request.headers['authorization']);

    let identity: VerifiedFirebaseIdentity;
    try {
      identity = await this.verifier.verifyIdToken(token);
    } catch (error) {
      if (error instanceof FirebaseAuthUnavailableError) {
        throw new ServiceUnavailableException(AUTH_UNAVAILABLE);
      }
      // Invalid (401 class) and any unexpected verifier failure fail closed.
      if (error instanceof FirebaseAuthInvalidError) {
        throw new UnauthorizedException(AUTHENTICATION_FAILED);
      }
      throw new UnauthorizedException(AUTHENTICATION_FAILED);
    }
    request.firebaseIdentity = identity;
    request.firebaseToken = token;

    let user: AuthenticatedUser | null;
    try {
      user = (await this.resolver.resolveVerifiedIdentity({ identity })).user;
    } catch {
      // IN-05 (LOW-05): a resolver outage (e.g. DB down) is an infrastructure
      // failure, not a bad token — fail closed as 503 so it stays
      // distinguishable from 401. Absent identities do not throw here; they
      // resolve to user:null and take the 403 provisioning_required path.
      throw new ServiceUnavailableException(RESOLUTION_FAILED);
    }

    if (
      user !== null &&
      (user.lifecycleStatus === 'DELETION_PENDING' || user.lifecycleStatus === 'ANONYMIZED')
    ) {
      throw new UnauthorizedException(AUTHENTICATION_FAILED);
    }
    if (hasPresentUnverifiedEmail(identity)) {
      throw new ForbiddenException(EMAIL_NOT_VERIFIED_CODE);
    }
    if (user === null) {
      if (allowUnprovisioned) return true;
      throw new ForbiddenException(PROVISIONING_REQUIRED_CODE);
    }
    request.user = user;
    return true;
  }
}
