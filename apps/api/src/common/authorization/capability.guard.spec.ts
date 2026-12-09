import {
  Body,
  Controller,
  type CanActivate,
  type ExecutionContext,
  Get,
  type INestApplication,
  Post,
} from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { Test, type TestingModule } from '@nestjs/testing';
import request from 'supertest';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { AuthenticatedUser } from '../auth/auth.types';
import { CurrentUser } from '../auth/current-user.decorator';
import { CapabilityGuard, hasRequiredCapability } from './capability.guard';
import { RequireCapability } from './require-capability.decorator';

const CUSTOMER: AuthenticatedUser = Object.freeze({
  id: 'local-customer',
  firebaseUid: 'sub-customer',
  email: 'customer@example.test',
  displayName: 'Customer',
  capabilities: Object.freeze(['CUSTOMER'] as const),
});

const MERCHANT: AuthenticatedUser = Object.freeze({
  id: 'local-merchant',
  firebaseUid: 'sub-merchant',
  email: 'merchant@example.test',
  displayName: 'Merchant',
  capabilities: Object.freeze(['CUSTOMER', 'MERCHANT'] as const),
});

// A cast-through legacy ADMIN capability (HIGH-02): no ordinary principal
// may hold or satisfy an ADMIN capability through this guard.
const CAST_THROUGH_ADMIN = Object.freeze({
  id: 'local-cast-admin',
  firebaseUid: 'sub-cast-admin',
  email: 'cast-admin@example.test',
  displayName: 'Cast Admin',
  capabilities: Object.freeze(['CUSTOMER', 'ADMIN'] as const),
}) as unknown as AuthenticatedUser;

@Controller('capability-probe')
class CapabilityProbeController {
  @Get('merchant-data')
  @RequireCapability('MERCHANT')
  merchantData(@CurrentUser() user: AuthenticatedUser): Record<string, unknown> {
    return { protected: 'merchant-only-data', id: user.id };
  }

  @Post('merchant-action')
  @RequireCapability('MERCHANT')
  merchantAction(
    @Body() body: Record<string, unknown>,
    @CurrentUser() user: AuthenticatedUser,
  ): Record<string, unknown> {
    return { protected: 'merchant-only-data', id: user.id, body };
  }

  @Get('baseline')
  baseline(): Record<string, unknown> {
    return { ok: true, baseline: true };
  }
}

/**
 * Capability decisions are tested in isolation from token verification: an
 * attach-user guard stands in for the global auth guard and sets ONLY the
 * server-resolved local user. Client-supplied role/user fields are never read.
 */
describe('CapabilityGuard (action-level, local state only)', () => {
  let app: INestApplication;
  let currentUser: AuthenticatedUser | undefined;

  const attachUserGuard: CanActivate = {
    canActivate(context: ExecutionContext): boolean {
      const req = context.switchToHttp().getRequest<{ user?: AuthenticatedUser }>();
      if (currentUser !== undefined) req.user = currentUser;
      return true;
    },
  };

  beforeEach(async () => {
    currentUser = CUSTOMER;
    const moduleRef: TestingModule = await Test.createTestingModule({
      controllers: [CapabilityProbeController],
      providers: [CapabilityGuard, Reflector],
    }).compile();
    app = moduleRef.createNestApplication();
    app.useGlobalGuards(attachUserGuard, moduleRef.get(CapabilityGuard));
    await app.init();
  });

  afterEach(async () => {
    await app.close();
  });

  it('denies a customer request to a merchant-only route with 403 and no protected data', async () => {
    currentUser = CUSTOMER;
    const response = await request(app.getHttpServer())
      .get('/capability-probe/merchant-data')
      .expect(403);
    expect(JSON.stringify(response.body)).not.toContain('merchant-only-data');
    expect(response.body).not.toHaveProperty('id');
  });

  it('allows a merchant request to the same route', async () => {
    currentUser = MERCHANT;
    const response = await request(app.getHttpServer())
      .get('/capability-probe/merchant-data')
      .expect(200);
    expect(response.body).toEqual({ protected: 'merchant-only-data', id: 'local-merchant' });
  });

  it('denies a cast-through ADMIN capability on every guarded route (HIGH-02)', async () => {
    currentUser = CAST_THROUGH_ADMIN;
    await request(app.getHttpServer()).get('/capability-probe/merchant-data').expect(403);
    await request(app.getHttpServer())
      .post('/capability-probe/merchant-action')
      .send({ capability: 'ADMIN' })
      .expect(403);
  });

  it('never lets client body/query fields supply capability or owner metadata', async () => {
    currentUser = CUSTOMER;
    await request(app.getHttpServer())
      .post('/capability-probe/merchant-action')
      .query({ capability: 'MERCHANT', role: 'ADMIN', userId: 'local-merchant' })
      .send({ capability: 'MERCHANT', capabilities: ['MERCHANT'], role: 'ADMIN', user: { id: 'attacker' } })
      .expect(403);
  });

  it('denies an unauthenticated request before any capability is granted', async () => {
    currentUser = undefined;
    await request(app.getHttpServer()).get('/capability-probe/merchant-data').expect(401);
  });

  it('leaves unannotated baseline routes open to any authenticated local user', async () => {
    currentUser = CUSTOMER;
    const response = await request(app.getHttpServer()).get('/capability-probe/baseline').expect(200);
    expect(response.body).toEqual({ ok: true, baseline: true });
  });
});

describe('hasRequiredCapability (pure local-state policy)', () => {
  it('treats customer as the implicit baseline and checks only persisted capabilities', () => {
    expect(hasRequiredCapability(['CUSTOMER'], 'MERCHANT')).toBe(false);
    expect(hasRequiredCapability(['CUSTOMER', 'MERCHANT'], 'MERCHANT')).toBe(true);
    // A cast-through ADMIN never satisfies the only privileged capability.
    expect(
      hasRequiredCapability(['CUSTOMER', 'ADMIN'] as never, 'MERCHANT'),
    ).toBe(false);
  });
});
