import { describe, expect, it } from 'vitest';
import { ConfigurationError, validateEnv } from './env.validation';

/**
 * Fail-closed startup rules (HIGH-01 regression + MEDIUM-04): normalized
 * NODE_ENV comparison, service-account shape/project check, and the
 * credential-required rule. Error messages name variables only, never values.
 */
const BASE_ENV: NodeJS.ProcessEnv = {
  DATABASE_URL: 'postgresql://runtime@db.internal:5432/runtime_db',
  DIRECT_URL: 'postgresql://migration@db.internal:5432/migration_db',
  FIREBASE_PROJECT_ID: 'demo-ecom-test',
  CORS_ORIGINS: 'http://localhost:3000',
};

const EMULATOR_HOST = '127.0.0.1:9099';
const PRIVATE_KEY_SENTINEL = 'sentinel-private-key-value';
const CLIENT_EMAIL_SENTINEL = 'sentinel-client@example.test';
const MISMATCHED_PROJECT_SENTINEL = 'sentinel-other-project';

function serviceAccountJson(
  overrides: Record<string, unknown> = {},
): string {
  return JSON.stringify({
    private_key: PRIVATE_KEY_SENTINEL,
    client_email: CLIENT_EMAIL_SENTINEL,
    project_id: 'demo-ecom-test',
    ...overrides,
  });
}

function expectConfigurationError(env: NodeJS.ProcessEnv): ConfigurationError {
  try {
    validateEnv(env);
  } catch (error) {
    expect(error).toBeInstanceOf(ConfigurationError);
    return error as ConfigurationError;
  }
  throw new Error('expected validateEnv to throw ConfigurationError');
}

describe('validateEnv emulator/NODE_ENV rules', () => {
  it('rejects the emulator host in production', () => {
    const error = expectConfigurationError({
      ...BASE_ENV,
      NODE_ENV: 'production',
      FIREBASE_AUTH_EMULATOR_HOST: EMULATOR_HOST,
    });
    expect(error.invalidKeys).toEqual(['FIREBASE_AUTH_EMULATOR_HOST']);
  });

  it('rejects whitespace/case NODE_ENV bypass variants with the emulator host', () => {
    for (const nodeEnv of [' production ', 'Production', 'PRODUCTION']) {
      const error = expectConfigurationError({
        ...BASE_ENV,
        NODE_ENV: nodeEnv,
        FIREBASE_AUTH_EMULATOR_HOST: EMULATOR_HOST,
      });
      expect(error.invalidKeys).toEqual(['FIREBASE_AUTH_EMULATOR_HOST']);
    }
  });

  it('rejects unset/typo/other NODE_ENV labels with the emulator host (WR-01 allowlist)', () => {
    for (const nodeEnv of [undefined, '', 'prod', 'staging', 'dev', ' Production ']) {
      const env: NodeJS.ProcessEnv = {
        ...BASE_ENV,
        FIREBASE_AUTH_EMULATOR_HOST: EMULATOR_HOST,
      };
      if (nodeEnv !== undefined) env['NODE_ENV'] = nodeEnv;
      const error = expectConfigurationError(env);
      expect(error.invalidKeys).toEqual(['FIREBASE_AUTH_EMULATOR_HOST']);
    }
  });

  it('accepts the emulator host in development and test', () => {
    for (const nodeEnv of ['development', 'test']) {
      const config = validateEnv({
        ...BASE_ENV,
        NODE_ENV: nodeEnv,
        FIREBASE_AUTH_EMULATOR_HOST: EMULATOR_HOST,
      });
      expect(config.firebaseAuthEmulatorHost).toBe(EMULATOR_HOST);
    }
  });
});

describe('validateEnv credential rules', () => {
  it('rejects startup with neither emulator host nor service-account JSON', () => {
    const error = expectConfigurationError({ ...BASE_ENV, NODE_ENV: 'production' });
    expect(error.invalidKeys).toEqual(['FIREBASE_SERVICE_ACCOUNT_JSON']);
  });

  it('rejects a service-account object missing private_key', () => {
    const error = expectConfigurationError({
      ...BASE_ENV,
      NODE_ENV: 'production',
      FIREBASE_SERVICE_ACCOUNT_JSON: JSON.stringify({
        client_email: CLIENT_EMAIL_SENTINEL,
        project_id: 'demo-ecom-test',
      }),
    });
    expect(error.invalidKeys).toEqual(['FIREBASE_SERVICE_ACCOUNT_JSON']);
    expect(error.message).not.toContain(CLIENT_EMAIL_SENTINEL);
  });

  it('rejects a service-account object missing client_email', () => {
    const error = expectConfigurationError({
      ...BASE_ENV,
      NODE_ENV: 'production',
      FIREBASE_SERVICE_ACCOUNT_JSON: JSON.stringify({
        private_key: PRIVATE_KEY_SENTINEL,
        project_id: 'demo-ecom-test',
      }),
    });
    expect(error.invalidKeys).toEqual(['FIREBASE_SERVICE_ACCOUNT_JSON']);
    expect(error.message).not.toContain(PRIVATE_KEY_SENTINEL);
  });

  it('rejects a service-account whose project_id does not match FIREBASE_PROJECT_ID', () => {
    const error = expectConfigurationError({
      ...BASE_ENV,
      NODE_ENV: 'production',
      FIREBASE_SERVICE_ACCOUNT_JSON: serviceAccountJson({
        project_id: MISMATCHED_PROJECT_SENTINEL,
      }),
    });
    expect(error.invalidKeys).toEqual(['FIREBASE_SERVICE_ACCOUNT_JSON']);
    expect(error.message).not.toContain(MISMATCHED_PROJECT_SENTINEL);
    expect(error.message).not.toContain(PRIVATE_KEY_SENTINEL);
  });

  it('rejects malformed service-account JSON without echoing the value', () => {
    const error = expectConfigurationError({
      ...BASE_ENV,
      NODE_ENV: 'production',
      FIREBASE_SERVICE_ACCOUNT_JSON: `not-json-${PRIVATE_KEY_SENTINEL}`,
    });
    expect(error.invalidKeys).toEqual(['FIREBASE_SERVICE_ACCOUNT_JSON']);
    expect(error.message).not.toContain(PRIVATE_KEY_SENTINEL);
  });

  it('accepts a well-shaped service account matching the configured project', () => {
    const config = validateEnv({
      ...BASE_ENV,
      NODE_ENV: 'production',
      FIREBASE_SERVICE_ACCOUNT_JSON: serviceAccountJson(),
    });
    expect(config.firebaseProjectId).toBe('demo-ecom-test');
    expect(config.firebaseAuthEmulatorHost).toBeUndefined();
    expect(config.firebaseServiceAccountJson).toContain(CLIENT_EMAIL_SENTINEL);
  });

  it('never includes supplied values in ConfigurationError messages', () => {
    const error = expectConfigurationError({
      ...BASE_ENV,
      NODE_ENV: 'production',
      FIREBASE_AUTH_EMULATOR_HOST: EMULATOR_HOST,
    });
    expect(error.message).toContain('FIREBASE_AUTH_EMULATOR_HOST');
    expect(error.message).not.toContain(EMULATOR_HOST);
    expect(error.message).not.toContain('demo-ecom-test');
    expect(error.message).not.toContain('db.internal');
  });
});
