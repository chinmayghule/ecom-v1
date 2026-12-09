import { Inject, Injectable } from '@nestjs/common';
import {
  FIREBASE_TOKEN_VERIFIER,
  FirebaseAuthInvalidError,
  type FirebaseTokenVerifier,
} from '../common/auth/auth.types';
import type { ProviderAccountDeletion, ProviderDeletionOutcome } from './account-lifecycle.types';

const USER_NOT_FOUND_CODE = 'auth/user-not-found';
const FALLBACK_ERROR_CODE = 'PROVIDER_DELETE_FAILED';
const SAFE_CODE_PATTERN = /^auth\/[a-z-]+$/;

/**
 * Thin adapter over the FIREBASE_TOKEN_VERIFIER seam's deleteUser (D-14).
 * `auth/user-not-found` is success (the provider account is already gone);
 * every other failure maps to a sanitized stable code class. Raw provider
 * messages, UIDs and emails never appear in the outcome (T-1.2-10).
 */
@Injectable()
export class FirebaseAccountDeletionService implements ProviderAccountDeletion {
  constructor(
    @Inject(FIREBASE_TOKEN_VERIFIER) private readonly verifier: FirebaseTokenVerifier,
  ) {}

  async deleteProviderUser(firebaseUid: string): Promise<ProviderDeletionOutcome> {
    try {
      await this.verifier.deleteUser(firebaseUid);
      return { status: 'DELETED', errorCode: null };
    } catch (error: unknown) {
      if (error instanceof FirebaseAuthInvalidError && error.code === USER_NOT_FOUND_CODE) {
        return { status: 'USER_NOT_FOUND', errorCode: null };
      }
      const code = error instanceof Error ? (error as { code?: unknown }).code : undefined;
      return {
        status: 'FAILED',
        errorCode:
          typeof code === 'string' && SAFE_CODE_PATTERN.test(code)
            ? code
            : FALLBACK_ERROR_CODE,
      };
    }
  }
}
