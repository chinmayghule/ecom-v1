import { afterEach, beforeEach } from 'vitest';

/**
 * Deterministic, non-secret environment defaults for every API suite.
 *
 * Nothing here reads a live database, Firebase credential or demo seed. Original
 * values are captured once and restored between tests so environment state
 * cannot leak across suites or into a shared worker.
 */
const TEST_ENV_DEFAULTS: Readonly<Record<string, string>> = Object.freeze({
  NODE_ENV: 'test',
  TZ: 'UTC',
  // Non-secret placeholders so a Nest app importing PrismaModule can compile in
  // the baseline harness without a live database or real Firebase credentials.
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
  'FIREBASE_SERVICE_ACCOUNT_JSON',
  'BOOTSTRAP_ADMIN_EMAIL',
] as const;

// The emulator host is harness-provided (firebase emulators:exec sets it for
// the firebase-emulator spec): preserve a value present at load time instead
// of clearing it, so that one suite can run against the real emulator. When
// it is absent (every ordinary run) it stays absent.
const ORIGINAL_EMULATOR_HOST = process.env['FIREBASE_AUTH_EMULATOR_HOST'];

beforeEach(() => {
  for (const [key, value] of Object.entries(TEST_ENV_DEFAULTS)) {
    process.env[key] = value;
  }
  for (const key of OPTIONAL_ENV_KEYS_TO_CLEAR) {
    delete process.env[key];
  }
  if (ORIGINAL_EMULATOR_HOST !== undefined) {
    process.env['FIREBASE_AUTH_EMULATOR_HOST'] = ORIGINAL_EMULATOR_HOST;
  } else {
    delete process.env['FIREBASE_AUTH_EMULATOR_HOST'];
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
