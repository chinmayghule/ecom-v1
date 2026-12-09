import type {
  ApplicationCapability,
  AuthenticatedUser,
  VerifiedFirebaseIdentity,
} from '../common/auth/auth.types';

/**
 * Read-only resolution input: the Firebase guard passes the verified
 * Firebase identity; resolution never creates a local user (D-06).
 */
export interface ResolveVerifiedIdentityInput {
  readonly identity: VerifiedFirebaseIdentity;
}

/** Read-only resolution: `user: null` means verified-but-unprovisioned. */
export interface ResolvedIdentity {
  readonly user: AuthenticatedUser | null;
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
