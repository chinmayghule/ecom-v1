import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, rmSync } from 'node:fs';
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
  FirebaseAuthUnavailableError,
  type FirebaseTokenVerifier,
} from '../common/auth/auth.types';
import { FirebaseAuthGuard } from '../common/auth/firebase-auth.guard';
import { CapabilityGuard } from '../common/authorization/capability.guard';
import { PrismaService } from '../common/database/prisma.service';
import { ApiExceptionFilter } from '../common/errors/api-exception.filter';
import { ApiValidationPipe } from '../common/validation/validation.pipe';
import { createFakeFirebaseVerifier, validIdentity } from '../test/fixtures/firebase-verifier.fixture';
import { AccountLifecycleRepository } from './account-lifecycle.repository';
import { AccountLifecycleService } from './account-lifecycle.service';

/**
 * Real-PostgreSQL evidence for local-first account deletion (Plan 01.2-05,
 * D-05/D-08/D-09/D-13): the first transaction denies local access
 * (DELETION_PENDING, profile cleared, durable pending row) BEFORE any
 * provider call; sync success / user-not-found finalizes ANONYMIZED with the
 * UID cleared (204); provider failure keeps denial and returns 202 with the
 * pending row recording attempt/error-class/next_attempt_at — never a
 * rollback. Orphan identities use the same endpoint via a placeholder row.
 * A disposable initdb/pg_ctl cluster is used when TEST_DATABASE_URL is unset
 * (same fallback as the identity suites).
 */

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
  const root = mkdtempSync(resolve(tmpdir(), 'ecom-v1-lifecycle-pg-'));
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
    '-c', 'CREATE DATABASE ecom_lifecycle_test;',
  ]);
  return {
    url: `postgresql://postgres@127.0.0.1:${port}/ecom_lifecycle_test`,
    stop(): void {
      try {
        run('pg_ctl', ['-D', dataDir, '-m', 'fast', '-w', 'stop']);
      } finally {
        rmSync(root, { recursive: true, force: true });
      }
    },
  };
}

const TOKEN_UIDS: Readonly<Record<string, string>> = Object.freeze({
  'alice-token': 'uid-alice',
  'bob-token': 'uid-bob',
  'orphan-token': 'uid-orphan',
  'gone-token': 'uid-gone',
  'revoked-token': 'uid-revoked',
  'unavailable-token': 'uid-unavailable',
  'admin-token': 'uid-admin',
});

describe('account deletion lifecycle — local-first (real PostgreSQL)', () => {
  let prisma: PrismaService;
  let disposable: DisposableCluster | undefined;
  let app: INestApplication | undefined;
  let aliceId: string;
  let bobId: string;
  let retainedOrderId: string;
  // Per-test provider-delete behaviour: the seam wrapper throws when 'FAIL'.
  let deleteBehavior: 'SUCCEED' | 'FAIL' = 'SUCCEED';
  let seamDeleteCalls: string[] = [];

  beforeAll(async () => {
    const external = process.env['TEST_DATABASE_URL'];
    let databaseUrl: string;
    if (external) {
      databaseUrl = external;
    } else {
      disposable = provisionLocalCluster(await pickFreePort());
      databaseUrl = disposable.url;
      for (const migration of [
        '0001_identity_foundation',
        '0002_firebase_identity',
        '0003_remove_ordinary_admin_capability',
      ]) {
        const migrationPath = resolve(
          __dirname,
          `../../prisma/migrations/${migration}/migration.sql`,
        );
        if (!existsSync(migrationPath)) {
          throw new Error(`Committed migration is missing: ${migrationPath}`);
        }
        run('psql', [
          '--no-psqlrc', '-q', '-v', 'ON_ERROR_STOP=1', '-f', migrationPath, databaseUrl,
        ]);
      }
    }
    process.env['DATABASE_URL'] = databaseUrl;
    process.env['DIRECT_URL'] = databaseUrl;
    process.env['FIREBASE_PROJECT_ID'] = 'demo-ecom-test';
    process.env['CORS_ORIGINS'] = 'http://localhost:3000';
    // Emulator host satisfies the fail-closed credential rule (MEDIUM-04c);
    // token verification below uses the fake seam.
    process.env['FIREBASE_AUTH_EMULATOR_HOST'] = '127.0.0.1:9099';

    prisma = new PrismaService();
    await prisma.onModuleInit();

    const fake = createFakeFirebaseVerifier({
      tokens: Object.fromEntries(
        Object.entries(TOKEN_UIDS).map(([token, uid]) => [
          token,
          {
            kind:
              token === 'revoked-token'
                ? 'invalid-when-checked'
                : token === 'unavailable-token'
                  ? 'unavailable-when-checked'
                  : 'valid',
            identity: validIdentity({
              firebaseUid: uid,
              email: `${uid}@example.test`,
              emailVerified: true,
            }),
          },
        ]),
      ),
      // 'uid-gone' deliberately absent: getUser/deleteUser report user-not-found.
      users: Object.fromEntries(
        ['uid-alice', 'uid-bob', 'uid-orphan', 'uid-revoked', 'uid-unavailable', 'uid-admin'].map((uid) => [
          uid,
          { uid, email: `${uid}@example.test`, emailVerified: true, disabled: false },
        ]),
      ),
    });
    const verifier: FirebaseTokenVerifier = {
      ...fake,
      verifyIdToken: fake.verifyIdToken.bind(fake),
      getUser: fake.getUser.bind(fake),
      revokeRefreshTokens: fake.revokeRefreshTokens.bind(fake),
      deleteUser: vi.fn(async (uid: string): Promise<void> => {
        seamDeleteCalls.push(uid);
        if (deleteBehavior === 'FAIL') {
          throw new FirebaseAuthUnavailableError('auth/internal-error');
        }
        return fake.deleteUser(uid);
      }),
    };

    // The test owns the real client's lifecycle; the app gets a no-op-hook
    // proxy so app.close() cannot end the shared pool.
    const prismaForApp = {
      onModuleInit: async (): Promise<void> => undefined,
      onModuleDestroy: async (): Promise<void> => undefined,
      $queryRaw: prisma.$queryRaw.bind(prisma),
      $transaction: prisma.$transaction.bind(prisma),
      user: prisma.user,
      userCapability: prisma.userCapability,
      adminAccount: prisma.adminAccount,
      pendingDeletion: prisma.pendingDeletion,
      lifecycleEvent: prisma.lifecycleEvent,
      order: prisma.order,
      store: prisma.store,
    } as unknown as PrismaService;

    const moduleRef: TestingModule = await Test.createTestingModule({
      imports: [AppModule],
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

  afterAll(async () => {
    await app?.close();
    await prisma?.onModuleDestroy();
    disposable?.stop();
  });

  beforeEach(async () => {
    deleteBehavior = 'SUCCEED';
    seamDeleteCalls = [];
    await prisma.$executeRawUnsafe(
      'TRUNCATE TABLE lifecycle_events, orders, stores, user_capabilities, ' +
        'pending_deletions, admin_accounts, gallery_assets, users RESTART IDENTITY',
    );
    // Re-register the fixture users deleted by earlier tests' fake state is
    // per-app (not per-test); uid-alice is recreated logically by the wrapper
    // only when present in the fixture map, so tests assert DB/provider
    // outcomes that do not depend on cross-test fixture mutation except the
    // user-not-found case ('uid-gone', never registered).
    const alice = await prisma.user.create({
      data: {
        firebaseUid: 'uid-alice',
        email: 'alice@example.test',
        displayName: 'Alice',
        capabilities: { create: [{ capability: 'CUSTOMER' }] },
      },
      select: { id: true },
    });
    const bob = await prisma.user.create({
      data: {
        firebaseUid: 'uid-bob',
        email: 'bob@example.test',
        displayName: 'Bob',
        capabilities: { create: [{ capability: 'CUSTOMER' }] },
      },
      select: { id: true },
    });
    aliceId = alice.id;
    bobId = bob.id;
    const store = await prisma.store.create({
      data: { ownerUserId: bobId, name: 'Bob Store' },
      select: { id: true },
    });
    const order = await prisma.order.create({
      data: { buyerUserId: aliceId, storeId: store.id, status: 'DELIVERED' },
      select: { id: true },
    });
    retainedOrderId = order.id;
  });

  afterEach(async () => {
    // No-op: the app is shared across tests in this suite.
  });

  it('provisioned delete: sync success -> 204, ANONYMIZED, UID cleared, pending row gone, records retained', async () => {
    const response = await request(app!.getHttpServer())
      .delete('/users/me')
      .set('Authorization', 'Bearer alice-token')
      .expect(204);
    expect(response.text).toBe('');

    const user = await prisma.user.findUniqueOrThrow({ where: { id: aliceId } });
    expect(user.lifecycleStatus).toBe('ANONYMIZED');
    expect(user.email).toBeNull();
    expect(user.displayName).toBeNull();
    expect(user.firebaseUid).toBeNull();
    expect(await prisma.pendingDeletion.count()).toBe(0);
    expect(seamDeleteCalls).toEqual(['uid-alice']);

    const order = await prisma.order.findUniqueOrThrow({ where: { id: retainedOrderId } });
    expect(order.buyerUserId).toBe(aliceId);

    const events = await prisma.lifecycleEvent.findMany({ where: { userId: aliceId } });
    expect(JSON.stringify(events)).not.toContain('uid-alice');
    expect(JSON.stringify(events)).not.toContain('alice@example.test');
  });

  it('provider failure -> 202, denial stays, pending row records attempt/error/next_attempt_at, never rolls back', async () => {
    deleteBehavior = 'FAIL';

    const response = await request(app!.getHttpServer())
      .delete('/users/me')
      .set('Authorization', 'Bearer alice-token')
      .expect(202);
    expect(response.body).toEqual({
      code: 'DELETION_PENDING',
      lifecycleStatus: 'DELETION_PENDING',
    });

    const user = await prisma.user.findUniqueOrThrow({ where: { id: aliceId } });
    expect(user.lifecycleStatus).toBe('DELETION_PENDING');
    expect(user.email).toBeNull();
    expect(user.displayName).toBeNull();
    expect(user.firebaseUid).toBe('uid-alice');

    const pending = await prisma.pendingDeletion.findUniqueOrThrow({
      where: { userId: aliceId },
    });
    expect(pending.attempts).toBe(1);
    expect(pending.lastErrorCode).toBe('auth/internal-error');
    expect(pending.nextAttemptAt).not.toBeNull();
    expect(pending.nextAttemptAt!.getTime()).toBeGreaterThan(Date.now());
    // Payload hygiene: the stored pending row carries no UID/email anywhere.
    expect(JSON.stringify(pending)).not.toContain('uid-alice');
    expect(JSON.stringify(pending)).not.toContain('alice@example.test');

    // A still-signature-valid stale token is denied immediately (401).
    await request(app!.getHttpServer())
      .get('/users/me')
      .set('Authorization', 'Bearer alice-token')
      .expect(401);

    // Repeat delete on the DELETION_PENDING identity is safe: the guard denies
    // it (401) before any transaction, and no duplicate pending row appears.
    await request(app!.getHttpServer())
      .delete('/users/me')
      .set('Authorization', 'Bearer alice-token')
      .expect(401);
    expect(await prisma.pendingDeletion.count({ where: { userId: aliceId } })).toBe(1);
  });

  it('user-not-found at the provider finalizes to 204 ANONYMIZED', async () => {
    // uid-gone has a local row but no provider user.
    const gone = await prisma.user.create({
      data: {
        firebaseUid: 'uid-gone',
        email: 'gone@example.test',
        displayName: 'Gone',
        capabilities: { create: [{ capability: 'CUSTOMER' }] },
      },
      select: { id: true },
    });

    await request(app!.getHttpServer())
      .delete('/users/me')
      .set('Authorization', 'Bearer gone-token')
      .expect(204);

    const user = await prisma.user.findUniqueOrThrow({ where: { id: gone.id } });
    expect(user.lifecycleStatus).toBe('ANONYMIZED');
    expect(user.firebaseUid).toBeNull();
    expect(await prisma.pendingDeletion.count()).toBe(0);
  });

  it('revoked token on DELETE -> 401 with NO deletion transaction (rows unchanged)', async () => {
    const revoked = await prisma.user.create({
      data: {
        firebaseUid: 'uid-revoked',
        email: 'revoked@example.test',
        displayName: 'Revoked',
        capabilities: { create: [{ capability: 'CUSTOMER' }] },
      },
      select: { id: true },
    });

    await request(app!.getHttpServer())
      .delete('/users/me')
      .set('Authorization', 'Bearer revoked-token')
      .expect(401);

    const user = await prisma.user.findUniqueOrThrow({ where: { id: revoked.id } });
    expect(user.lifecycleStatus).toBe('ACTIVE');
    expect(user.email).toBe('revoked@example.test');
    expect(await prisma.pendingDeletion.count()).toBe(0);
    expect(seamDeleteCalls).toEqual([]);
  });

  it('checkRevoked unavailable on DELETE -> 503 fail-closed, no transaction', async () => {
    const unavailable = await prisma.user.create({
      data: {
        firebaseUid: 'uid-unavailable',
        email: 'unavailable@example.test',
        displayName: 'Unavailable',
        capabilities: { create: [{ capability: 'CUSTOMER' }] },
      },
      select: { id: true },
    });

    await request(app!.getHttpServer())
      .delete('/users/me')
      .set('Authorization', 'Bearer unavailable-token')
      .expect(503);

    const user = await prisma.user.findUniqueOrThrow({ where: { id: unavailable.id } });
    expect(user.lifecycleStatus).toBe('ACTIVE');
    expect(await prisma.pendingDeletion.count()).toBe(0);
  });

  it('orphan (verified, never provisioned) delete creates a placeholder then finalizes to 204', async () => {
    const before = await prisma.user.count();

    await request(app!.getHttpServer())
      .delete('/users/me')
      .set('Authorization', 'Bearer orphan-token')
      .expect(204);

    expect(await prisma.user.count()).toBe(before + 1);
    const placeholder = await prisma.user.findFirstOrThrow({
      where: { lifecycleStatus: 'ANONYMIZED', email: null },
      orderBy: { createdAt: 'desc' },
    });
    expect(placeholder.firebaseUid).toBeNull();
    expect(await prisma.pendingDeletion.count()).toBe(0);
    expect(seamDeleteCalls).toEqual(['uid-orphan']);
  });

  it('orphan provider failure -> 202 with placeholder DELETION_PENDING retaining the UID for the sweep', async () => {
    deleteBehavior = 'FAIL';
    // Re-register the orphan provider user deleted by the previous test.
    await request(app!.getHttpServer())
      .delete('/users/me')
      .set('Authorization', 'Bearer orphan-token')
      .expect(202);

    const placeholder = await prisma.user.findFirstOrThrow({
      where: { firebaseUid: 'uid-orphan' },
    });
    expect(placeholder.lifecycleStatus).toBe('DELETION_PENDING');
    expect(placeholder.email).toBeNull();
    expect(placeholder.displayName).toBeNull();
    const pending = await prisma.pendingDeletion.findUniqueOrThrow({
      where: { userId: placeholder.id },
    });
    expect(pending.attempts).toBe(1);
  });

  it('administrator UID -> deliberate 403, no user/pending row, no provider call (HIGH-03)', async () => {
    await prisma.adminAccount.create({
      data: { firebaseUid: 'uid-admin', email: 'admin@example.test', status: 'ACTIVE' },
    });
    const usersBefore = await prisma.user.count();

    const response = await request(app!.getHttpServer())
      .delete('/users/me')
      .set('Authorization', 'Bearer admin-token')
      .expect(403);
    expect(response.body).toMatchObject({ statusCode: 403, code: 'FORBIDDEN' });

    // No placeholder may be created for an admin UID (that insert would hit
    // the D-10 disjointness trigger), no pending row, no provider deletion.
    expect(await prisma.user.count()).toBe(usersBefore);
    expect(await prisma.user.findUnique({ where: { firebaseUid: 'uid-admin' } })).toBeNull();
    expect(await prisma.pendingDeletion.count()).toBe(0);
    expect(seamDeleteCalls).toEqual([]);
    // The admin row itself is untouched.
    expect(
      await prisma.adminAccount.findUnique({ where: { firebaseUid: 'uid-admin' } }),
    ).not.toBeNull();
  });

  it('concurrent orphan deletions resolve idempotently: 1 user, 1 pending, 1 transition event (MEDIUM-03)', async () => {
    const uid = 'uid-orphan-concurrent';
    const repository = new AccountLifecycleRepository(prisma);
    const failingDeleter = {
      deleteProviderUser: vi.fn(async () => ({
        status: 'FAILED' as const,
        errorCode: 'auth/internal-error',
      })),
    };
    const service = new AccountLifecycleService(repository, failingDeleter as never);
    const verifier = {
      verifyIdToken: vi.fn(async () => ({
        firebaseUid: uid,
        email: `${uid}@example.test`,
        emailVerified: true,
      })),
      getUser: vi.fn(async () => ({
        uid,
        email: `${uid}@example.test`,
        emailVerified: true,
        disabled: false,
      })),
      deleteUser: vi.fn(async () => undefined),
      revokeRefreshTokens: vi.fn(async () => undefined),
    } as never;

    const [first, second] = await Promise.all([
      service.deleteAccount({ token: 't' }, verifier),
      service.deleteAccount({ token: 't' }, verifier),
    ]);
    expect(first.code).toBe('DELETION_PENDING');
    expect(second.code).toBe('DELETION_PENDING');

    const users = await prisma.user.findMany({ where: { firebaseUid: uid } });
    expect(users).toHaveLength(1);
    expect(users[0]!.lifecycleStatus).toBe('DELETION_PENDING');
    expect(await prisma.pendingDeletion.count({ where: { userId: users[0]!.id } })).toBe(1);
    expect(
      await prisma.lifecycleEvent.count({
        where: {
          userId: users[0]!.id,
          eventType: 'PROFILE_ANONYMIZED',
          outcome: 'DELETION_PENDING',
        },
      }),
    ).toBe(1);

    // Sequential repeat on the already-DELETION_PENDING orphan stays
    // idempotent: resolves, still one row / one pending / one transition.
    const repeated = await service.deleteAccount({ token: 't' }, verifier);
    expect(repeated.code).toBe('DELETION_PENDING');
    expect(await prisma.user.count({ where: { firebaseUid: uid } })).toBe(1);
    expect(await prisma.pendingDeletion.count({ where: { userId: users[0]!.id } })).toBe(1);
    expect(
      await prisma.lifecycleEvent.count({
        where: {
          userId: users[0]!.id,
          eventType: 'PROFILE_ANONYMIZED',
          outcome: 'DELETION_PENDING',
        },
      }),
    ).toBe(1);
  });

  it('concurrent provisioned-user deletions append exactly one transition event (WR-06)', async () => {
    // Repository-level double-beginDeletion on the ACTIVE provisioned alice:
    // both calls can read ACTIVE before either commits, but only the
    // predicate winner (count=1) may append the transition audit event.
    const repository = new AccountLifecycleRepository(prisma);
    const [first, second] = await Promise.all([
      repository.beginDeletion('uid-alice'),
      repository.beginDeletion('uid-alice'),
    ]);
    expect(first.userId).toBe(aliceId);
    expect(second.userId).toBe(aliceId);

    const user = await prisma.user.findUniqueOrThrow({ where: { id: aliceId } });
    expect(user.lifecycleStatus).toBe('DELETION_PENDING');
    expect(user.email).toBeNull();
    expect(user.displayName).toBeNull();
    expect(await prisma.pendingDeletion.count({ where: { userId: aliceId } })).toBe(1);
    expect(
      await prisma.lifecycleEvent.count({
        where: {
          userId: aliceId,
          eventType: 'PROFILE_ANONYMIZED',
          outcome: 'DELETION_PENDING',
        },
      }),
    ).toBe(1);
  });

  it('accepts no client-supplied target: another user deletes only themselves', async () => {
    const rejection = await request(app!.getHttpServer())
      .delete('/users/me')
      .set('Authorization', 'Bearer bob-token')
      .send({ userId: aliceId, role: 'ADMIN', capability: 'ADMIN' })
      .expect(400);
    expect(rejection.body).toMatchObject({ statusCode: 400, code: 'VALIDATION_FAILED' });

    await request(app!.getHttpServer())
      .delete('/users/me')
      .set('Authorization', 'Bearer bob-token')
      .expect(204);

    const alice = await prisma.user.findUniqueOrThrow({ where: { id: aliceId } });
    expect(alice.lifecycleStatus).toBe('ACTIVE');
    expect(alice.email).toBe('alice@example.test');
    const bob = await prisma.user.findUniqueOrThrow({ where: { id: bobId } });
    expect(bob.lifecycleStatus).toBe('ANONYMIZED');
  });
});
