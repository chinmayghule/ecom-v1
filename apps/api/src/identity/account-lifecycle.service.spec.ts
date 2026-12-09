import {
  ForbiddenException,
  ServiceUnavailableException,
  UnauthorizedException,
} from '@nestjs/common';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import {
  FirebaseAuthInvalidError,
  FirebaseAuthUnavailableError,
  type FirebaseTokenVerifier,
} from '../common/auth/auth.types';
import { Prisma } from '@prisma/client';
import { AccountLifecycleRepository } from './account-lifecycle.repository';
import { AccountLifecycleService } from './account-lifecycle.service';
import type { ProviderAccountDeletion } from './account-lifecycle.types';

/**
 * Unit coverage for local-first deletion orchestration (Plan 01.2-05, D-13):
 * checkRevoked + getUser at the service entry BEFORE any transaction, the
 * local DELETION_PENDING commit before any provider call, exactly one sync
 * provider attempt, 204 on success/user-not-found, 202 + durable pending row
 * bookkeeping on failure (never a rollback). Real-PostgreSQL transaction and
 * HTTP proofs live in account-lifecycle.e2e-spec.ts.
 */

const UID = 'uid-alice-must-not-leak';

interface RepositoryStub {
  findAdminByFirebaseUid: ReturnType<typeof vi.fn>;
  beginDeletion: ReturnType<typeof vi.fn>;
  finalizeDeletion: ReturnType<typeof vi.fn>;
  recordDeletionFailure: ReturnType<typeof vi.fn>;
}

function repositoryStub(userId = 'user-1'): RepositoryStub {
  return {
    findAdminByFirebaseUid: vi.fn(async () => undefined),
    beginDeletion: vi.fn(async () => ({ userId })),
    finalizeDeletion: vi.fn(async () => undefined),
    recordDeletionFailure: vi.fn(async () => undefined),
  };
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

function verifierStub(
  overrides: Partial<FirebaseTokenVerifier> = {},
): FirebaseTokenVerifier & { verifyIdToken: ReturnType<typeof vi.fn>; getUser: ReturnType<typeof vi.fn> } {
  return {
    verifyIdToken: vi.fn(async () => ({
      firebaseUid: UID,
      email: 'alice@example.test',
      emailVerified: true,
    })),
    getUser: vi.fn(async () => ({
      uid: UID,
      email: 'alice@example.test',
      emailVerified: true,
      disabled: false,
    })),
    deleteUser: vi.fn(async () => undefined),
    revokeRefreshTokens: vi.fn(async () => undefined),
    ...overrides,
  } as never;
}

function serviceWith(repo: RepositoryStub, deleter = deleterStub()): AccountLifecycleService {
  return new AccountLifecycleService(repo as never, deleter as never);
}

describe('AccountLifecycleService — local-first deletion (D-13)', () => {
  let repo: RepositoryStub;

  beforeEach(() => {
    repo = repositoryStub();
  });

  it('denies locally first, then one sync attempt; success finalizes to ANONYMIZED (204 path)', async () => {
    const deleter = deleterStub('DELETED');
    const verifier = verifierStub();
    const service = serviceWith(repo, deleter);

    const result = await service.deleteAccount({ token: 'token-1' }, verifier);

    expect(result).toEqual({ code: 'ACCOUNT_ANONYMIZED', lifecycleStatus: 'ANONYMIZED' });
    // checkRevoked + existence happen at the service entry, before any tx.
    expect(verifier.verifyIdToken).toHaveBeenCalledWith('token-1', { checkRevoked: true });
    expect(verifier.getUser).toHaveBeenCalledWith(UID);
    expect(repo.beginDeletion).toHaveBeenCalledWith(UID);
    // The local commit strictly precedes the provider call.
    const beginOrder = repo.beginDeletion.mock.invocationCallOrder[0]!;
    const deleteOrder = (deleter.deleteProviderUser as ReturnType<typeof vi.fn>).mock
      .invocationCallOrder[0]!;
    expect(beginOrder).toBeLessThan(deleteOrder);
    expect(repo.finalizeDeletion).toHaveBeenCalledWith('user-1');
    expect(repo.recordDeletionFailure).not.toHaveBeenCalled();
  });

  it('treats provider user-not-found as success and finalizes identically', async () => {
    const service = serviceWith(repo, deleterStub('USER_NOT_FOUND'));

    const result = await service.deleteAccount({ token: 'token-1' }, verifierStub());

    expect(result).toEqual({ code: 'ACCOUNT_ANONYMIZED', lifecycleStatus: 'ANONYMIZED' });
    expect(repo.finalizeDeletion).toHaveBeenCalledTimes(1);
  });

  it('provider failure returns the 202 pending outcome and never rolls back local denial', async () => {
    const service = serviceWith(repo, deleterStub('FAILED'));
    const before = Date.now();

    const result = await service.deleteAccount({ token: 'token-1' }, verifierStub());

    expect(result).toEqual({ code: 'DELETION_PENDING', lifecycleStatus: 'DELETION_PENDING' });
    expect(repo.finalizeDeletion).not.toHaveBeenCalled();
    expect(repo.recordDeletionFailure).toHaveBeenCalledTimes(1);
    const [userId, errorCode, nextAttemptAt] = repo.recordDeletionFailure.mock.calls[0]!;
    expect(userId).toBe('user-1');
    expect(errorCode).toBe('auth/internal-error');
    expect(nextAttemptAt.getTime()).toBeGreaterThan(before);
    // No profile/status restoration call exists on the failure path.
    expect(JSON.stringify(result)).not.toContain(UID);
  });

  it('revoked token on DELETE -> 401 and NO deletion transaction runs', async () => {
    const verifier = verifierStub({
      verifyIdToken: vi.fn(async () => {
        throw new FirebaseAuthInvalidError('auth/id-token-revoked');
      }),
    } as never);
    const service = serviceWith(repo);

    await expect(service.deleteAccount({ token: 'token-1' }, verifier)).rejects.toBeInstanceOf(
      UnauthorizedException,
    );
    expect(repo.beginDeletion).not.toHaveBeenCalled();
  });

  it('Unavailable on the checkRevoked pre-check -> 503 fail-closed, no transaction', async () => {
    const verifier = verifierStub({
      verifyIdToken: vi.fn(async () => {
        throw new FirebaseAuthUnavailableError('auth/internal-error');
      }),
    } as never);
    const service = serviceWith(repo);

    await expect(service.deleteAccount({ token: 'token-1' }, verifier)).rejects.toBeInstanceOf(
      ServiceUnavailableException,
    );
    expect(repo.beginDeletion).not.toHaveBeenCalled();
  });

  it('Unavailable on getUser -> 503 fail-closed, no transaction', async () => {
    const verifier = verifierStub({
      getUser: vi.fn(async () => {
        throw new FirebaseAuthUnavailableError('auth/internal-error');
      }),
    } as never);
    const service = serviceWith(repo);

    await expect(service.deleteAccount({ token: 'token-1' }, verifier)).rejects.toBeInstanceOf(
      ServiceUnavailableException,
    );
    expect(repo.beginDeletion).not.toHaveBeenCalled();
  });

  it('administrator UID -> deliberate 403 before any transaction or provider call (HIGH-03)', async () => {
    repo.findAdminByFirebaseUid.mockResolvedValue({ id: 'admin-1' });
    const deleter = deleterStub();
    const service = serviceWith(repo, deleter);

    await expect(service.deleteAccount({ token: 'token-1' }, verifierStub())).rejects.toThrow(
      new ForbiddenException('Administrator accounts cannot be deleted through this endpoint.'),
    );
    expect(repo.findAdminByFirebaseUid).toHaveBeenCalledWith(UID);
    expect(repo.beginDeletion).not.toHaveBeenCalled();
    expect(deleter.deleteProviderUser).not.toHaveBeenCalled();
    expect(repo.finalizeDeletion).not.toHaveBeenCalled();
    expect(repo.recordDeletionFailure).not.toHaveBeenCalled();
  });

  it('bootstrap-vs-delete race: beginDeletion trigger failure + admin now present -> deliberate 403 (WR-04)', async () => {
    // Pre-check (1st findAdmin call) sees no admin; a concurrent bootstrap
    // creates the row before beginDeletion's placeholder insert hits the
    // disjointness trigger. The catch must re-read and map to the same 403.
    repo.findAdminByFirebaseUid
      .mockResolvedValueOnce(undefined)
      .mockResolvedValue({ id: 'admin-race' });
    repo.beginDeletion.mockRejectedValue(new Error('disjointness trigger raised'));
    const deleter = deleterStub();
    const service = serviceWith(repo, deleter);

    await expect(service.deleteAccount({ token: 'token-1' }, verifierStub())).rejects.toThrow(
      new ForbiddenException('Administrator accounts cannot be deleted through this endpoint.'),
    );
    expect(repo.findAdminByFirebaseUid).toHaveBeenCalledTimes(2);
    expect(deleter.deleteProviderUser).not.toHaveBeenCalled();
    expect(repo.finalizeDeletion).not.toHaveBeenCalled();
  });

  it('beginDeletion failure with no admin present propagates unchanged (WR-04 negative)', async () => {
    const boom = new Error('boom');
    repo.beginDeletion.mockRejectedValue(boom);
    const service = serviceWith(repo);

    await expect(service.deleteAccount({ token: 'token-1' }, verifierStub())).rejects.toBe(boom);
  });

  it('orphan identity: beginDeletion creates the placeholder path with the same sync semantics', async () => {
    repo = repositoryStub('placeholder-user-id');
    const service = serviceWith(repo, deleterStub('DELETED'));

    const result = await service.deleteAccount({ token: 'token-1' }, verifierStub());

    expect(result.code).toBe('ACCOUNT_ANONYMIZED');
    expect(repo.beginDeletion).toHaveBeenCalledWith(UID);
    expect(repo.finalizeDeletion).toHaveBeenCalledWith('placeholder-user-id');
  });
});

describe('AccountLifecycleRepository.beginDeletion — P2002 whole-transaction retry (MEDIUM-03)', () => {
  function p2002(): Error {
    return new Prisma.PrismaClientKnownRequestError('Unique constraint failed', {
      code: 'P2002',
      clientVersion: 'test',
      meta: { target: ['users_firebase_uid_key'] },
    });
  }

  function txStub(
    existing: { id: string; lifecycleStatus: string } | null,
    createImpl: () => Promise<never>,
  ) {
    return {
      user: {
        findUnique: vi.fn(async () => existing),
        create: vi.fn(createImpl),
        // Predicate-faithful stub (WR-06): count=1 only when the row still
        // matches the update's lifecycleStatus predicate at write time.
        updateMany: vi.fn(
          async (args: { where: { lifecycleStatus?: string } }) => ({
            count: existing?.lifecycleStatus === args.where.lifecycleStatus ? 1 : 0,
          }),
        ),
      },
      pendingDeletion: { upsert: vi.fn(async () => ({})) },
      lifecycleEvent: { create: vi.fn(async () => ({})) },
    };
  }

  it('P2002 loser retries whole transaction, re-reads winner, appends no second transition event', async () => {
    const loserTx = txStub(null, async () => {
      throw p2002();
    });
    const winnerTx = txStub({ id: 'winner-user', lifecycleStatus: 'DELETION_PENDING' }, async () => {
      throw new Error('unreachable: retry must take the existing-user branch');
    });
    const queue = [loserTx, winnerTx];
    const transaction = vi.fn(async (callback: (tx: unknown) => Promise<unknown>) =>
      callback(queue.shift()),
    );
    const repository = new AccountLifecycleRepository({ $transaction: transaction } as never);

    const result = await repository.beginDeletion(UID);

    expect(result).toEqual({ userId: 'winner-user' });
    expect(transaction).toHaveBeenCalledTimes(2);
    expect(winnerTx.pendingDeletion.upsert).toHaveBeenCalledTimes(1);
    expect(winnerTx.lifecycleEvent.create).not.toHaveBeenCalled();
  });

  it('WR-06 stale ACTIVE read + predicate count=0 (concurrent loser) appends no second transition event', async () => {
    // Loser read the row as ACTIVE before the winner committed; its
    // updateMany re-evaluates ACTIVE against the winner's DELETION_PENDING
    // row and matches nothing. transitioned must follow the count, not the
    // stale read.
    const loserTx = txStub({ id: 'user-1', lifecycleStatus: 'ACTIVE' }, async () => {
      throw new Error('unreachable: existing-user branch');
    });
    loserTx.user.updateMany.mockResolvedValue({ count: 0 });
    const transaction = vi.fn(async (callback: (t: unknown) => Promise<unknown>) =>
      callback(loserTx),
    );
    const repository = new AccountLifecycleRepository({ $transaction: transaction } as never);

    const result = await repository.beginDeletion(UID);

    expect(result).toEqual({ userId: 'user-1' });
    expect(loserTx.pendingDeletion.upsert).toHaveBeenCalledTimes(1);
    expect(loserTx.lifecycleEvent.create).not.toHaveBeenCalled();
  });

  it('exhausts the retry budget and then propagates the last P2002', async () => {
    const error = p2002();
    const txs = Array.from({ length: 3 }, () =>
      txStub(null, async () => {
        throw error;
      }),
    );
    const queue = [...txs];
    const transaction = vi.fn(async (callback: (tx: unknown) => Promise<unknown>) =>
      callback(queue.shift()),
    );
    const repository = new AccountLifecycleRepository({ $transaction: transaction } as never);

    await expect(repository.beginDeletion(UID)).rejects.toBe(error);
    expect(transaction).toHaveBeenCalledTimes(3);
  });

  it('non-P2002 errors propagate immediately without retry', async () => {
    const boom = new Error('boom');
    const tx = txStub(null, async () => {
      throw boom;
    });
    const transaction = vi.fn(async (callback: (t: unknown) => Promise<unknown>) => callback(tx));
    const repository = new AccountLifecycleRepository({ $transaction: transaction } as never);

    await expect(repository.beginDeletion(UID)).rejects.toBe(boom);
    expect(transaction).toHaveBeenCalledTimes(1);
  });
});
