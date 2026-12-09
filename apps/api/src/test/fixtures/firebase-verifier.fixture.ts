import {
  FirebaseAuthInvalidError,
  FirebaseAuthUnavailableError,
  type FirebaseTokenVerifier,
  type FirebaseUserRecord,
  type VerifiedFirebaseIdentity,
} from '../../common/auth/auth.types';

/**
 * Shared fake FIREBASE_TOKEN_VERIFIER for Plans 03-05 (D-14 fast matrix).
 * Token -> identity map plus Invalid/Unavailable failure modes; no network.
 */

export type FakeTokenOutcome =
  | { readonly kind: 'valid'; readonly identity: VerifiedFirebaseIdentity }
  | { readonly kind: 'invalid' }
  | { readonly kind: 'unavailable' }
  /** Ordinary verify passes; a checkRevoked re-verification is unavailable (503). */
  | { readonly kind: 'unavailable-when-checked'; readonly identity: VerifiedFirebaseIdentity }
  /** Ordinary verify passes; a checkRevoked re-verification is revoked (401). */
  | { readonly kind: 'invalid-when-checked'; readonly identity: VerifiedFirebaseIdentity };

export interface FakeFirebaseVerifierOptions {
  readonly tokens: Readonly<Record<string, FakeTokenOutcome>>;
  readonly users?: Readonly<Record<string, FirebaseUserRecord>>;
  readonly deletedUids?: ReadonlySet<string>;
}

export function validIdentity(
  overrides: Partial<VerifiedFirebaseIdentity> = {},
): VerifiedFirebaseIdentity {
  return Object.freeze<VerifiedFirebaseIdentity>({
    firebaseUid: overrides.firebaseUid ?? 'uid-test-1',
    email: overrides.email !== undefined ? overrides.email : 'user@example.test',
    emailVerified: overrides.emailVerified ?? true,
  });
}

export interface FakeVerifyCall {
  readonly token: string;
  readonly checkRevoked: boolean;
}

export function createFakeFirebaseVerifier(
  options: FakeFirebaseVerifierOptions,
): FirebaseTokenVerifier & {
  readonly deletedUids: string[];
  readonly revokedUids: string[];
  readonly verifyCalls: FakeVerifyCall[];
} {
  const deletedUids: string[] = [];
  const revokedUids: string[] = [];
  const verifyCalls: FakeVerifyCall[] = [];
  const users = new Map(Object.entries(options.users ?? {}));
  return {
    deletedUids,
    revokedUids,
    verifyCalls,
    async verifyIdToken(
      token: string,
      opts?: { readonly checkRevoked?: boolean },
    ): Promise<VerifiedFirebaseIdentity> {
      const checkRevoked = opts?.checkRevoked === true;
      verifyCalls.push({ token, checkRevoked });
      const outcome = options.tokens[token];
      if (outcome === undefined || outcome.kind === 'invalid') {
        throw new FirebaseAuthInvalidError('auth/invalid-id-token');
      }
      if (outcome.kind === 'unavailable') {
        throw new FirebaseAuthUnavailableError('auth/internal-error');
      }
      if (checkRevoked && outcome.kind === 'unavailable-when-checked') {
        throw new FirebaseAuthUnavailableError('auth/internal-error');
      }
      if (checkRevoked && outcome.kind === 'invalid-when-checked') {
        throw new FirebaseAuthInvalidError('auth/id-token-revoked');
      }
      return outcome.identity;
    },
    async getUser(uid: string): Promise<FirebaseUserRecord> {
      const user = users.get(uid);
      if (user === undefined) {
        throw new FirebaseAuthInvalidError('auth/user-not-found');
      }
      return user;
    },
    async deleteUser(uid: string): Promise<void> {
      deletedUids.push(uid);
      if (!users.has(uid)) {
        throw new FirebaseAuthInvalidError('auth/user-not-found');
      }
      users.delete(uid);
    },
    async revokeRefreshTokens(uid: string): Promise<void> {
      revokedUids.push(uid);
    },
  };
}
