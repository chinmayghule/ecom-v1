import { describe, expect, it, vi } from 'vitest';
import {
  FirebaseAuthInvalidError,
  FirebaseAuthUnavailableError,
  type FirebaseTokenVerifier,
} from '../common/auth/auth.types';
import { FirebaseAccountDeletionService } from './firebase-account-deletion';

/**
 * Thin adapter over the FIREBASE_TOKEN_VERIFIER seam deleteUser (Plan 01.2-05):
 * success and auth/user-not-found are both provider-deleted success; every
 * other failure maps to a sanitized stable error class. Raw provider messages,
 * UIDs and emails never appear in outcomes.
 */

const UID = 'uid-must-not-leak';

function verifierWith(deleteUser: FirebaseTokenVerifier['deleteUser']): FirebaseTokenVerifier {
  return {
    verifyIdToken: vi.fn(async () => {
      throw new Error('unused');
    }),
    getUser: vi.fn(async () => {
      throw new Error('unused');
    }),
    deleteUser,
    revokeRefreshTokens: vi.fn(async () => undefined),
  };
}

describe('FirebaseAccountDeletionService — seam deleteUser adapter', () => {
  it('maps a successful deleteUser to DELETED with the UID passed only to the seam', async () => {
    const deleteUser = vi.fn(async () => undefined);
    const service = new FirebaseAccountDeletionService(verifierWith(deleteUser));

    await expect(service.deleteProviderUser(UID)).resolves.toEqual({
      status: 'DELETED',
      errorCode: null,
    });
    expect(deleteUser).toHaveBeenCalledWith(UID);
  });

  it('maps auth/user-not-found to success (USER_NOT_FOUND)', async () => {
    const service = new FirebaseAccountDeletionService(
      verifierWith(async () => {
        throw new FirebaseAuthInvalidError('auth/user-not-found');
      }),
    );

    await expect(service.deleteProviderUser(UID)).resolves.toEqual({
      status: 'USER_NOT_FOUND',
      errorCode: null,
    });
  });

  it('maps unavailable and other failures to FAILED with a sanitized code class only', async () => {
    const unavailable = new FirebaseAccountDeletionService(
      verifierWith(async () => {
        throw new FirebaseAuthUnavailableError('auth/internal-error');
      }),
    );
    const failed = await unavailable.deleteProviderUser(UID);
    expect(failed.status).toBe('FAILED');
    expect(failed.errorCode).toBe('auth/internal-error');
    expect(JSON.stringify(failed)).not.toContain(UID);

    const noisy = new FirebaseAccountDeletionService(
      verifierWith(async () => {
        throw new Error(`provider exploded for ${UID} secret-value`);
      }),
    );
    const noisyResult = await noisy.deleteProviderUser(UID);
    expect(noisyResult.status).toBe('FAILED');
    expect(JSON.stringify(noisyResult)).not.toContain(UID);
    expect(JSON.stringify(noisyResult)).not.toContain('secret-value');
    expect(noisyResult.errorCode).toBe('PROVIDER_DELETE_FAILED');
  });
});
