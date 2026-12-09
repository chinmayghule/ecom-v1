import { plainToInstance } from 'class-transformer';
import { IsNotEmpty, IsOptional, IsString, Matches, validateSync } from 'class-validator';
import { isValidWebOrigin, parseWebOrigins } from '../auth/auth.types';

/**
 * The single typed configuration boundary for the API.
 *
 * Startup fails closed when a required value is absent or malformed. Errors
 * name only the offending environment variable — never its value — so a
 * connection string or secret can never reach a log or an HTTP response
 * (threat T-04-03).
 */

/** Conservative, explicit pool ceiling for the runtime pg adapter (T-04-05). */
export const DATABASE_POOL_MAX = 5;
export const DATABASE_ACQUIRE_TIMEOUT_MS = 5_000;
export const DATABASE_IDLE_TIMEOUT_MS = 10_000;

/**
 * Bare host:port emulator host (no scheme — the Admin SDK requires this form).
 * IN-08: the port group excludes 0 (`[1-9]\d{0,4}`) and validateEnv applies
 * the numeric `<= 65535` bound, so `host:0`/`host:99999` fail at startup
 * instead of obscurely at SDK connection time.
 */
const EMULATOR_HOST_PATTERN = /^[A-Za-z0-9.-]+:([1-9]\d{0,4})$/;
const MAX_EMULATOR_PORT = 65_535;

/** IN-08: PEM-shaped service-account private key (Firebase SA keys). */
const PRIVATE_KEY_PEM_PATTERN = /-----BEGIN PRIVATE KEY-----/;
/** IN-08: plausible client_email shape for a service account. */
const CLIENT_EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

export const REQUIRED_ENV_KEYS = [
  'DATABASE_URL',
  'DIRECT_URL',
  'FIREBASE_PROJECT_ID',
  'CORS_ORIGINS',
] as const;

export const OPTIONAL_ENV_KEYS = [
  'FIREBASE_AUTH_EMULATOR_HOST',
  'FIREBASE_SERVICE_ACCOUNT_JSON',
  'BOOTSTRAP_ADMIN_EMAIL',
  'NODE_ENV',
] as const;

export type RequiredEnvKey = (typeof REQUIRED_ENV_KEYS)[number];
export type OptionalEnvKey = (typeof OPTIONAL_ENV_KEYS)[number];
export type ConfigEnvKey = RequiredEnvKey | OptionalEnvKey;

class RuntimeEnv {
  @IsString()
  @IsNotEmpty()
  @Matches(/^postgres(?:ql)?:\/\//, { message: 'must be a postgres:// or postgresql:// URL' })
  DATABASE_URL!: string;

  @IsString()
  @IsNotEmpty()
  @Matches(/^postgres(?:ql)?:\/\//, { message: 'must be a postgres:// or postgresql:// URL' })
  DIRECT_URL!: string;

  @IsString()
  @IsNotEmpty()
  FIREBASE_PROJECT_ID!: string;

  @IsString()
  @IsNotEmpty()
  CORS_ORIGINS!: string;

  @IsOptional()
  @IsString()
  FIREBASE_AUTH_EMULATOR_HOST?: string;

  @IsOptional()
  @IsString()
  FIREBASE_SERVICE_ACCOUNT_JSON?: string;

  @IsOptional()
  @IsString()
  BOOTSTRAP_ADMIN_EMAIL?: string;

  @IsOptional()
  @IsString()
  NODE_ENV?: string;
}

export interface AppConfig {
  /** Pooled runtime connection — used by PrismaService/pg. */
  readonly databaseUrl: string;
  /** Direct connection — used only by migration CLI commands. */
  readonly directUrl: string;
  readonly firebaseProjectId: string;
  /** Bare host:port of the local Auth emulator; never set in production. */
  readonly firebaseAuthEmulatorHost?: string;
  /** Optional secret-managed service-account JSON (non-emulator runs only). */
  readonly firebaseServiceAccountJson?: string;
  /** First-admin bootstrap seed only (inert once an AdminAccount exists). */
  readonly bootstrapAdminEmail?: string;
  /** Explicit CORS allowlist derived from CORS_ORIGINS. */
  readonly corsOrigins: readonly string[];
  readonly databasePoolMax: number;
  readonly databaseAcquireTimeoutMs: number;
  readonly databaseIdleTimeoutMs: number;
}

/** Error whose message contains only variable names, never values. */
export class ConfigurationError extends Error {
  constructor(readonly invalidKeys: readonly ConfigEnvKey[]) {
    super(
      `Invalid runtime configuration: ${invalidKeys.join(', ')}. ` +
        'Set these environment variables; values are intentionally never logged.',
    );
    this.name = 'ConfigurationError';
  }
}

/**
 * Validate the process environment and return a typed, immutable config.
 * Throws ConfigurationError listing only the names of invalid variables.
 */
export function validateEnv(env: NodeJS.ProcessEnv = process.env): AppConfig {
  const allKeys: readonly string[] = [...REQUIRED_ENV_KEYS, ...OPTIONAL_ENV_KEYS];
  const picked: Record<string, string | undefined> = {};
  for (const key of allKeys) {
    const value = env[key];
    picked[key] = value !== undefined && value.trim().length === 0 ? undefined : value;
  }

  const parsed = plainToInstance(RuntimeEnv, picked);
  const errors = validateSync(parsed, { forbidUnknownValues: false });
  if (errors.length > 0) {
    const invalidKeys = allKeys.filter((key) =>
      errors.some((error) => error.property === key),
    ) as ConfigEnvKey[];
    throw new ConfigurationError(
      invalidKeys.length > 0 ? invalidKeys : [...REQUIRED_ENV_KEYS],
    );
  }

  // CORS allowlist must be non-empty and well-formed; never fall back to a
  // wildcard with credentials.
  const corsOrigins = parseWebOrigins(parsed.CORS_ORIGINS);
  if (corsOrigins.length === 0 || corsOrigins.some((origin) => !isValidWebOrigin(origin))) {
    throw new ConfigurationError(['CORS_ORIGINS']);
  }

  // The Auth emulator accepts unsigned tokens by design (Pitfall 3 /
  // threat T-1.2-02): fail closed by ALLOWLIST (WR-01). Only an explicit
  // normalized `development`/`test` may carry an emulator host; unset,
  // typo (`prod`), or any other label (`staging`, `production`) is rejected.
  const ALLOWED_EMULATOR_NODE_ENVS = new Set(['development', 'test']);
  const normalizedNodeEnv = parsed.NODE_ENV?.trim().toLowerCase();
  const emulatorHost = parsed.FIREBASE_AUTH_EMULATOR_HOST?.trim();
  if (emulatorHost !== undefined) {
    const portMatch = EMULATOR_HOST_PATTERN.exec(emulatorHost);
    if (portMatch === null || Number(portMatch[1]) > MAX_EMULATOR_PORT) {
      throw new ConfigurationError(['FIREBASE_AUTH_EMULATOR_HOST']);
    }
    if (!ALLOWED_EMULATOR_NODE_ENVS.has(normalizedNodeEnv ?? '')) {
      throw new ConfigurationError(['FIREBASE_AUTH_EMULATOR_HOST']);
    }
  }

  // Service-account secret, when supplied, must be a JSON object with the
  // fields the Admin SDK needs, for this project. Its value is never logged
  // or echoed; failures name only the variable.
  const serviceAccountJson = parsed.FIREBASE_SERVICE_ACCOUNT_JSON?.trim();
  if (serviceAccountJson !== undefined) {
    let valid = false;
    try {
      const value: unknown = JSON.parse(serviceAccountJson);
      if (value !== null && typeof value === 'object' && !Array.isArray(value)) {
        const record = value as Record<string, unknown>;
        const nonEmptyString = (field: unknown): field is string =>
          typeof field === 'string' && field.trim().length > 0;
        // IN-08: shape must be plausible enough to fail HERE, at startup,
        // not lazily inside cert(...) on the first authenticated request:
        // PEM-shaped key, email-shaped client_email, typed service account.
        valid =
          nonEmptyString(record['private_key']) &&
          PRIVATE_KEY_PEM_PATTERN.test(record['private_key']) &&
          nonEmptyString(record['client_email']) &&
          CLIENT_EMAIL_PATTERN.test(record['client_email'].trim()) &&
          record['type'] === 'service_account' &&
          nonEmptyString(record['project_id']) &&
          record['project_id'].trim() === parsed.FIREBASE_PROJECT_ID.trim();
      }
    } catch {
      valid = false;
    }
    if (!valid) {
      throw new ConfigurationError(['FIREBASE_SERVICE_ACCOUNT_JSON']);
    }
  }

  // Without an emulator host or credentials the verifier could only
  // initialize credential-less and fail obscurely on privileged calls:
  // fail closed at startup instead (MEDIUM-04c).
  if (emulatorHost === undefined && serviceAccountJson === undefined) {
    throw new ConfigurationError(['FIREBASE_SERVICE_ACCOUNT_JSON']);
  }

  const bootstrapAdminEmail = parsed.BOOTSTRAP_ADMIN_EMAIL?.trim().toLowerCase();

  return Object.freeze<AppConfig>({
    databaseUrl: parsed.DATABASE_URL,
    directUrl: parsed.DIRECT_URL,
    firebaseProjectId: parsed.FIREBASE_PROJECT_ID.trim(),
    ...(emulatorHost !== undefined
      ? { firebaseAuthEmulatorHost: emulatorHost }
      : {}),
    ...(serviceAccountJson !== undefined
      ? { firebaseServiceAccountJson: serviceAccountJson }
      : {}),
    ...(bootstrapAdminEmail !== undefined && bootstrapAdminEmail.length > 0
      ? { bootstrapAdminEmail }
      : {}),
    corsOrigins: Object.freeze([...corsOrigins]),
    databasePoolMax: DATABASE_POOL_MAX,
    databaseAcquireTimeoutMs: DATABASE_ACQUIRE_TIMEOUT_MS,
    databaseIdleTimeoutMs: DATABASE_IDLE_TIMEOUT_MS,
  });
}
