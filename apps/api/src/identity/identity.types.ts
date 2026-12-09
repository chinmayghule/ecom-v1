import type {
  ApplicationCapability,
  AuthenticatedUser,
  VerifiedClerkIdentity,
  VerifiedFirebaseIdentity,
} from '../common/auth/auth.types';

/**
 * Interim union (Plan 01.2-02): the Firebase guard passes
 * VerifiedFirebaseIdentity; not-yet-rewritten Clerk-era specs still pass
 * VerifiedClerkIdentity. Plan 03 collapses this to Firebase only.
 */
export interface ResolveVerifiedIdentityInput {
  readonly identity: VerifiedFirebaseIdentity | VerifiedClerkIdentity;
}

export interface ResolvedIdentity {
  readonly user: AuthenticatedUser;
  readonly created: boolean;
}

/**
 * The minimal projection a signed-in caller may read about themselves.
 *
 * Deliberately excludes the external subject and every lifecycle/provider
 * field. `email`/`displayName` are nullable only for an anonymized account;
 * a live account always carries both values.
 */
export interface UserProfile {
  readonly id: string;
  readonly email: string | null;
  readonly displayName: string | null;
  readonly capabilities: readonly ApplicationCapability[];
}
