import { Module } from '@nestjs/common';
import { IdentityModule } from '../../identity/identity.module';
import { CapabilityGuard } from '../authorization/capability.guard';
import { FIREBASE_TOKEN_VERIFIER } from './auth.types';
import { AdminAuthGuard } from './admin-auth.guard';
import { ClerkAuthGuard } from './clerk-auth.guard';
import { FirebaseAuthGuard } from './firebase-auth.guard';
import { FirebaseTokenVerifierService } from './firebase-token-verifier';
import { PROVIDER_ACCOUNT_DELETION } from '../../identity/account-lifecycle.types';
import { FirebaseAccountDeletionService } from '../../identity/firebase-account-deletion';
import { DeletionSweepService } from '../../identity/deletion-sweep.service';

export interface ApiCorsOptions {
  readonly origin: readonly string[];
  readonly credentials: boolean;
  readonly methods: readonly string[];
  readonly allowedHeaders: readonly string[];
}

/**
 * Explicit CORS allowlist from the authorized web origins. Never a wildcard
 * origin with credentials (the browser sends the Firebase bearer token).
 */
export function buildCorsOptions(webOrigins: readonly string[]): ApiCorsOptions {
  return Object.freeze<ApiCorsOptions>({
    origin: Object.freeze([...webOrigins]),
    credentials: true,
    methods: Object.freeze(['GET', 'POST', 'PATCH', 'PUT', 'DELETE', 'OPTIONS']),
    allowedHeaders: Object.freeze(['Authorization', 'Content-Type', 'X-Request-Id']),
  });
}

/**
 * Authentication boundary. The guard is exported so bootstrap can register it
 * globally; the resolver dependency comes from IdentityModule, so application
 * authorization stays rooted in local database state.
 *
 * ClerkAuthGuard/exports remain interim (Plans 03/06 remove the Clerk files);
 * the live global guard is FirebaseAuthGuard via FIREBASE_TOKEN_VERIFIER.
 * AdminAuthGuard is provided here (not globally registered in main.ts): it
 * needs both the verifier seam and IdentityModule's AdminAccountService,
 * and IdentityModule cannot import this module without a cycle. No shipped
 * route uses it in 1.2 — fixture routes only (D-12).
 */
@Module({
  imports: [IdentityModule],
  providers: [
    { provide: FIREBASE_TOKEN_VERIFIER, useClass: FirebaseTokenVerifierService },
    FirebaseAuthGuard,
    AdminAuthGuard,
    ClerkAuthGuard,
    CapabilityGuard,
    FirebaseAccountDeletionService,
    { provide: PROVIDER_ACCOUNT_DELETION, useExisting: FirebaseAccountDeletionService },
    // The durable deletion sweep lives here (same cycle reason as
    // AdminAuthGuard): it needs the verifier-backed adapter, which
    // IdentityModule cannot inject. User-data access comes from
    // IdentityModule's exported AccountLifecycleRepository.
    DeletionSweepService,
  ],
  exports: [
    FIREBASE_TOKEN_VERIFIER,
    FirebaseAuthGuard,
    AdminAuthGuard,
    ClerkAuthGuard,
    CapabilityGuard,
  ],
})
export class AuthModule {}
