import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  DELETION_BACKOFF_MAX_MS,
  DELETION_SWEEP_BATCH,
  DELETION_SWEEP_INTERVAL_MS,
  deletionBackoffMs,
  type ProviderAccountDeletion,
} from './account-lifecycle.types';
import { DeletionSweepService } from './deletion-sweep.service';

/**
 * Durable in-process deletion sweep (Plan 01.2-05 Task 2, D-05): fake
 * claimed rows + fake clock, no fixed sleeps. The handler takes the LOCAL
 * user id only; the UID is joined from the user row at attempt time.
 */

const UID = 'uid-must-not-appear-in-pending-rows';
const USER_ID = 'user-local-1';
const LEASE_MS = 5 * 60_000;

interface PendingRow {
  userId: string;
  attempts: number;
  lastErrorCode: string | null;
  nextAttemptAt: Date | null;
  status: 'PENDING' | 'FAILED';
}

class FakePendingRepository {
  readonly rows = new Map<string, PendingRow>();
  readonly uids = new Map<string, string | null>();
  readonly events: Array<Record<string, unknown>> = [];
  claimCalls = 0;

  seed(row: PendingRow, uid: string | null): void {
    this.rows.set(row.userId, { ...row });
    this.uids.set(row.userId, uid);
  }

  async claimDuePendingDeletions(now: Date, batch: number, leaseMs: number) {
    this.claimCalls += 1;
    const claimed: Array<{ userId: string; attempts: number }> = [];
    for (const row of this.rows.values()) {
      if (claimed.length >= batch) break;
      if (row.status !== 'PENDING') continue;
      if (row.nextAttemptAt !== null && row.nextAttemptAt.getTime() > now.getTime()) continue;
      row.nextAttemptAt = new Date(now.getTime() + leaseMs);
      claimed.push({ userId: row.userId, attempts: row.attempts });
    }
    return claimed;
  }

  async findFirebaseUidByUserId(userId: string): Promise<string | null> {
    return this.uids.get(userId) ?? null;
  }

  async finalizeDeletion(userId: string): Promise<void> {
    this.rows.delete(userId);
    this.uids.set(userId, null);
    this.events.push({ userId, outcome: 'ANONYMIZED' });
  }

  async recordDeletionFailure(userId: string, errorCode: string, nextAttemptAt: Date): Promise<void> {
    const row = this.rows.get(userId);
    if (row === undefined) throw new Error('pending row missing');
    row.attempts += 1;
    row.lastErrorCode = errorCode;
    row.nextAttemptAt = nextAttemptAt;
    row.status = 'PENDING';
    this.events.push({ userId, outcome: 'FAILED', detail: errorCode });
  }
}

function deleterStub(status: 'DELETED' | 'USER_NOT_FOUND' | 'FAILED' = 'DELETED') {
  return {
    deleteProviderUser: vi.fn(async () => ({
      status,
      errorCode: status === 'FAILED' ? 'auth/internal-error' : null,
    })),
  } as unknown as ProviderAccountDeletion & {
    deleteProviderUser: ReturnType<typeof vi.fn>;
  };
}

describe('DeletionSweepService — durable provider-deletion retry (D-05)', () => {
  let repo: FakePendingRepository;
  let now: Date;

  beforeEach(() => {
    repo = new FakePendingRepository();
    now = new Date('2026-12-09T00:00:00.000Z');
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  function sweep(deleter = deleterStub(), config: Record<string, unknown> = {}): DeletionSweepService {
    return new DeletionSweepService(repo as never, deleter as never, {
      now: () => now,
      runOnBootstrap: false,
      ...config,
    });
  }

  it('due pending row: joins UID at attempt time, success finalizes ANONYMIZED and removes the row', async () => {
    repo.seed(
      { userId: USER_ID, attempts: 1, lastErrorCode: 'auth/internal-error', nextAttemptAt: new Date(now.getTime() - 1000), status: 'PENDING' },
      UID,
    );
    const deleter = deleterStub('DELETED');

    await sweep(deleter).runOnce();

    expect(deleter.deleteProviderUser).toHaveBeenCalledWith(UID);
    expect(repo.rows.has(USER_ID)).toBe(false);
    expect(repo.events).toContainEqual({ userId: USER_ID, outcome: 'ANONYMIZED' });
  });

  it('user-not-found from the provider also finalizes (success)', async () => {
    repo.seed(
      { userId: USER_ID, attempts: 1, lastErrorCode: null, nextAttemptAt: now, status: 'PENDING' },
      UID,
    );

    await sweep(deleterStub('USER_NOT_FOUND')).runOnce();

    expect(repo.rows.has(USER_ID)).toBe(false);
  });

  it('provider failure: attempts+1 and next_attempt_at advances by capped backoff (never tight-loop)', async () => {
    repo.seed(
      { userId: USER_ID, attempts: 1, lastErrorCode: null, nextAttemptAt: now, status: 'PENDING' },
      UID,
    );

    await sweep(deleterStub('FAILED')).runOnce();

    const row = repo.rows.get(USER_ID)!;
    expect(row.attempts).toBe(2);
    expect(row.lastErrorCode).toBe('auth/internal-error');
    const delay = row.nextAttemptAt!.getTime() - now.getTime();
    // attempts after failure = 2 -> base 60s * 2^2 = 240s, plus <=25% jitter.
    expect(delay).toBeGreaterThanOrEqual(240_000);
    expect(delay).toBeLessThanOrEqual(300_000);
  });

  it('backoff helper is monotonic and capped at DELETION_BACKOFF_MAX_MS', () => {
    const noJitter = (): number => 0;
    expect(deletionBackoffMs(0, noJitter)).toBeLessThan(deletionBackoffMs(1, noJitter));
    expect(deletionBackoffMs(1, noJitter)).toBeLessThan(deletionBackoffMs(2, noJitter));
    expect(deletionBackoffMs(20, noJitter)).toBe(DELETION_BACKOFF_MAX_MS);
    expect(deletionBackoffMs(20, () => 1)).toBeLessThanOrEqual(DELETION_BACKOFF_MAX_MS * 1.25);
  });

  it('crash recovery: a pending row with zero sync attempts drains on the bootstrap run', async () => {
    repo.seed(
      { userId: USER_ID, attempts: 0, lastErrorCode: null, nextAttemptAt: null, status: 'PENDING' },
      UID,
    );
    const service = new DeletionSweepService(repo as never, deleterStub() as never, {
      now: () => now,
      runOnBootstrap: true,
    });

    service.onModuleInit();
    // The bootstrap drain is fire-and-forget; flush microtasks deterministically.
    await vi.waitFor(() => expect(repo.rows.has(USER_ID)).toBe(false));
    service.onModuleDestroy();
  });

  it('interval wiring: setInterval at the named 60s default, unref-ed, cleared on destroy; single-flight', async () => {
    vi.useFakeTimers();
    repo.seed(
      { userId: USER_ID, attempts: 0, lastErrorCode: null, nextAttemptAt: null, status: 'PENDING' },
      UID,
    );
    expect(DELETION_SWEEP_INTERVAL_MS).toBe(60_000);
    expect(DELETION_SWEEP_BATCH).toBe(10);

    const deleter = deleterStub('FAILED');
    const service = new DeletionSweepService(repo as never, deleter as never, {
      now: () => now,
      runOnBootstrap: false,
      intervalMs: 1_000,
    });
    service.onModuleInit();

    // Two overlapping runs claim once (single-flight guard).
    const first = service.runOnce();
    const second = service.runOnce();
    await Promise.all([first, second]);
    expect(repo.claimCalls).toBe(1);

    // After the failed attempt the row is rescheduled far beyond the next tick.
    await vi.advanceTimersByTimeAsync(1_000);
    expect(repo.rows.get(USER_ID)!.attempts).toBe(1);

    service.onModuleDestroy();
    const claimsAfterDestroy = repo.claimCalls;
    await vi.advanceTimersByTimeAsync(5_000);
    expect(repo.claimCalls).toBe(claimsAfterDestroy);
  });

  it('payload hygiene: pending rows and events carry the local user id only — never UID/email', async () => {
    repo.seed(
      { userId: USER_ID, attempts: 1, lastErrorCode: null, nextAttemptAt: now, status: 'PENDING' },
      UID,
    );

    await sweep(deleterStub('FAILED')).runOnce();

    const row = repo.rows.get(USER_ID)!;
    expect(Object.keys(row).sort()).toEqual(
      ['attempts', 'lastErrorCode', 'nextAttemptAt', 'status', 'userId'].sort(),
    );
    expect(JSON.stringify(row)).not.toContain(UID);
    expect(JSON.stringify(repo.events)).not.toContain(UID);
    expect(JSON.stringify(repo.events)).not.toContain('@example.test');
  });

  it('IN-06: per-row failures go through the injected (nestjs-pino) logger, class only', async () => {
    repo.seed(
      { userId: USER_ID, attempts: 0, lastErrorCode: null, nextAttemptAt: now, status: 'PENDING' },
      UID,
    );
    const throwingDeleter = {
      deleteProviderUser: vi.fn(async () => {
        throw new Error('provider exploded');
      }),
    };
    const warn = vi.fn();
    const service = new DeletionSweepService(
      repo as never,
      throwingDeleter as never,
      { now: () => now, runOnBootstrap: false },
      { warn } as never,
    );

    await service.runOnce();

    expect(warn).toHaveBeenCalledWith('deletion sweep row failed with an internal error');
    expect(JSON.stringify(warn.mock.calls)).not.toContain(UID);
  });

  it('handler signature takes the local userId only and resolves the UID inside', async () => {
    repo.seed(
      { userId: USER_ID, attempts: 3, lastErrorCode: 'auth/internal-error', nextAttemptAt: null, status: 'PENDING' },
      UID,
    );
    const deleter = deleterStub('DELETED');

    await sweep(deleter).handlePendingDeletion(USER_ID);

    expect(deleter.deleteProviderUser).toHaveBeenCalledWith(UID);
    expect(repo.rows.has(USER_ID)).toBe(false);
  });
});
