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

  it('orphan identity: beginDeletion creates the placeholder path with the same sync semantics', async () => {
    repo = repositoryStub('placeholder-user-id');
    const service = serviceWith(repo, deleterStub('DELETED'));

    const result = await service.deleteAccount({ token: 'token-1' }, verifierStub());

    expect(result.code).toBe('ACCOUNT_ANONYMIZED');
    expect(repo.beginDeletion).toHaveBeenCalledWith(UID);
    expect(repo.finalizeDeletion).toHaveBeenCalledWith('placeholder-user-id');
  });
});
