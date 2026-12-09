import { afterEach, beforeEach } from 'vitest';

/**
 * Deterministic, non-secret environment defaults for every API suite.
 *
 * Nothing here reads a live database, Clerk credential or demo seed. Original
 * values are captured once and restored between tests so environment state
 * cannot leak across suites or into a shared worker.
 */
const TEST_ENV_DEFAULTS: Readonly<Record<string, string>> = Object.freeze({
  NODE_ENV: 'test',
  TZ: 'UTC',
  // Non-secret placeholders so a Nest app importing PrismaModule can compile in
  // the baseline harness without a live database or real Clerk credentials.
  DATABASE_URL: 'postgresql://test@127.0.0.1:5432/ecom_test',
  DIRECT_URL: 'postgresql://test@127.0.0.1:5432/ecom_test',
  FIREBASE_PROJECT_ID: 'demo-ecom-test',
  CORS_ORIGINS: 'http://localhost:3000',
});

const originalEnv: Record<string, string | undefined> = {};

for (const key of Object.keys(TEST_ENV_DEFAULTS)) {
  originalEnv[key] = process.env[key];
}

const OPTIONAL_ENV_KEYS_TO_CLEAR = [
  'FIREBASE_AUTH_EMULATOR_HOST',
  'FIREBASE_SERVICE_ACCOUNT_JSON',
  'BOOTSTRAP_ADMIN_EMAIL',
] as const;

beforeEach(() => {
  for (const [key, value] of Object.entries(TEST_ENV_DEFAULTS)) {
    process.env[key] = value;
  }
  for (const key of OPTIONAL_ENV_KEYS_TO_CLEAR) {
    delete process.env[key];
  }
});

afterEach(() => {
  for (const [key, value] of Object.entries(originalEnv)) {
    if (value === undefined) {
      delete process.env[key];
    } else {
      process.env[key] = value;
    }
  }
});
