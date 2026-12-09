import { Inject, Injectable, Optional, type OnModuleDestroy, type OnModuleInit } from '@nestjs/common';
import { Logger, PinoLogger } from 'nestjs-pino';
import { pinoLoggerOptions } from '../common/logging/pino.config';
import { AccountLifecycleRepository } from './account-lifecycle.repository';
import {
  DELETION_SWEEP_BATCH,
  DELETION_SWEEP_INTERVAL_MS,
  PROVIDER_ACCOUNT_DELETION,
  deletionBackoffMs,
  type ProviderAccountDeletion,
} from './account-lifecycle.types';

export { deletionBackoffMs } from './account-lifecycle.types';

/** Claim lease: a crashed attempt becomes due again when the lease lapses. */
export const DELETION_SWEEP_CLAIM_LEASE_MS = 5 * 60_000;

export interface DeletionSweepConfig {
  readonly intervalMs?: number;
  readonly batchSize?: number;
  readonly runOnBootstrap?: boolean;
  readonly now?: () => Date;
}

/**
 * Durable in-process deletion sweep (D-05, ADR-004): re-drives pending
 * provider deletions across restarts in the single deployable — no separate
 * worker, no dead-letter in 1.2. Rows are the mechanism; the timer is only a
 * wakeup. The handler signature accepts the LOCAL user id only (D-09 payload
 * rule) so it can lift into the ADR-011 Jobs module later unchanged; the
 * sweep joins pending -> user to obtain the firebase_uid at attempt time.
 *
 * Registered in AuthModule (not IdentityModule): the sweep needs the
 * FIREBASE_TOKEN_VERIFIER-backed adapter, and IdentityModule cannot import
 * AuthModule without a cycle (Plan 01.2-04 AdminAuthGuard precedent).
 */
@Injectable()
export class DeletionSweepService implements OnModuleInit, OnModuleDestroy {
  private readonly logger: Logger;
  private readonly intervalMs: number;
  private readonly batchSize: number;
  private readonly runOnBootstrap: boolean;
  private readonly now: () => Date;
  private timer: ReturnType<typeof setInterval> | undefined;
  private running = false;

  constructor(
    private readonly repository: AccountLifecycleRepository,
    @Inject(PROVIDER_ACCOUNT_DELETION) private readonly deleter: ProviderAccountDeletion,
    @Optional() config?: DeletionSweepConfig,
    // IN-06 (LOW-06): the application (nestjs-pino) logger, injected by the
    // global LoggingModule — never a bare @nestjs/common Logger bypassing
    // the redaction/serializer pipeline. @Optional keeps AuthModule-only
    // test modules (no LoggingModule) constructible; the fallback uses the
    // same pino options, and production always takes the injected logger.
    @Optional() logger?: Logger,
  ) {
    if (logger !== undefined) {
      this.logger = logger;
    } else {
      // Unwired fallback (AuthModule-only test modules): same pino options
      // (redaction/serializers) as the application logger.
      this.logger = new Logger(new PinoLogger({ pinoHttp: pinoLoggerOptions }), {});
    }
    this.intervalMs = config?.intervalMs ?? DELETION_SWEEP_INTERVAL_MS;
    this.batchSize = config?.batchSize ?? DELETION_SWEEP_BATCH;
    this.runOnBootstrap = config?.runOnBootstrap ?? true;
    this.now = config?.now ?? ((): Date => new Date());
  }

  onModuleInit(): void {
    if (this.runOnBootstrap) {
      // Crash recovery (ADR-004): drain rows left by a crash between the
      // local commit and the sync attempt. Never throws out of bootstrap.
      void this.runOnce().catch(() => undefined);
    }
    this.timer = setInterval(() => {
      void this.runOnce().catch(() => undefined);
    }, this.intervalMs);
    this.timer.unref?.();
  }

  onModuleDestroy(): void {
    if (this.timer !== undefined) {
      clearInterval(this.timer);
      this.timer = undefined;
    }
  }

  /** One sweep run; single-flight so overlapping ticks never double-drive. */
  async runOnce(): Promise<void> {
    if (this.running) return;
    this.running = true;
    try {
      const claimed = await this.repository.claimDuePendingDeletions(
        this.now(),
        this.batchSize,
        DELETION_SWEEP_CLAIM_LEASE_MS,
      );
      for (const row of claimed) {
        try {
          await this.handlePendingDeletion(row.userId, row.attempts);
        } catch {
          // Per-row isolation: one bad row never blocks the batch, and the
          // claim lease makes it due again on a later run. Log class only.
          this.logger.warn('deletion sweep row failed with an internal error');
        }
      }
    } finally {
      this.running = false;
    }
  }

  /**
   * Provider-deletion handler keyed by LOCAL user id only. Resolves the UID
   * from the user row at attempt time; finalizes on success/user-not-found,
   * otherwise reschedules with capped exponential backoff + jitter.
   */
  async handlePendingDeletion(userId: string, attempts = 0): Promise<void> {
    const firebaseUid = await this.repository.findFirebaseUidByUserId(userId);
    if (firebaseUid === null) {
      // Already anonymized (UID cleared) or unknown user: nothing left at the
      // provider to delete; finalize removes any leftover pending row.
      await this.repository.finalizeDeletion(userId);
      return;
    }
    const outcome = await this.deleter.deleteProviderUser(firebaseUid);
    if (outcome.status === 'FAILED') {
      const nextAttempts = attempts + 1;
      await this.repository.recordDeletionFailure(
        userId,
        outcome.errorCode ?? 'PROVIDER_DELETE_FAILED',
        new Date(this.now().getTime() + deletionBackoffMs(nextAttempts)),
      );
      return;
    }
    await this.repository.finalizeDeletion(userId);
  }
}
