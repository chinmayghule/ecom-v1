import type { StoreLifecycleStatus, UserLifecycleStatus } from '@prisma/client';

export type { StoreLifecycleStatus, UserLifecycleStatus };

/** Stable, non-sensitive codes returned by the deletion endpoint (D-13). */
export type AccountDeletionCode = 'ACCOUNT_ANONYMIZED' | 'DELETION_PENDING';

/** The only data the HTTP boundary may expose about a deletion. Never a UID. */
export interface AccountDeletionResult {
  readonly code: AccountDeletionCode;
  readonly lifecycleStatus: 'ANONYMIZED' | 'DELETION_PENDING';
}

/** Input for the one deletion endpoint: the raw bearer token, re-verified by
 * the lifecycle service with checkRevoked before any transaction (D-18). The
 * target identity is derived only from the verified token — never client input. */
export interface DeleteAccountInput {
  readonly token: string;
}

/** Provider-deletion outcome from the Firebase adapter port. */
export interface ProviderDeletionOutcome {
  readonly status: 'DELETED' | 'USER_NOT_FOUND' | 'FAILED';
  /** Sanitized stable provider error class — never a raw provider message. */
  readonly errorCode: string | null;
}

/**
 * Port consumed by the lifecycle service and the deletion sweep; bound to
 * FirebaseAccountDeletionService (AuthModule) in production. The provider
 * call happens only AFTER the local DELETION_PENDING commit (ADR-004).
 */
export const PROVIDER_ACCOUNT_DELETION = Symbol('ProviderAccountDeletion');
export interface ProviderAccountDeletion {
  deleteProviderUser(firebaseUid: string): Promise<ProviderDeletionOutcome>;
}

/**
 * Deprecated interim token retained ONLY so the Plan 01.2-06-owned
 * phase-01-acceptance suite (which deletes its Clerk-era override when
 * rewritten) keeps compiling during this wave. Removal lands with Plan 06.
 */
export const PROVIDER_REVOCATION = Symbol('ProviderRevocation');

/** Sweep / retry constants (D-05; named per CODING_CONVENTIONS). */
export const DELETION_SWEEP_INTERVAL_MS = 60_000;
export const DELETION_SWEEP_BATCH = 10;
export const DELETION_BACKOFF_BASE_MS = 60_000;
export const DELETION_BACKOFF_MAX_MS = 3_600_000;

/**
 * Capped exponential backoff: min(MAX, BASE * 2^attempts) + up to +25% jitter.
 * `attempts` is the attempt count AFTER the failed attempt being scheduled.
 */
export function deletionBackoffMs(attempts: number, random: () => number = Math.random): number {
  const capped = Math.min(
    DELETION_BACKOFF_MAX_MS,
    DELETION_BACKOFF_BASE_MS * 2 ** Math.max(0, attempts),
  );
  return Math.round(capped + random() * 0.25 * capped);
}
