import {
  CanActivate,
  type ExecutionContext,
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
  type VerifiedClerkIdentity,
  type VerifiedFirebaseIdentity,
} from './auth.types';
import { IS_PUBLIC_KEY } from './is-public.decorator';

interface AuthRequest {
  readonly headers: Readonly<Record<string, unknown>>;
  firebaseIdentity?: VerifiedFirebaseIdentity;
  user?: AuthenticatedUser;
}

const AUTHENTICATION_FAILED = 'Authentication is required.';
const AUTH_UNAVAILABLE = 'Authentication is temporarily unavailable.';
const RESOLUTION_FAILED = 'The request identity could not be resolved.';

/** Accept only an unambiguous single `Authorization: Bearer <token>` header. */
function extractBearerToken(header: unknown): string {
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

/**
 * Interim legacy-fake adaptation: not-yet-rewritten e2e fakes expose the old
 * verify(token) shape. Plan 03 rewrites guard + specs to the Firebase-only
 * path; this fallback exists only so the tree stays green in Plan 02.
 */
type LegacyVerifier = FirebaseTokenVerifier & {
  readonly verify?: (token: string) => Promise<VerifiedClerkIdentity>;
};

async function verifyToken(
  verifier: FirebaseTokenVerifier,
  token: string,
): Promise<VerifiedFirebaseIdentity> {
  if (typeof verifier.verifyIdToken === 'function') {
    return verifier.verifyIdToken(token);
  }
  const legacy = (verifier as LegacyVerifier).verify;
  if (typeof legacy === 'function') {
    const legacyIdentity = await legacy.call(verifier, token);
    return Object.freeze<VerifiedFirebaseIdentity>({
      firebaseUid: legacyIdentity.clerkUserId,
      email: legacyIdentity.email,
      emailVerified: legacyIdentity.emailVerified,
    });
  }
  throw new FirebaseAuthInvalidError('auth/argument-error');
}

/**
 * Global, deny-by-default authentication guard (Firebase).
 *
 * Verifies the bearer token through FIREBASE_TOKEN_VERIFIER, always attaches
 * request.firebaseIdentity, and attaches request.user only when the interim
 * resolver returns a live local user. DELETION_PENDING / ANONYMIZED local
 * users are denied (401). Full 401/403-code provisioning semantics are locked
 * in Plan 03; this guard keeps Plan 02 compile-green interim behaviour.
 */
@Injectable()
export class FirebaseAuthGuard implements CanActivate {
  constructor(
    private readonly reflector: Reflector,
    @Inject(FIREBASE_TOKEN_VERIFIER) private readonly verifier: FirebaseTokenVerifier,
    @Inject(IDENTITY_RESOLVER) private readonly resolver: IdentityResolver,
  ) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const isPublic = this.reflector.getAllAndOverride<boolean>(IS_PUBLIC_KEY, [
      context.getHandler(),
      context.getClass(),
    ]);
    if (isPublic === true) return true;

    const request = context.switchToHttp().getRequest<AuthRequest>();
    const token = extractBearerToken(request.headers['authorization']);

    let identity: VerifiedFirebaseIdentity;
    try {
      identity = await verifyToken(this.verifier, token);
    } catch (error) {
      if (error instanceof FirebaseAuthUnavailableError) {
        throw new ServiceUnavailableException(AUTH_UNAVAILABLE);
      }
      // Invalid (401 class) and any legacy verifier 401/403 propagate closed.
      if (error instanceof FirebaseAuthInvalidError) {
        throw new UnauthorizedException(AUTHENTICATION_FAILED);
      }
      throw error;
    }
    request.firebaseIdentity = identity;

    let user: AuthenticatedUser;
    try {
      user = (await this.resolver.resolveVerifiedIdentity({ identity })).user;
    } catch {
      throw new UnauthorizedException(RESOLUTION_FAILED);
    }
    if (
      user.lifecycleStatus === 'DELETION_PENDING' ||
      user.lifecycleStatus === 'ANONYMIZED'
    ) {
      throw new UnauthorizedException(AUTHENTICATION_FAILED);
    }
    request.user = user;
    return true;
  }
}
