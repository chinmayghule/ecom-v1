import { Injectable, Optional } from '@nestjs/common';
import { cert, getApps, initializeApp, type App } from 'firebase-admin/app';
import { getAuth, type Auth } from 'firebase-admin/auth';
import { ConfigurationError, validateEnv, type AppConfig } from '../config/env.validation';
import {
  FirebaseAuthInvalidError,
  FirebaseAuthUnavailableError,
  type FirebaseTokenVerifier,
  type FirebaseUserRecord,
  type VerifiedFirebaseIdentity,
} from './auth.types';

/**
 * Error mapping (RESEARCH Pitfall 5 — locked table):
 *  - auth/id-token-expired | invalid-id-token | id-token-revoked |
 *    user-disabled | user-not-found | argument-error  -> Invalid (401 class)
 *  - network/internal/quota codes -> Unavailable (503 class) ONLY when the
 *    check was required (checkRevoked requested, or a getUser existence
 *    check); on ordinary verifyIdToken paths they map to Invalid.
 * Raw provider messages never leave this adapter; only the stable code class
 * is carried on the typed errors.
 */
const INVALID_CODES: ReadonlySet<string> = new Set([
  'auth/id-token-expired',
  'auth/invalid-id-token',
  'auth/id-token-revoked',
  'auth/user-disabled',
  'auth/user-not-found',
  'auth/argument-error',
  'auth/invalid-argument',
]);

const UNAVAILABLE_CODES: ReadonlySet<string> = new Set([
  'auth/internal-error',
  'auth/network-request-failed',
  'auth/quota-exceeded',
  'auth/unavailable',
  'auth/too-many-requests',
]);

function providerCode(error: unknown): string | undefined {
  if (error !== null && typeof error === 'object') {
    const code = (error as { code?: unknown }).code;
    if (typeof code === 'string' && code.length > 0) return code;
  }
  return undefined;
}

function mapError(error: unknown, checkRequired: boolean): FirebaseAuthInvalidError | FirebaseAuthUnavailableError {
  const code = providerCode(error);
  if (code !== undefined && INVALID_CODES.has(code)) {
    return new FirebaseAuthInvalidError(code);
  }
  if (code !== undefined && UNAVAILABLE_CODES.has(code) && checkRequired) {
    return new FirebaseAuthUnavailableError(code);
  }
  // Unknown failures fail closed as Invalid on ordinary paths; raw provider
  // messages are never surfaced (T-1.2-03).
  return new FirebaseAuthInvalidError(code);
}

let cachedAuth: Auth | undefined;

/**
 * Admin SDK adapter behind FIREBASE_TOKEN_VERIFIER.
 *
 * The Firebase app is a lazy module singleton guarded by getApps() so many
 * Nest module instances (tests) never double-initialize. Emulator mode uses
 * initializeApp({ projectId }) with no credential when
 * FIREBASE_AUTH_EMULATOR_HOST is set; production mode uses
 * cert(JSON.parse(FIREBASE_SERVICE_ACCOUNT_JSON)).
 */
@Injectable()
export class FirebaseTokenVerifierService implements FirebaseTokenVerifier {
  private readonly config: AppConfig;

  constructor(@Optional() config?: AppConfig) {
    this.config = config ?? validateEnv();
  }

  private auth(): Auth {
    const existing = getApps();
    if (existing.length > 0) {
      // IN-07: the first app initialized wins process-wide, so refuse to
      // silently reuse an app bound to a different project than this
      // service's config (credential-mode mismatches surface the same way
      // via the project check in the common single-project deployment).
      const app = existing[0]!;
      if (app.options.projectId !== this.config.firebaseProjectId) {
        throw new ConfigurationError(['FIREBASE_PROJECT_ID']);
      }
      cachedAuth ??= getAuth(app);
      return cachedAuth;
    }
    let app: App;
    if (this.config.firebaseAuthEmulatorHost !== undefined) {
      app = initializeApp({ projectId: this.config.firebaseProjectId });
    } else if (this.config.firebaseServiceAccountJson !== undefined) {
      const serviceAccount = JSON.parse(this.config.firebaseServiceAccountJson) as Record<
        string,
        unknown
      >;
      app = initializeApp({
        credential: cert(serviceAccount),
        projectId: this.config.firebaseProjectId,
      });
    } else {
      // IN-07: no credential-less revival — an injected AppConfig without
      // emulator host or service account fails closed here too (the
      // validateEnv() constructor path already rejects it at startup).
      throw new ConfigurationError(['FIREBASE_SERVICE_ACCOUNT_JSON']);
    }
    cachedAuth = getAuth(app);
    return cachedAuth;
  }

  async verifyIdToken(
    token: string,
    opts?: { readonly checkRevoked?: boolean },
  ): Promise<VerifiedFirebaseIdentity> {
    if (typeof token !== 'string' || token.trim().length === 0) {
      throw new FirebaseAuthInvalidError('auth/argument-error');
    }
    const checkRevoked = opts?.checkRevoked === true;
    try {
      const decoded = await this.auth().verifyIdToken(token, checkRevoked);
      const firebaseUid = decoded.uid ?? decoded.sub;
      if (typeof firebaseUid !== 'string' || firebaseUid.length === 0) {
        throw new FirebaseAuthInvalidError('auth/invalid-id-token');
      }
      const email = typeof decoded.email === 'string' ? decoded.email : null;
      return Object.freeze<VerifiedFirebaseIdentity>({
        firebaseUid,
        email,
        emailVerified: decoded.email_verified === true,
      });
    } catch (error) {
      if (
        error instanceof FirebaseAuthInvalidError ||
        error instanceof FirebaseAuthUnavailableError
      ) {
        throw error;
      }
      throw mapError(error, checkRevoked);
    }
  }

  async getUser(uid: string): Promise<FirebaseUserRecord> {
    try {
      const user = await this.auth().getUser(uid);
      return Object.freeze<FirebaseUserRecord>({
        uid: user.uid,
        ...(user.email !== undefined ? { email: user.email } : {}),
        emailVerified: user.emailVerified,
        disabled: user.disabled,
      });
    } catch (error) {
      // Existence checks are required-check surfaces: outage -> Unavailable.
      throw mapError(error, true);
    }
  }

  async deleteUser(uid: string): Promise<void> {
    try {
      await this.auth().deleteUser(uid);
    } catch (error) {
      throw mapError(error, false);
    }
  }

  async revokeRefreshTokens(uid: string): Promise<void> {
    try {
      await this.auth().revokeRefreshTokens(uid);
    } catch (error) {
      throw mapError(error, true);
    }
  }
}
