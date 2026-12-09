import { Module } from '@nestjs/common';
import { IDENTITY_RESOLVER } from '../common/auth/auth.types';
import { PrismaModule } from '../common/database/prisma.module';
import { AccountLifecycleRepository } from './account-lifecycle.repository';
import { AccountLifecycleService } from './account-lifecycle.service';
import { AdminAccountRepository } from './admin-account.repository';
import { AdminAccountService } from './admin-account.service';
import { IdentityRepository } from './identity.repository';
import { IdentityService } from './identity.service';

/**
 * Owns local-user provisioning, the application-owned capability state and
 * the local-first deletion lifecycle (ADR-004). AccountLifecycleService
 * receives the FIREBASE_TOKEN_VERIFIER seam per call from the root
 * controller (provisioning precedent): IdentityModule cannot import
 * AuthModule (AuthModule imports IdentityModule for the resolver/admin
 * services), so the verifier seam is passed in rather than injected here.
 * The deletion sweep + provider adapter singleton are registered in
 * AuthModule for the same cycle reason (see auth.module.ts).
 */
@Module({
  imports: [PrismaModule],
  providers: [
    IdentityRepository,
    IdentityService,
    AdminAccountRepository,
    AdminAccountService,
    { provide: IDENTITY_RESOLVER, useExisting: IdentityService },
    AccountLifecycleRepository,
    AccountLifecycleService,
  ],
  exports: [
    IdentityService,
    IDENTITY_RESOLVER,
    AccountLifecycleService,
    AccountLifecycleRepository,
    AdminAccountService,
  ],
})
export class IdentityModule {}
