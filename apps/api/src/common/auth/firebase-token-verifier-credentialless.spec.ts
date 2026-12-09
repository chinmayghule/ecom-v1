import { describe, expect, it } from 'vitest';
import { ConfigurationError, validateEnv, type AppConfig } from '../config/env.validation';
import { FirebaseTokenVerifierService } from './firebase-token-verifier';

/**
 * IN-07: an {@link AppConfig} injected directly (bypassing validateEnv)
 * with neither an emulator host nor service-account JSON must fail closed
 * instead of initializing a credential-less Firebase app. This suite runs
 * in its own worker (no prior app initialized), so auth() reaches the
 * credential branch.
 */
const BASE_ENV: NodeJS.ProcessEnv = {
  DATABASE_URL: 'postgresql://runtime@db.internal:5432/runtime_db',
  DIRECT_URL: 'postgresql://migration@db.internal:5432/migration_db',
  FIREBASE_PROJECT_ID: 'demo-ecom-test',
  CORS_ORIGINS: 'http://localhost:3000',
  NODE_ENV: 'test',
  FIREBASE_AUTH_EMULATOR_HOST: '127.0.0.1:9099',
};

describe('FirebaseTokenVerifierService credential-less config (IN-07)', () => {
  it('throws ConfigurationError instead of initializing a credential-less app', () => {
    const valid = validateEnv(BASE_ENV);
    const { firebaseAuthEmulatorHost: _hostOmitted, firebaseServiceAccountJson: _saOmitted, ...rest } =
      valid;
    const credentialLess: AppConfig = { ...rest };
    const service = new FirebaseTokenVerifierService(credentialLess);
    const authOf = (s: FirebaseTokenVerifierService) =>
      (s as unknown as { auth(): unknown }).auth();
    expect(() => authOf(service)).toThrow(ConfigurationError);
    try {
      authOf(service);
    } catch (error) {
      expect((error as ConfigurationError).invalidKeys).toEqual([
        'FIREBASE_SERVICE_ACCOUNT_JSON',
      ]);
      expect((error as Error).message).not.toContain('demo-ecom-test');
    }
  });
});
