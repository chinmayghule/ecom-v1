/**
 * Contracts shared by the Clerk auth boundary and the local identity module.
 *
 * Clerk is the credential/session authority; every application capability and
 * authorization decision comes from local database state, never from Clerk
 * metadata or client input.
 */

export type ApplicationCapability = 'CUSTOMER' | 'MERCHANT' | 'ADMIN';

/** Verified Firebase identity claims (RESEARCH Patterns 1/2). */
export interface VerifiedFirebaseIdentity {
  readonly firebaseUid: string;
  readonly email: string | null;
  readonly emailVerified: boolean;
}

/** Minimal Firebase user record returned by the verifier seam's getUser. */
export interface FirebaseUserRecord {
  readonly uid: string;
  readonly email?: string;
  readonly emailVerified: boolean;
  readonly disabled: boolean;
}

/**
 * Firebase verifier seam (D-14). `generateSignInWithEmailLink` is deliberately
 * NOT in this seam — email-link generation is deferred to Phase 5/6 with the
 * emulator ActionCodeSettings note (handleCodeInApp unsupported in emulator).
 */
export interface FirebaseTokenVerifier {
  verifyIdToken(
    token: string,
    opts?: { readonly checkRevoked?: boolean },
  ): Promise<VerifiedFirebaseIdentity>;
  getUser(uid: string): Promise<FirebaseUserRecord>;
  deleteUser(uid: string): Promise<void>;
  revokeRefreshTokens(uid: string): Promise<void>;
}

/** Runtime injection token for the Firebase verifier interface. */
export const FIREBASE_TOKEN_VERIFIER = Symbol('FirebaseTokenVerifier');

/**
 * Invalid/expired/revoked/disabled token (401 class). Carries only the stable
 * provider code class (e.g. auth/user-not-found) — never a raw provider
 * message — so callers can distinguish user-not-found success in deletion.
 */
export class FirebaseAuthInvalidError extends Error {
  constructor(readonly code?: string) {
    super('Authentication is required.');
    this.name = 'FirebaseAuthInvalidError';
  }
}

/**
 * Provider check unavailable on a surface that requires it (503 class, D-18).
 * Raw provider messages never propagate beyond this class.
 */
export class FirebaseAuthUnavailableError extends Error {
  constructor(readonly code?: string) {
    super('Authentication is temporarily unavailable.');
    this.name = 'FirebaseAuthUnavailableError';
  }
}

/** The small set of typed claims required from a verified Clerk session. */
export interface VerifiedClerkIdentity {
  readonly clerkUserId: string;
  readonly email: string;
  readonly displayName: string;
  readonly emailVerified: boolean;
}

/**
 * The local profile copy is nullable for exactly one reason: account deletion
 * anonymizes personal fields (email/display name are cleared to NULL) while the
 * stable local user ID and capability rows survive. A live, non-anonymized
 * account always has both values populated; `null` therefore means
 * "anonymized", never "not yet loaded" or "unknown".
 */
export interface AuthenticatedUser {
  readonly id: string;
  readonly firebaseUid: string;
  /** Deprecated interim alias (same value) until Plans 03/05/06 remove Clerk runtime files. */
  readonly clerkUserId?: string;
  readonly lifecycleStatus?: string;
  readonly email: string | null;
  readonly displayName: string | null;
  readonly capabilities: readonly ApplicationCapability[];
}

export interface ClerkTokenVerifier {
  verify(token: string): Promise<VerifiedClerkIdentity>;
}

/**
 * Deprecated interim alias for FIREBASE_TOKEN_VERIFIER (same symbol) so the
 * not-yet-rewritten Clerk-era specs/providers keep compiling until Plans
 * 03/05/06 remove them. New code must use FIREBASE_TOKEN_VERIFIER.
 */
export const CLERK_TOKEN_VERIFIER = FIREBASE_TOKEN_VERIFIER;

/** Runtime injection token for the cross-module identity resolver contract. */
export const IDENTITY_RESOLVER = Symbol('IdentityResolver');

export interface IdentityResolutionResult {
  /** Null = verified-but-unprovisioned (read-only resolution, D-06). */
  readonly user: AuthenticatedUser | null;
  readonly created: boolean;
}

/** Cross-module contract consumed by the global guard (see CODING_CONVENTIONS). */
export interface IdentityResolver {
  resolveVerifiedIdentity(input: {
    readonly identity: VerifiedFirebaseIdentity | VerifiedClerkIdentity;
  }): Promise<IdentityResolutionResult>;
}

/** Parse the comma-separated authorized web origins into an explicit allowlist. */
export function parseWebOrigins(value: string): readonly string[] {
  return Object.freeze(
    value
      .split(',')
      .map((origin) => origin.trim())
      .filter((origin) => origin.length > 0),
  );
}

/**
 * True only for a normalized http(s) origin (scheme + host + optional port),
 * with no path, query, fragment, credentials or trailing slash. Used to reject
 * malformed authorized-parties entries rather than silently dropping them,
 * which would weaken the Clerk `azp` check (CR-01).
 */
export function isValidWebOrigin(value: string): boolean {
  try {
    const url = new URL(value);
    return (
      (url.protocol === 'http:' || url.protocol === 'https:') &&
      url.hostname.length > 0 &&
      url.username === '' &&
      url.password === '' &&
      url.pathname === '/' &&
      url.search === '' &&
      url.hash === '' &&
      url.origin === value
    );
  } catch {
    return false;
  }
}
