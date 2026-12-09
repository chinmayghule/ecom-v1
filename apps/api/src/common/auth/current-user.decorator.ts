import { createParamDecorator, type ExecutionContext, UnauthorizedException } from '@nestjs/common';
import type { AuthenticatedUser, VerifiedFirebaseIdentity } from './auth.types';

interface RequestWithUser {
  readonly user?: AuthenticatedUser;
}

interface RequestWithFirebaseIdentity {
  readonly firebaseIdentity?: VerifiedFirebaseIdentity;
  readonly firebaseToken?: string;
}

/** Verified Firebase identity plus the internal raw token for checkRevoked
 * re-verification on privileged handlers (provisioning/deletion, D-18). */
export interface CurrentFirebaseContext {
  readonly identity: VerifiedFirebaseIdentity;
  readonly token: string;
}

/**
 * The only source of caller identity in a handler: the local user attached by
 * the verified global guard. No user id, email or capability is ever read from
 * body, query, params or client-controlled headers.
 */
export const CurrentUser = createParamDecorator(
  (_data: unknown, ctx: ExecutionContext): AuthenticatedUser => {
    const request = ctx.switchToHttp().getRequest<RequestWithUser>();
    if (request.user === undefined) {
      throw new UnauthorizedException('Authentication is required.');
    }
    return request.user;
  },
);

/**
 * The verified Firebase identity attached by FirebaseAuthGuard, for
 * @AllowUnprovisioned handlers (provisioning, orphan deletion) that must act
 * before a local user exists. Fails closed when the guard did not verify.
 */
export const CurrentFirebaseIdentity = createParamDecorator(
  (_data: unknown, ctx: ExecutionContext): CurrentFirebaseContext => {
    const request = ctx.switchToHttp().getRequest<RequestWithFirebaseIdentity>();
    if (request.firebaseIdentity === undefined || request.firebaseToken === undefined) {
      throw new UnauthorizedException('Authentication is required.');
    }
    return Object.freeze({
      identity: request.firebaseIdentity,
      token: request.firebaseToken,
    });
  },
);
