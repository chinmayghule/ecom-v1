import { describe, expect, it } from 'vitest';
import { getApps } from 'firebase-admin/app';
import { ConfigurationError, validateEnv } from '../config/env.validation';
import {
  createFakeFirebaseVerifier,
  validIdentity,
} from '../../test/fixtures/firebase-verifier.fixture';
import { FirebaseAuthInvalidError, FirebaseAuthUnavailableError } from './auth.types';
import { FirebaseTokenVerifierService } from './firebase-token-verifier';

const BASE_ENV: NodeJS.ProcessEnv = {
  DATABASE_URL: 'postgresql://runtime@db.internal:5432/runtime_db',
  DIRECT_URL: 'postgresql://migration@db.internal:5432/migration_db',
  FIREBASE_PROJECT_ID: 'demo-ecom-test',
  CORS_ORIGINS: 'http://localhost:3000',
  // Satisfies the fail-closed credential rule (MEDIUM-04c) for the valid-config
  // cases below; production-rejection cases override NODE_ENV. `test` is on
  // the WR-01 emulator allowlist.
  NODE_ENV: 'test',
  FIREBASE_AUTH_EMULATOR_HOST: '127.0.0.1:9099',
};

describe('env.validation Firebase rules', () => {
  it('rejects FIREBASE_AUTH_EMULATOR_HOST when NODE_ENV=production', () => {
    expect(() =>
      validateEnv({
        ...BASE_ENV,
        NODE_ENV: 'production',
        FIREBASE_AUTH_EMULATOR_HOST: '127.0.0.1:9099',
      }),
    ).toThrow(ConfigurationError);
  });

  it('accepts a bare host:port emulator host outside production', () => {
    const config = validateEnv({
      ...BASE_ENV,
      NODE_ENV: 'test',
      FIREBASE_AUTH_EMULATOR_HOST: '127.0.0.1:9099',
    });
    expect(config.firebaseAuthEmulatorHost).toBe('127.0.0.1:9099');
    expect(config.firebaseProjectId).toBe('demo-ecom-test');
    expect(config.corsOrigins).toEqual(['http://localhost:3000']);
  });

  it('rejects a scheme-prefixed emulator host', () => {
    expect(() =>
      validateEnv({ ...BASE_ENV, FIREBASE_AUTH_EMULATOR_HOST: 'http://127.0.0.1:9099' }),
    ).toThrow(ConfigurationError);
  });
});

describe('fake FIREBASE_TOKEN_VERIFIER fixture', () => {
  it('resolves a valid token and maps invalid/unavailable failures', async () => {
    const verifier = createFakeFirebaseVerifier({
      tokens: {
        good: { kind: 'valid', identity: validIdentity() },
        bad: { kind: 'invalid' },
        down: { kind: 'unavailable' },
      },
    });
    await expect(verifier.verifyIdToken('good')).resolves.toMatchObject({
      firebaseUid: 'uid-test-1',
      email: 'user@example.test',
      emailVerified: true,
    });
    await expect(verifier.verifyIdToken('bad')).rejects.toBeInstanceOf(
      FirebaseAuthInvalidError,
    );
    await expect(verifier.verifyIdToken('down')).rejects.toBeInstanceOf(
      FirebaseAuthUnavailableError,
    );
  });
});

describe('FirebaseTokenVerifierService app singleton', () => {
  it('initializes the Admin app once across instances (getApps guard)', () => {
    const config = validateEnv(BASE_ENV);
    const before = getApps().length;
    const first = new FirebaseTokenVerifierService(config);
    const second = new FirebaseTokenVerifierService(config);
    const authOf = (service: FirebaseTokenVerifierService) =>
      (service as unknown as { auth(): unknown }).auth();
    expect(authOf(first)).toBe(authOf(second));
    expect(getApps().length).toBeLessThanOrEqual(before + 1);
  });

  it('IN-07: refuses to reuse an existing app bound to a different project', () => {
    const config = validateEnv(BASE_ENV);
    const mismatched = new FirebaseTokenVerifierService({
      ...config,
      firebaseProjectId: 'another-project',
    });
    const authOf = (service: FirebaseTokenVerifierService) =>
      (service as unknown as { auth(): unknown }).auth();
    expect(() => authOf(mismatched)).toThrow(ConfigurationError);
    try {
      authOf(mismatched);
    } catch (error) {
      expect((error as ConfigurationError).invalidKeys).toEqual(['FIREBASE_PROJECT_ID']);
    }
  });
});
