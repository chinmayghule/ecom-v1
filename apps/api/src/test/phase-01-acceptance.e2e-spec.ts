import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { resolve } from 'node:path';
import { type INestApplication } from '@nestjs/common';
import { Test, type TestingModule } from '@nestjs/testing';
import request from 'supertest';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { AppModule } from '../app.module';
import {
  FIREBASE_TOKEN_VERIFIER,
  FirebaseAuthInvalidError,
  FirebaseAuthUnavailableError,
  type VerifiedFirebaseIdentity,
} from '../common/auth/auth.types';
import { FirebaseAuthGuard } from '../common/auth/firebase-auth.guard';
import { CapabilityGuard } from '../common/authorization/capability.guard';
import { PrismaService } from '../common/database/prisma.service';
import { ApiExceptionFilter } from '../common/errors/api-exception.filter';
import { ApiValidationPipe } from '../common/validation/validation.pipe';
import { PrivateResourceFixtureModule } from './fixtures/private-resource.fixture';

/**
 * Phase-level acceptance matrix under Firebase (Plan 01.2-07, AUTH-01..06).
 * It composes the outcomes already proven by the focused identity, admin,
 * capability, ownership and deletion suites into the observable guarantees,
 * against ONE real disposable PostgreSQL database. No live Firebase
 * credential, demo seed, sleep or skipped test is used: a deterministic
 * FIREBASE_TOKEN_VERIFIER fake (D-14) serves valid/invalid/expired/revoked/
 * unavailable/unverified token classes, while the REAL guard chain,
 * IdentityService, provisioning, validation pipe, exception filter and
 * AccountLifecycleService run. The emulator spec (Plan 01.2-06) separately
 * proves the real Admin SDK wiring; it is not duplicated here.
 *
 * Superseded Clerk-era rows are rewritten, not kept: GET never provisions
 * or refreshes (403 provisioning_required / email_not_verified), an email
 * allowlist grants nothing, admin authority is the AdminAccount row (an
 * admin UID is rejected by ordinary provisioning, and an ordinary token is
 * denied the capability-admin fixture route), and deletion is local-first
 * (204 finalized / 202 pending, stale token denied).
 */

const TOKEN_SUBJECTS: Readonly<Record<string, string>> = Object.freeze({
  'owner-token': 'sub-acceptance-owner',
  'customer-token': 'sub-acceptance-customer',
  'other-token': 'sub-acceptance-other',
  'merchant-token': 'sub-acceptance-merchant',
  'brandnew-token': 'sub-acceptance-brandnew',
  'adminacct-token': 'sub-acceptance-adminacct',
  'unverified-token': 'sub-acceptance-unverified',
  'pending-token': 'sub-acceptance-pending',
  'unavailable-check-token': 'sub-acceptance-unavailable',
  // Same Firebase user as customer-token; only the checkRevoked re-verification fails.
  'revoked-check-token': 'sub-acceptance-customer',
});

function subjectFor(token: string): string {
  const value = TOKEN_SUBJECTS[token];
  if (value === undefined) throw new Error(`No mapped subject for token ${token}`);
  return value;
}

interface MutableClaim {
  readonly emailVerified: boolean;
  email: string;
  displayName: string;
}

let claims: Record<string, MutableClaim>;
/** UIDs whose provider deleteUser must fail (drives the durable 202 path). */
let providerDeleteFails: Set<string>;

interface DisposableCluster {
  readonly url: string;
  stop(): void;
}

function run(command: string, args: readonly string[]): string {
  const result = spawnSync(command, [...args], { encoding: 'utf8' });
  if (result.error) throw result.error;
  if (result.status !== 0) {
    throw new Error(
      `${command} ${args.join(' ')} failed (${result.status}):\n${result.stderr ?? ''}${result.stdout ?? ''}`,
    );
  }
  return result.stdout ?? '';
}

function pickFreePort(): Promise<number> {
  return new Promise((resolvePort, reject) => {
    const server = createServer();
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const address = server.address();
      const port = typeof address === 'object' && address !== null ? address.port : 0;
      server.close(() => resolvePort(port));
    });
  });
}

function provisionLocalCluster(port: number): DisposableCluster {
  const root = mkdtempSync(resolve(tmpdir(), 'ecom-v1-acceptance-pg-'));
  const dataDir = resolve(root, 'data');
  mkdirSync(dataDir, { recursive: true });
  run('initdb', [
    '-D', dataDir,
    '--no-locale', '--encoding=UTF8', '--auth=trust', '-U', 'postgres',
  ]);
  run('pg_ctl', [
    '-D', dataDir,
    '-o', `-p ${port} -k ${root} -c listen_addresses=127.0.0.1`,
    '-l', resolve(root, 'postgres.log'),
    '-w', 'start',
  ]);
  run('psql', [
    '--no-psqlrc', '-q', '-h', '127.0.0.1', '-p', String(port), '-U', 'postgres', '-d', 'postgres',
    '-c', 'CREATE DATABASE ecom_acceptance_test;',
  ]);
  return {
    url: `postgresql://postgres@127.0.0.1:${port}/ecom_acceptance_test`,
    stop(): void {
      try {
        run('pg_ctl', ['-D', dataDir, '-m', 'fast', '-w', 'stop']);
      } finally {
        rmSync(root, { recursive: true, force: true });
      }
    },
  };
}

describe('Phase 1 acceptance matrix (real PostgreSQL)', () => {
  let app: INestApplication;
  let prisma: PrismaService;
  let disposable: DisposableCluster | undefined;
  let ownerId: string;
  let customerId: string;
  let otherId: string;
  let merchantId: string;
  let ownedOrderId: string;
  let retainedOrderId: string;
  let inFlightOrderId: string;

  beforeAll(async () => {
    const external = process.env['TEST_DATABASE_URL'];
    let databaseUrl: string;
    if (external) {
      databaseUrl = external;
    } else {
      disposable = provisionLocalCluster(await pickFreePort());
      databaseUrl = disposable.url;
      const migrationPath = resolve(
        __dirname,
        '../../prisma/migrations/0001_identity_foundation/migration.sql',
      );
      if (!existsSync(migrationPath)) {
        throw new Error(`Committed migration is missing: ${migrationPath}`);
      }
      run('psql', ['--no-psqlrc', '-q', '-v', 'ON_ERROR_STOP=1', '-f', migrationPath, databaseUrl]);
    const migration2Path = resolve(
      __dirname,
      '../../prisma/migrations/0002_firebase_identity/migration.sql',
    );
    run('psql', ['--no-psqlrc', '-q', '-v', 'ON_ERROR_STOP=1', '-f', migration2Path, databaseUrl]);
    const migration3Path = resolve(
      __dirname,
      '../../prisma/migrations/0003_remove_ordinary_admin_capability/migration.sql',
    );
    run('psql', ['--no-psqlrc', '-q', '-v', 'ON_ERROR_STOP=1', '-f', migration3Path, databaseUrl]);
    }

    // beforeAll runs before the shared setup file's per-test env defaults.
    process.env['DATABASE_URL'] = databaseUrl;
    process.env['DIRECT_URL'] = databaseUrl;
    process.env['FIREBASE_PROJECT_ID'] = 'demo-ecom-test';
    process.env['CORS_ORIGINS'] = 'http://localhost:3000';
    // Emulator host satisfies the fail-closed credential rule (MEDIUM-04c);
    // token verification below uses the fake seam.
    process.env['FIREBASE_AUTH_EMULATOR_HOST'] = '127.0.0.1:9099';

    const verifier = {
      verifyIdToken: vi.fn(
        async (
          token: string,
          opts?: { readonly checkRevoked?: boolean },
        ): Promise<VerifiedFirebaseIdentity> => {
          if (token === 'invalid-token' || token === 'missing-claim-token') {
            throw new FirebaseAuthInvalidError('auth/invalid-id-token');
          }
          if (token === 'expired-token') {
            throw new FirebaseAuthInvalidError('auth/id-token-expired');
          }
          if (token === 'revoked-check-token' && opts?.checkRevoked === true) {
            throw new FirebaseAuthInvalidError('auth/id-token-revoked');
          }
          if (token === 'unavailable-check-token' && opts?.checkRevoked === true) {
            throw new FirebaseAuthUnavailableError('auth/internal-error');
          }
          const firebaseUid = subjectFor(token);
          const claim = claims[token];
          if (claim === undefined) {
            throw new FirebaseAuthInvalidError('auth/invalid-id-token');
          }
          return {
            firebaseUid,
            email: claim.email,
            emailVerified: claim.emailVerified,
          };
        },
      ),
      getUser: vi.fn(async (uid: string) => {
        const token = Object.keys(TOKEN_SUBJECTS).find((key) => TOKEN_SUBJECTS[key] === uid);
        const claim = token !== undefined ? claims[token] : undefined;
        if (claim === undefined) {
          throw new FirebaseAuthInvalidError('auth/user-not-found');
        }
        return { uid, email: claim.email, emailVerified: claim.emailVerified, disabled: false };
      }),
      // A successful provider deletion removes the Firebase user, so its
      // tokens stop verifying — exactly as a real deleted account behaves.
      deleteUser: vi.fn(async (uid: string) => {
        if (providerDeleteFails.has(uid)) {
          throw new FirebaseAuthUnavailableError('auth/internal-error');
        }
        for (const token of Object.keys(TOKEN_SUBJECTS)) {
          if (TOKEN_SUBJECTS[token] === uid) delete claims[token];
        }
      }),
      revokeRefreshTokens: vi.fn(async () => undefined),
    };

    const testModule: TestingModule = await Test.createTestingModule({
      imports: [AppModule, PrivateResourceFixtureModule],
    })
      .overrideProvider(FIREBASE_TOKEN_VERIFIER)
      .useValue(verifier)
      .compile();

    prisma = testModule.get(PrismaService);
    app = testModule.createNestApplication();
    app.useGlobalPipes(new ApiValidationPipe());
    app.useGlobalFilters(new ApiExceptionFilter({ error: (): void => undefined }));
    app.useGlobalGuards(testModule.get(FirebaseAuthGuard), testModule.get(CapabilityGuard));
    await app.init();
  });

  afterAll(async () => {
    await app?.close();
    disposable?.stop();
  });

  beforeEach(async () => {
    providerDeleteFails = new Set<string>();
    // Claim values match the seeded local profiles; the guard is read-only,
    // so a test may deliberately diverge a claim to prove no refresh occurs.
    claims = {
      'owner-token': { emailVerified: true, email: 'owner@example.test', displayName: 'Owner' },
      'customer-token': {
        emailVerified: true,
        email: 'customer@example.test',
        displayName: 'Customer',
      },
      'other-token': { emailVerified: true, email: 'other@example.test', displayName: 'Other' },
      'merchant-token': {
        emailVerified: true,
        email: 'merchant@example.test',
        displayName: 'Merchant',
      },
      'brandnew-token': {
        emailVerified: true,
        email: 'brandnew@example.test',
        displayName: 'New Customer',
      },
      'adminacct-token': {
        emailVerified: true,
        email: 'adminacct@example.test',
        displayName: 'Platform Admin',
      },
      'unverified-token': {
        emailVerified: false,
        email: 'unverified@example.test',
        displayName: 'Unverified',
      },
      'pending-token': {
        emailVerified: true,
        email: 'pending@example.test',
        displayName: 'Pending',
      },
      'unavailable-check-token': {
        emailVerified: true,
        email: 'unavailable@example.test',
        displayName: 'Unavailable',
      },
      'revoked-check-token': {
        emailVerified: true,
        email: 'customer@example.test',
        displayName: 'Customer',
      },
    };

    await prisma.$executeRawUnsafe(
      'TRUNCATE TABLE lifecycle_events, orders, stores, user_capabilities, ' +
        'pending_deletions, admin_accounts, gallery_assets, users RESTART IDENTITY',
    );

    const owner = await prisma.user.create({
      data: {
        firebaseUid: subjectFor('owner-token'),
        email: 'owner@example.test',
        displayName: 'Owner',
        capabilities: { create: [{ capability: 'CUSTOMER' }, { capability: 'MERCHANT' }] },
      },
      select: { id: true },
    });
    const customer = await prisma.user.create({
      data: {
        firebaseUid: subjectFor('customer-token'),
        email: 'customer@example.test',
        displayName: 'Customer',
        capabilities: { create: [{ capability: 'CUSTOMER' }] },
      },
      select: { id: true },
    });
    const other = await prisma.user.create({
      data: {
        firebaseUid: subjectFor('other-token'),
        email: 'other@example.test',
        displayName: 'Other',
        capabilities: { create: [{ capability: 'CUSTOMER' }] },
      },
      select: { id: true },
    });
    const merchant = await prisma.user.create({
      data: {
        firebaseUid: subjectFor('merchant-token'),
        email: 'merchant@example.test',
        displayName: 'Merchant',
        capabilities: { create: [{ capability: 'CUSTOMER' }, { capability: 'MERCHANT' }] },
      },
      select: { id: true },
    });
    ownerId = owner.id;
    customerId = customer.id;
    otherId = other.id;
    merchantId = merchant.id;

    // A deletion-marked local identity: ordinary access is denied (401)
    // before any provisioning/email branch, with no re-provisioning path.
    await prisma.user.create({
      data: {
        firebaseUid: subjectFor('pending-token'),
        email: null,
        displayName: null,
        lifecycleStatus: 'DELETION_PENDING',
      },
      select: { id: true },
    });

    const ownerStore = await prisma.store.create({
      data: { ownerUserId: ownerId, name: 'Owner Store' },
      select: { id: true },
    });
    const merchantStore = await prisma.store.create({
      data: { ownerUserId: merchantId, name: 'Merchant Store' },
      select: { id: true },
    });
    const ownedOrder = await prisma.order.create({
      data: { buyerUserId: ownerId, storeId: ownerStore.id, status: 'PAID' },
      select: { id: true },
    });
    const retainedOrder = await prisma.order.create({
      data: { buyerUserId: customerId, storeId: ownerStore.id, status: 'DELIVERED' },
      select: { id: true },
    });
    const inFlightOrder = await prisma.order.create({
      data: { buyerUserId: otherId, storeId: merchantStore.id, status: 'PAID' },
      select: { id: true },
    });
    ownedOrderId = ownedOrder.id;
    retainedOrderId = retainedOrder.id;
    inFlightOrderId = inFlightOrder.id;
  });

  it('rejects missing, invalid and claim-incomplete authentication on protected routes', async () => {
    await request(app.getHttpServer()).get('/users/me').expect(401);
    await request(app.getHttpServer())
      .get('/users/me')
      .set('Authorization', 'Bearer invalid-token')
      .expect(401);
    await request(app.getHttpServer())
      .get('/users/me')
      .set('Authorization', 'Bearer missing-claim-token')
      .expect(401);
    await request(app.getHttpServer())
      .get('/users/me')
      .set('Authorization', 'Bearer expired-token')
      .expect(401);
  });

  it('denies unverified, unprovisioned, pending-deletion and unavailable-check identities with distinct stable codes', async () => {
    // Unverified email is reported before provisioning state (D-07).
    const unverified = await request(app.getHttpServer())
      .get('/users/me')
      .set('Authorization', 'Bearer unverified-token')
      .expect(403);
    expect(unverified.body.code).toBe('email_not_verified');
    const unverifiedProvision = await request(app.getHttpServer())
      .post('/users/me/provision')
      .set('Authorization', 'Bearer unverified-token')
      .send({ displayName: 'Unverified' })
      .expect(403);
    expect(unverifiedProvision.body.code).toBe('email_not_verified');
    expect(
      await prisma.user.count({ where: { firebaseUid: subjectFor('unverified-token') } }),
    ).toBe(0);

    // Verified but unprovisioned: distinct provisioning_required code.
    const unprovisioned = await request(app.getHttpServer())
      .get('/users/me')
      .set('Authorization', 'Bearer brandnew-token')
      .expect(403);
    expect(unprovisioned.body.code).toBe('provisioning_required');

    // Pending deletion (suspended/closed-equivalent local state): 401, and
    // provisioning over it is refused rather than resurrecting the account.
    await request(app.getHttpServer())
      .get('/users/me')
      .set('Authorization', 'Bearer pending-token')
      .expect(401);
    await request(app.getHttpServer())
      .post('/users/me/provision')
      .set('Authorization', 'Bearer pending-token')
      .send({ displayName: 'Pending' })
      .expect(401);

    // A required checkRevoked re-verification that is unavailable fails
    // closed with 503 and creates nothing (D-18).
    await request(app.getHttpServer())
      .post('/users/me/provision')
      .set('Authorization', 'Bearer unavailable-check-token')
      .send({ displayName: 'Unavailable' })
      .expect(503);
    expect(
      await prisma.user.count({
        where: { firebaseUid: subjectFor('unavailable-check-token') },
      }),
    ).toBe(0);

    // Revoked where checkRevoked is required (deletion): 401 — covered in
    // the deletion matrix test below; here the ordinary read still passes.
    await request(app.getHttpServer())
      .get('/users/me')
      .set('Authorization', 'Bearer customer-token')
      .expect(200);
  });

  it('rejects malformed resource input and unknown body fields at the boundary', async () => {
    await request(app.getHttpServer())
      .get('/private/orders/not-a-uuid')
      .set('Authorization', 'Bearer owner-token')
      .expect(400);
    const rejection = await request(app.getHttpServer())
      .delete('/users/me')
      .set('Authorization', 'Bearer other-token')
      .send({ userId: ownerId, role: 'ADMIN', capability: 'ADMIN' })
      .expect(400);
    expect(rejection.body).toMatchObject({ code: 'VALIDATION_FAILED' });
  });

  it('enforces the customer/merchant role matrix and rejects client-supplied role fields', async () => {
    await request(app.getHttpServer())
      .post('/private/merchant/action')
      .set('Authorization', 'Bearer customer-token')
      .expect(403);
    await request(app.getHttpServer())
      .post('/private/merchant/action')
      .set('Authorization', 'Bearer customer-token')
      .send({ capability: 'ADMIN', role: 'ADMIN', userId: ownerId })
      .expect(403);
    const allowed = await request(app.getHttpServer())
      .post('/private/merchant/action')
      .set('Authorization', 'Bearer owner-token')
      .expect(201);
    expect(allowed.body).toEqual({ ok: true, actorId: ownerId });
  });

  it('enforces cross-user ownership with a non-disclosing 404 in one database predicate', async () => {
    const own = await request(app.getHttpServer())
      .get(`/private/orders/${ownedOrderId}`)
      .set('Authorization', 'Bearer owner-token')
      .expect(200);
    expect(own.body).toMatchObject({ id: ownedOrderId, buyerUserId: ownerId, status: 'PAID' });

    const foreign = await request(app.getHttpServer())
      .get(`/private/orders/${ownedOrderId}`)
      .set('Authorization', 'Bearer other-token')
      .expect(404);
    expect(JSON.stringify(foreign.body)).not.toContain(ownedOrderId);
    expect(foreign.body).not.toHaveProperty('buyerUserId');
    expect(foreign.body).not.toHaveProperty('status');
  });

  it('GET never provisions; explicit provision creates once (201) then returns the existing profile (200)', async () => {
    // Read-only resolution: a verified identity creates no row via GET.
    const denied = await request(app.getHttpServer())
      .get('/users/me')
      .set('Authorization', 'Bearer brandnew-token')
      .expect(403);
    expect(denied.body.code).toBe('provisioning_required');
    expect(
      await prisma.user.count({ where: { firebaseUid: subjectFor('brandnew-token') } }),
    ).toBe(0);

    const created = await request(app.getHttpServer())
      .post('/users/me/provision')
      .set('Authorization', 'Bearer brandnew-token')
      .send({ displayName: 'New Customer' })
      .expect(201);
    expect(created.body).toMatchObject({
      email: 'brandnew@example.test',
      displayName: 'New Customer',
      capabilities: ['CUSTOMER'],
    });
    expect(created.body.capabilities).not.toContain('ADMIN');
    const row = await prisma.user.findUniqueOrThrow({
      where: { firebaseUid: subjectFor('brandnew-token') },
      include: { capabilities: true },
    });
    expect(row.capabilities.map((capability) => capability.capability)).toEqual(['CUSTOMER']);

    const repeat = await request(app.getHttpServer())
      .post('/users/me/provision')
      .set('Authorization', 'Bearer brandnew-token')
      .send({ displayName: 'New Customer' })
      .expect(200);
    expect(repeat.body.id).toBe(created.body.id);
    expect(await prisma.user.count({ where: { firebaseUid: subjectFor('brandnew-token') } })).toBe(
      1,
    );

    // Provision -> profile -> capability-gated route end to end (fake seam);
    // the customer is still denied the merchant fixture route.
    await request(app.getHttpServer())
      .get('/users/me')
      .set('Authorization', 'Bearer brandnew-token')
      .expect(200);
    await request(app.getHttpServer())
      .post('/private/merchant/action')
      .set('Authorization', 'Bearer brandnew-token')
      .expect(403);
  });

  it('rejects ordinary provisioning for an AdminAccount UID; no email grants ADMIN', async () => {
    // Admin authority is the AdminAccount row (D-10/D-11), never an email
    // allowlist: an admin UID must not become an ordinary user (both
    // directions are also proven in admin-guard.e2e-spec.ts).
    await prisma.adminAccount.create({
      data: {
        firebaseUid: subjectFor('adminacct-token'),
        email: 'adminacct@example.test',
      },
    });
    const provisionDenied = await request(app.getHttpServer())
      .post('/users/me/provision')
      .set('Authorization', 'Bearer adminacct-token')
      .send({ displayName: 'Platform Admin' })
      .expect(403);
    expect(provisionDenied.body.code).toBe('provisioning_required');
    const readDenied = await request(app.getHttpServer())
      .get('/users/me')
      .set('Authorization', 'Bearer adminacct-token')
      .expect(403);
    expect(readDenied.body.code).toBe('provisioning_required');
    expect(
      await prisma.user.count({ where: { firebaseUid: subjectFor('adminacct-token') } }),
    ).toBe(0);
  });

  it('returns the stored profile without refreshing from token claims or mutating roles', async () => {
    const before = await request(app.getHttpServer())
      .get('/users/me')
      .set('Authorization', 'Bearer customer-token')
      .expect(200);
    expect(before.body.email).toBe('customer@example.test');
    expect(before.body.capabilities).not.toContain('ADMIN');

    // Even if the token claim now diverges (email/profile change at the
    // provider), the read-only resolver returns local state as stored:
    // no refresh, no role mutation, no admin grant from a claim (D-06).
    claims['customer-token'] = {
      emailVerified: true,
      email: 'owner@example.test',
      displayName: 'Renamed Customer',
    };
    const after = await request(app.getHttpServer())
      .get('/users/me')
      .set('Authorization', 'Bearer customer-token')
      .expect(200);
    expect(after.body).toEqual(before.body);
    expect(after.body.capabilities).not.toContain('ADMIN');
  });

  it('anonymizes personal fields in place while retaining the stable order reference', async () => {
    await request(app.getHttpServer())
      .delete('/users/me')
      .set('Authorization', 'Bearer customer-token')
      .expect(204);

    const user = await prisma.user.findUniqueOrThrow({ where: { id: customerId } });
    expect(user.lifecycleStatus).toBe('ANONYMIZED');
    expect(user.email).toBeNull();
    expect(user.displayName).toBeNull();
    expect(user.firebaseUid).toBeNull();

    const order = await prisma.order.findUniqueOrThrow({ where: { id: retainedOrderId } });
    expect(order.buyerUserId).toBe(customerId);
    expect(order.status).toBe('DELIVERED');

    // The provider UID never appears in serialized local profiles.
    expect(JSON.stringify(user)).not.toContain(subjectFor('customer-token'));
  });

  it('deletes a merchant account local-first (204) while retaining store and order records', async () => {
    // Root-identity deletion no longer stages obligation closure (that is
    // Customer/Merchant *context* closure, Phases 2-3 per ADR-012): the
    // local denial commits first, the provider delete succeeds, and the
    // identity finalizes ANONYMIZED with records retained for audit/FKs.
    await request(app.getHttpServer())
      .delete('/users/me')
      .set('Authorization', 'Bearer merchant-token')
      .expect(204);

    const finalized = await prisma.user.findUniqueOrThrow({ where: { id: merchantId } });
    expect(finalized.lifecycleStatus).toBe('ANONYMIZED');
    expect(finalized.email).toBeNull();
    expect(finalized.displayName).toBeNull();
    expect(finalized.firebaseUid).toBeNull();
    expect(await prisma.pendingDeletion.count()).toBe(0);

    const store = await prisma.store.findFirstOrThrow({ where: { ownerUserId: merchantId } });
    expect(store.name).toBe('Merchant Store');
    const order = await prisma.order.findUniqueOrThrow({ where: { id: inFlightOrderId } });
    expect(order.buyerUserId).toBe(otherId);
    expect(order.status).toBe('PAID');
  });

  it('returns 202 with local denial retained when provider deletion fails; stale token is denied', async () => {
    providerDeleteFails.add(subjectFor('other-token'));
    const accepted = await request(app.getHttpServer())
      .delete('/users/me')
      .set('Authorization', 'Bearer other-token')
      .expect(202);
    expect(accepted.body).toMatchObject({
      code: 'DELETION_PENDING',
      lifecycleStatus: 'DELETION_PENDING',
    });

    // Local access is already denied and the pending row is durable; the
    // provider failure never rolls the local denial back (D-13).
    const pending = await prisma.user.findUniqueOrThrow({ where: { id: otherId } });
    expect(pending.lifecycleStatus).toBe('DELETION_PENDING');
    expect(pending.email).toBeNull();
    expect(pending.firebaseUid).toBe(subjectFor('other-token'));
    expect(
      await prisma.pendingDeletion.count({ where: { userId: otherId } }),
    ).toBe(1);
    await request(app.getHttpServer())
      .get('/users/me')
      .set('Authorization', 'Bearer other-token')
      .expect(401);
  });

  it('denies a revoked-check token on deletion (401, no transaction) and a copied token after deletion', async () => {
    // checkRevoked is required on DELETE (D-18): a revoked token fails
    // closed before any deletion transaction, leaving rows unchanged.
    await request(app.getHttpServer())
      .delete('/users/me')
      .set('Authorization', 'Bearer revoked-check-token')
      .expect(401);
    const untouched = await prisma.user.findUniqueOrThrow({ where: { id: customerId } });
    expect(untouched.lifecycleStatus).toBe('ACTIVE');
    expect(await prisma.pendingDeletion.count()).toBe(0);

    const before = await prisma.user.count();
    await request(app.getHttpServer())
      .delete('/users/me')
      .set('Authorization', 'Bearer customer-token')
      .expect(204);
    // The provider user is gone, so the copied token no longer verifies
    // and can never re-provision a local row.
    await request(app.getHttpServer())
      .get('/users/me')
      .set('Authorization', 'Bearer customer-token')
      .expect(401);
    await request(app.getHttpServer())
      .post('/users/me/provision')
      .set('Authorization', 'Bearer customer-token')
      .send({ displayName: 'Customer' })
      .expect(401);
    expect(await prisma.user.count()).toBe(before);
    expect(
      await prisma.user.findFirst({ where: { firebaseUid: subjectFor('customer-token') } }),
    ).toBeNull();
  });
});

describe('Phase 1 journey contract documentation', () => {
  it('declares the actor journeys and the exact gallery seed schema capacity scope', () => {
    const doc = readFileSync(
      resolve(__dirname, '../../../../docs/architecture/phase-01-journeys.md'),
      'utf8',
    );
    for (const heading of [
      '## Customer journey',
      '## Merchant journey',
      '## Admin journey',
      '## Gallery seed schema capacity',
    ]) {
      expect(doc).toContain(heading);
    }
    for (const owner of ['Phase 2', 'Phase 3', 'Phase 4', 'Phase 5']) {
      expect(doc).toContain(owner);
    }
    expect(doc).toContain('gallery_assets');
  });
});
