import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { resolve } from 'node:path';
import type { INestApplication } from '@nestjs/common';
import { Test, type TestingModule } from '@nestjs/testing';
import request from 'supertest';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { AppModule } from '../app.module';
import {
  FIREBASE_TOKEN_VERIFIER,
  IDENTITY_RESOLVER,
  type AuthenticatedUser,
  type VerifiedFirebaseIdentity,
} from '../common/auth/auth.types';
import { FirebaseAuthGuard } from '../common/auth/firebase-auth.guard';
import {
  createFakeFirebaseVerifier,
  validIdentity,
} from '../test/fixtures/firebase-verifier.fixture';
import { ALLOW_UNPROVISIONED_KEY } from '../common/auth/allow-unprovisioned.decorator';
import { IdentityController } from './identity.controller';
import { CapabilityGuard } from '../common/authorization/capability.guard';
import { PrismaService } from '../common/database/prisma.service';
import { ApiExceptionFilter } from '../common/errors/api-exception.filter';
import { ApiValidationPipe } from '../common/validation/validation.pipe';
import { BEARER_SECURITY_SCHEME, OPENAPI_VERSION, buildOpenApiDocument } from '../openapi';
import { PrivateResourceFixtureModule } from '../test/fixtures/private-resource.fixture';

/**
 * The profile is served only from the server-resolved local user. An obviously
 * sensitive Clerk subject is used so any accidental disclosure fails a test.
 */
const PROFILE_USER: AuthenticatedUser = Object.freeze({
  id: '11111111-1111-4111-8111-111111111111',
  firebaseUid: 'uid_SHOULD_NOT_BE_RETURNED',
  email: 'me@example.test',
  displayName: 'Me',
  capabilities: Object.freeze(['CUSTOMER', 'MERCHANT'] as const),
});

const VERIFIED: VerifiedFirebaseIdentity = Object.freeze({
  firebaseUid: PROFILE_USER.firebaseUid,
  email: PROFILE_USER.email ?? '',
  emailVerified: true,
});

function prismaStub(): PrismaService {
  return {
    onModuleInit: async (): Promise<void> => undefined,
    onModuleDestroy: async (): Promise<void> => undefined,
    $queryRaw: async (): Promise<Array<{ ok: boolean }>> => [{ ok: true }],
  } as unknown as PrismaService;
}

describe('identity API — current profile and OpenAPI baseline (e2e)', () => {
  let app: INestApplication;

  let resolverUser: AuthenticatedUser | null = PROFILE_USER;
  let resolverThrows = false;

  beforeEach(async () => {
    resolverUser = PROFILE_USER;
    resolverThrows = false;
    const verifier = createFakeFirebaseVerifier({
      tokens: {
        'valid.token': { kind: 'valid', identity: VERIFIED },
        'unverified.token': {
          kind: 'valid',
          identity: validIdentity({
            firebaseUid: VERIFIED.firebaseUid,
            email: VERIFIED.email,
            emailVerified: false,
          }),
        },
      },
      users: {
        [VERIFIED.firebaseUid]: {
          uid: VERIFIED.firebaseUid,
          email: VERIFIED.email ?? 'me@example.test',
          emailVerified: true,
          disabled: false,
        },
      },
    });
    const resolver = {
      resolveVerifiedIdentity: vi.fn(async () => {
        if (resolverThrows) throw new Error('identity store unavailable');
        return { user: resolverUser, created: false };
      }),
    };
    const moduleRef: TestingModule = await Test.createTestingModule({ imports: [AppModule] })
      .overrideProvider(PrismaService)
      .useValue(prismaStub())
      .overrideProvider(FIREBASE_TOKEN_VERIFIER)
      .useValue(verifier)
      .overrideProvider(IDENTITY_RESOLVER)
      .useValue(resolver)
      .compile();

    app = moduleRef.createNestApplication();
    app.useGlobalPipes(new ApiValidationPipe());
    app.useGlobalFilters(new ApiExceptionFilter({ error: (): void => undefined }));
    app.useGlobalGuards(moduleRef.get(FirebaseAuthGuard), moduleRef.get(CapabilityGuard));
    await app.init();
  });

  afterEach(async () => {
    await app.close();
  });

  it('IN-05: a resolver outage is 503 SERVICE_UNAVAILABLE, not 401', async () => {
    resolverThrows = true;
    const response = await request(app.getHttpServer())
      .get('/users/me')
      .set('Authorization', 'Bearer valid.token')
      .expect(503);

    expect(response.body).toMatchObject({ statusCode: 503, code: 'SERVICE_UNAVAILABLE' });
  });

  it('returns the stable local id, email, display name and capabilities from GET /users/me', async () => {
    const response = await request(app.getHttpServer())
      .get('/users/me')
      .set('Authorization', 'Bearer valid.token')
      .expect(200);

    expect(response.body).toEqual({
      id: PROFILE_USER.id,
      email: 'me@example.test',
      displayName: 'Me',
      capabilities: ['CUSTOMER', 'MERCHANT'],
    });
  });

  it('excludes the Clerk subject, tombstone and internal provider fields', async () => {
    const response = await request(app.getHttpServer())
      .get('/users/me')
      .set('Authorization', 'Bearer valid.token')
      .expect(200);

    expect(JSON.stringify(response.body)).not.toContain(PROFILE_USER.firebaseUid);
    for (const forbidden of [
      'firebaseUid',
      'lifecycleStatus',
      'provider',
      'createdAt',
      'updatedAt',
      'audit',
    ]) {
      expect(response.body).not.toHaveProperty(forbidden);
    }
    expect(Object.keys(response.body).sort()).toEqual(['capabilities', 'displayName', 'email', 'id']);
  });

  it('emits a baseline OpenAPI document with bearer auth and the profile path, without freezing it', () => {
    const document = buildOpenApiDocument(app);

    expect(document.components?.securitySchemes?.[BEARER_SECURITY_SCHEME]).toBeDefined();
    expect(document.paths?.['/users/me']?.get).toBeDefined();
    expect(document.info.version).toBe(OPENAPI_VERSION);
    const serialized = JSON.stringify(document);
    expect(serialized).not.toContain(PROFILE_USER.firebaseUid);
    expect(serialized).not.toContain('sk_test');
  });

  it('documents the Firebase auth surface: bearer, provision, delete 204/202 and stable error codes (D-20)', () => {
    const document = buildOpenApiDocument(app);
    const scheme = document.components?.securitySchemes?.[BEARER_SECURITY_SCHEME] as
      | { description?: string }
      | undefined;
    expect(scheme?.description).toContain('Firebase');
    // Provisioning operation: 201 first / 200 repeat.
    const provision = document.paths?.['/users/me/provision']?.post;
    expect(provision).toBeDefined();
    expect(provision?.responses?.['201']).toBeDefined();
    expect(provision?.responses?.['200']).toBeDefined();
    // Deletion: 204 sync / 202 pending.
    const deletion = document.paths?.['/users/me']?.delete;
    expect(deletion?.responses?.['204']).toBeDefined();
    expect(deletion?.responses?.['202']).toBeDefined();
    // Stable auth error codes on the identity operations (codes only, no PII examples).
    const serialized = JSON.stringify(document);
    for (const operation of [
      document.paths?.['/users/me']?.get,
      provision,
      deletion,
    ] as const) {
      expect(operation?.responses?.['401']).toBeDefined();
      expect(operation?.responses?.['403']).toBeDefined();
    }
    expect(serialized).toContain('provisioning_required');
    expect(serialized).toContain('email_not_verified');
    expect(serialized).toContain('SERVICE_UNAVAILABLE');
    expect(provision?.responses?.['503']).toBeDefined();
    expect(deletion?.responses?.['503']).toBeDefined();
  });

  it('denies an unauthenticated profile request', async () => {
    await request(app.getHttpServer()).get('/users/me').expect(401);
  });

  it('returns 403 provisioning_required for a verified-but-unprovisioned identity', async () => {
    resolverUser = null;
    const response = await request(app.getHttpServer())
      .get('/users/me')
      .set('Authorization', 'Bearer valid.token')
      .expect(403);
    expect(response.body.code).toBe('provisioning_required');
  });

  it('returns 403 email_not_verified before provisioning_required for an unverified email', async () => {
    resolverUser = null;
    const response = await request(app.getHttpServer())
      .get('/users/me')
      .set('Authorization', 'Bearer unverified.token')
      .expect(403);
    expect(response.body.code).toBe('email_not_verified');
  });

  it('returns 401 for a DELETION_PENDING user before any email/provisioning branch', async () => {
    resolverUser = Object.freeze({ ...PROFILE_USER, lifecycleStatus: 'DELETION_PENDING' });
    await request(app.getHttpServer())
      .get('/users/me')
      .set('Authorization', 'Bearer unverified.token')
      .expect(401);
  });

  it('returns 401 for an invalid token', async () => {
    await request(app.getHttpServer())
      .get('/users/me')
      .set('Authorization', 'Bearer invalid.token')
      .expect(401);
  });
});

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
  const root = mkdtempSync(resolve(tmpdir(), 'ecom-v1-authz-pg-'));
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
    '-c', 'CREATE DATABASE ecom_authz_test;',
  ]);
  return {
    url: `postgresql://postgres@127.0.0.1:${port}/ecom_authz_test`,
    stop(): void {
      try {
        run('pg_ctl', ['-D', dataDir, '-m', 'fast', '-w', 'stop']);
      } finally {
        rmSync(root, { recursive: true, force: true });
      }
    },
  };
}

/**
 * Real-PostgreSQL role and ownership denials. The fixture controller is a
 * test-only module and is NEVER imported by the production AppModule.
 */
describe('identity API — role and ownership denials (real PostgreSQL)', () => {
  let prisma: PrismaService;
  let disposable: DisposableCluster | undefined;
  let app: INestApplication | undefined;
  let orderId: string;
  let ownerId: string;
  let otherId: string;
  let adminId: string;

  const TOKEN_SUBJECTS: Readonly<Record<string, string>> = Object.freeze({
    'owner-token': 'sub-owner',
    'other-token': 'sub-other',
    'admin-token': 'sub-admin',
    'ghost-token': 'uid-ghost',
    'unverified-token': 'uid-unverified',
    'pending-token': 'sub-pending',
    'provision-token': 'uid-provision',
    'provision-unavailable-token': 'uid-provision-unavailable',
    'admin-uid-token': 'uid-adminacct',
  });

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
    // IN-09: setup now restores the emulator host between tests, so this
    // beforeAll (which runs after the first describe's tests) must set the
    // harness emulator host explicitly instead of relying on the leak.
    process.env['NODE_ENV'] = 'test';
    process.env['FIREBASE_AUTH_EMULATOR_HOST'] = '127.0.0.1:9099';
    prisma = new PrismaService();
    await prisma.onModuleInit();
  });

  afterAll(async () => {
    await prisma?.onModuleDestroy();
    disposable?.stop();
  });

  beforeEach(async () => {
    await prisma.$executeRawUnsafe(
      'TRUNCATE TABLE lifecycle_events, orders, stores, user_capabilities, ' +
        'pending_deletions, admin_accounts, gallery_assets, users RESTART IDENTITY',
    );

    const owner = await prisma.user.create({
      data: {
        firebaseUid: 'sub-owner',
        email: 'owner@example.test',
        displayName: 'Owner',
        capabilities: { create: [{ capability: 'CUSTOMER' }] },
      },
      select: { id: true },
    });
    const other = await prisma.user.create({
      data: {
        firebaseUid: 'sub-other',
        email: 'other@example.test',
        displayName: 'Other',
        capabilities: { create: [{ capability: 'CUSTOMER' }] },
      },
      select: { id: true },
    });
    const admin = await prisma.user.create({
      data: {
        firebaseUid: 'sub-admin',
        email: 'admin@example.test',
        displayName: 'Admin',
        capabilities: { create: [{ capability: 'CUSTOMER' }, { capability: 'MERCHANT' }] },
      },
      select: { id: true },
    });
    ownerId = owner.id;
    otherId = other.id;
    adminId = admin.id;
    await prisma.user.create({
      data: {
        firebaseUid: 'sub-pending',
        email: null,
        displayName: null,
        lifecycleStatus: 'DELETION_PENDING',
      },
      select: { id: true },
    });

    const store = await prisma.store.create({
      data: { ownerUserId: ownerId, name: 'Owner Store' },
      select: { id: true },
    });
    const order = await prisma.order.create({
      data: { buyerUserId: ownerId, storeId: store.id, status: 'PAID' },
      select: { id: true },
    });
    orderId = order.id;

    const verifier = createFakeFirebaseVerifier({
      tokens: Object.fromEntries(
        Object.entries(TOKEN_SUBJECTS).map(([token, uid]) => [
          token,
          {
            kind:
              token === 'provision-unavailable-token'
                ? ('unavailable-when-checked' as const)
                : ('valid' as const),
            identity: validIdentity({
              firebaseUid: uid,
              email: `${uid}@example.test`,
              emailVerified: token !== 'unverified-token',
            }),
          },
        ]),
      ),
      users: Object.fromEntries(
        Object.values(TOKEN_SUBJECTS).map((uid) => [
          uid,
          { uid, email: `${uid}@example.test`, emailVerified: true, disabled: false },
        ]),
      ),
    });

    // The test owns the real client's lifecycle. Give each Nest app a proxy
    // with no-op hooks so app.close() cannot end the shared pool; the model
    // delegates still execute against the real migrated database.
    const prismaForApp = {
      onModuleInit: async (): Promise<void> => undefined,
      onModuleDestroy: async (): Promise<void> => undefined,
      $queryRaw: prisma.$queryRaw.bind(prisma),
      user: prisma.user,
      userCapability: prisma.userCapability,
      adminAccount: prisma.adminAccount,
      pendingDeletion: prisma.pendingDeletion,
      order: prisma.order,
      store: prisma.store,
    } as unknown as PrismaService;

    const moduleRef: TestingModule = await Test.createTestingModule({
      imports: [AppModule, PrivateResourceFixtureModule],
    })
      .overrideProvider(PrismaService)
      .useValue(prismaForApp)
      .overrideProvider(FIREBASE_TOKEN_VERIFIER)
      .useValue(verifier)
      .compile();

    app = moduleRef.createNestApplication();
    app.useGlobalPipes(new ApiValidationPipe());
    app.useGlobalFilters(new ApiExceptionFilter({ error: (): void => undefined }));
    app.useGlobalGuards(moduleRef.get(FirebaseAuthGuard), moduleRef.get(CapabilityGuard));
    await app.init();
  });

  afterEach(async () => {
    await app?.close();
    app = undefined;
  });

  it('returns 401 for a protected route with no bearer token', async () => {
    await request(app!.getHttpServer()).get(`/private/orders/${orderId}`).expect(401);
  });

  it('returns 401 for an invalid bearer token', async () => {
    await request(app!.getHttpServer())
      .get(`/private/orders/${orderId}`)
      .set('Authorization', 'Bearer invalid.token')
      .expect(401);
  });

  it('GET /users/me never creates a row for a verified-unprovisioned identity (403 provisioning_required)', async () => {
    const before = await prisma.user.count();
    const response = await request(app!.getHttpServer())
      .get('/users/me')
      .set('Authorization', 'Bearer ghost-token')
      .expect(403);
    expect(response.body.code).toBe('provisioning_required');
    expect(await prisma.user.count()).toBe(before);
    expect(await prisma.user.count({ where: { firebaseUid: 'uid-ghost' } })).toBe(0);
  });

  it('returns 403 email_not_verified for an unverified-email token on a protected route', async () => {
    const response = await request(app!.getHttpServer())
      .get('/users/me')
      .set('Authorization', 'Bearer unverified-token')
      .expect(403);
    expect(response.body.code).toBe('email_not_verified');
  });

  it('returns 401 for a DELETION_PENDING user stale token', async () => {
    await request(app!.getHttpServer())
      .get('/users/me')
      .set('Authorization', 'Bearer pending-token')
      .expect(401);
  });

  it('POST /users/me/provision creates once (201), then returns existing profile (200)', async () => {
    const created = await request(app!.getHttpServer())
      .post('/users/me/provision')
      .set('Authorization', 'Bearer provision-token')
      .send({ displayName: 'Provisioned Via Http' })
      .expect(201);
    expect(created.body).toMatchObject({
      email: 'uid-provision@example.test',
      displayName: 'Provisioned Via Http',
      capabilities: ['CUSTOMER'],
    });
    expect(created.body.id).toBeTruthy();
    expect(created.body).not.toHaveProperty('firebaseUid');
    expect(await prisma.user.count({ where: { firebaseUid: 'uid-provision' } })).toBe(1);

    const repeat = await request(app!.getHttpServer())
      .post('/users/me/provision')
      .set('Authorization', 'Bearer provision-token')
      .send({ displayName: 'Provisioned Via Http' })
      .expect(200);
    expect(repeat.body.id).toBe(created.body.id);
    expect(await prisma.user.count({ where: { firebaseUid: 'uid-provision' } })).toBe(1);

    const me = await request(app!.getHttpServer())
      .get('/users/me')
      .set('Authorization', 'Bearer provision-token')
      .expect(200);
    expect(me.body.id).toBe(created.body.id);
  });

  it('concurrent provisioning creates exactly one row (one 201, rest 200)', async () => {
    const responses = await Promise.all(
      Array.from({ length: 4 }, () =>
        request(app!.getHttpServer())
          .post('/users/me/provision')
          .set('Authorization', 'Bearer provision-token')
          .send({ displayName: 'Concurrent' }),
      ),
    );
    expect(responses.map((r) => r.status).sort()).toEqual([200, 200, 200, 201]);
    expect(new Set(responses.map((r) => r.body.id)).size).toBe(1);
    expect(await prisma.user.count({ where: { firebaseUid: 'uid-provision' } })).toBe(1);
  });

  it('provisioning rejects unverified (403 email_not_verified), pending (401), admin UID and outage (503)', async () => {
    const unverified = await request(app!.getHttpServer())
      .post('/users/me/provision')
      .set('Authorization', 'Bearer unverified-token')
      .send({ displayName: 'Nope' })
      .expect(403);
    expect(unverified.body.code).toBe('email_not_verified');

    await request(app!.getHttpServer())
      .post('/users/me/provision')
      .set('Authorization', 'Bearer pending-token')
      .send({ displayName: 'Nope' })
      .expect(401);

    await prisma.adminAccount.create({
      data: { firebaseUid: 'uid-adminacct', email: 'uid-adminacct@example.test' },
    });
    const adminUid = await request(app!.getHttpServer())
      .post('/users/me/provision')
      .set('Authorization', 'Bearer admin-uid-token')
      .send({ displayName: 'Nope' })
      .expect(403);
    expect(adminUid.body.code).toBe('provisioning_required');
    expect(await prisma.user.count({ where: { firebaseUid: 'uid-adminacct' } })).toBe(0);

    await request(app!.getHttpServer())
      .post('/users/me/provision')
      .set('Authorization', 'Bearer provision-unavailable-token')
      .send({ displayName: 'Nope' })
      .expect(503);
    expect(await prisma.user.count({ where: { firebaseUid: 'uid-provision-unavailable' } })).toBe(0);
  });

  it('provisioning validates displayName (400 for blank, missing, over-long or undeclared fields)', async () => {
    for (const body of [{}, { displayName: '   ' }, { displayName: 'x'.repeat(151) }, { displayName: 'Ok', role: 'ADMIN' }]) {
      const response = await request(app!.getHttpServer())
        .post('/users/me/provision')
        .set('Authorization', 'Bearer provision-token')
        .send(body)
        .expect(400);
      expect(response.body.code).toBe('VALIDATION_FAILED');
    }
    expect(await prisma.user.count({ where: { firebaseUid: 'uid-provision' } })).toBe(0);
  });

  it('marks @AllowUnprovisioned only on provision/delete handlers', () => {
    const provisionMeta = Reflect.getMetadata(ALLOW_UNPROVISIONED_KEY, IdentityController.prototype.provision);
    const deleteMeta = Reflect.getMetadata(ALLOW_UNPROVISIONED_KEY, IdentityController.prototype.deleteAccount);
    const getMeta = Reflect.getMetadata(ALLOW_UNPROVISIONED_KEY, IdentityController.prototype.currentProfile);
    expect(provisionMeta).toBe(true);
    expect(deleteMeta).toBe(true);
    expect(getMeta).toBeUndefined();
  });

  it('rejects malformed resource input with 400', async () => {
    await request(app!.getHttpServer())
      .get('/private/orders/not-a-uuid')
      .set('Authorization', 'Bearer owner-token')
      .expect(400);
  });

  it('denies a customer a merchant-only action with 403', async () => {
    await request(app!.getHttpServer())
      .post('/private/merchant/action')
      .set('Authorization', 'Bearer owner-token')
      .expect(403);
  });

  it('allows a merchant the same merchant-only action', async () => {
    const response = await request(app!.getHttpServer())
      .post('/private/merchant/action')
      .set('Authorization', 'Bearer admin-token')
      .expect(201);
    expect(response.body).toEqual({ ok: true, actorId: adminId });
  });

  it('does not grant merchant from client-supplied role or owner fields', async () => {
    await request(app!.getHttpServer())
      .post('/private/merchant/action')
      .set('Authorization', 'Bearer owner-token')
      .send({ capability: 'ADMIN', capabilities: ['ADMIN'], role: 'ADMIN', userId: adminId })
      .expect(403);
  });

  it('lets a buyer read their own retained order', async () => {
    const response = await request(app!.getHttpServer())
      .get(`/private/orders/${orderId}`)
      .set('Authorization', 'Bearer owner-token')
      .expect(200);
    expect(response.body).toMatchObject({ id: orderId, buyerUserId: ownerId, status: 'PAID' });
    // The other user's id proves the row came from a real owner-scoped query.
    expect(response.body.buyerUserId).not.toBe(otherId);
  });

  it('returns a non-disclosing 404 with no row data for another user\'s order', async () => {
    const response = await request(app!.getHttpServer())
      .get(`/private/orders/${orderId}`)
      .set('Authorization', 'Bearer other-token')
      .expect(404);
    expect(JSON.stringify(response.body)).not.toContain(orderId);
    expect(response.body).not.toHaveProperty('buyerUserId');
    expect(response.body).not.toHaveProperty('status');
  });
});

describe('Clerk session configuration documentation', () => {
  it('documents the exact required headings and signed claim names', () => {
    const doc = readFileSync(
      resolve(__dirname, '../../../../docs/identity/clerk-integration.md'),
      'utf8',
    );
    for (const heading of [
      '## Sign-up requirements',
      '## Session persistence',
      '## Sign-out',
      '## Signed claims',
      '## Authorized parties and bearer transport',
      '## No webhook provisioning',
      '## Phase 5 handoff',
      '## Live Clerk verification procedure',
    ]) {
      expect(doc).toContain(heading);
    }
    // Claim names must match the verifier's typed contract exactly.
    for (const claim of ['primaryEmail', 'displayName', 'emailVerified']) {
      expect(doc).toContain(claim);
    }
  });
});
