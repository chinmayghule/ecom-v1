import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { resolve } from 'node:path';
import {
  Controller,
  Get,
  type INestApplication,
  Req,
  UseGuards,
} from '@nestjs/common';
import { Test, type TestingModule } from '@nestjs/testing';
import request from 'supertest';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { AppModule } from '../app.module';
import { AdminAuthGuard } from '../common/auth/admin-auth.guard';
import { FIREBASE_TOKEN_VERIFIER } from '../common/auth/auth.types';
import { FirebaseAuthGuard } from '../common/auth/firebase-auth.guard';
import { IsPublic } from '../common/auth/is-public.decorator';
import { CapabilityGuard } from '../common/authorization/capability.guard';
import { PrismaService } from '../common/database/prisma.service';
import { ApiExceptionFilter } from '../common/errors/api-exception.filter';
import { ApiValidationPipe } from '../common/validation/validation.pipe';
import { AdminAccountRepository } from './admin-account.repository';
import { AdminAccountService } from './admin-account.service';
import {
  createFakeFirebaseVerifier,
  validIdentity,
  type FakeFirebaseVerifierOptions,
} from '../test/fixtures/firebase-verifier.fixture';

/**
 * Admin guard proof on a TEST-FIXTURE route only (D-12): this throwaway
 * controller exists solely inside this spec and ships nowhere in src.
 * `@IsPublic()` bypasses the global ordinary guard for this fixture so the
 * route-level AdminAuthGuard is the authority under test (it performs its
 * own checkRevoked verification); no shipped code uses that combination.
 */
@Controller('admin')
class AdminFixtureController {
  @Get('fixture')
  @IsPublic()
  @UseGuards(AdminAuthGuard)
  whoami(
    @Req() req: { adminAccount?: { id: string }; user?: unknown },
  ): { adminAccountId: string; hasOrdinaryUser: boolean } {
    return {
      adminAccountId: req.adminAccount?.id ?? '',
      hasOrdinaryUser: req.user !== undefined,
    };
  }
}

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
  const root = mkdtempSync(resolve(tmpdir(), 'ecom-v1-adminguard-pg-'));
  const dataDir = resolve(root, 'data');
  mkdirSync(dataDir, { recursive: true });
  run('initdb', ['-D', dataDir, '--no-locale', '--encoding=UTF8', '--auth=trust', '-U', 'postgres']);
  run('pg_ctl', [
    '-D', dataDir,
    '-o', `-p ${port} -k ${root} -c listen_addresses=127.0.0.1`,
    '-l', resolve(root, 'postgres.log'),
    '-w', 'start',
  ]);
  run('psql', [
    '--no-psqlrc', '-q', '-h', '127.0.0.1', '-p', String(port), '-U', 'postgres',
    '-d', 'postgres', '-c', 'CREATE DATABASE ecom_adminguard_test;',
  ]);
  return {
    url: `postgresql://postgres@127.0.0.1:${port}/ecom_adminguard_test`,
    stop(): void {
      try {
        run('pg_ctl', ['-D', dataDir, '-m', 'fast', '-w', 'stop']);
      } finally {
        rmSync(root, { recursive: true, force: true });
      }
    },
  };
}

const ROOT_EMAIL = 'root@example.test';

const TOKENS: FakeFirebaseVerifierOptions['tokens'] = {
  'admin-token': {
    kind: 'valid',
    identity: validIdentity({ firebaseUid: 'uid-admin', email: ROOT_EMAIL, emailVerified: true }),
  },
  'ordinary-token': {
    kind: 'valid',
    identity: validIdentity({
      firebaseUid: 'uid-ordinary',
      email: 'user@example.test',
      emailVerified: true,
    }),
  },
  'revoked-token': {
    kind: 'invalid-when-checked',
    identity: validIdentity({ firebaseUid: 'uid-admin', email: ROOT_EMAIL, emailVerified: true }),
  },
  'unavailable-token': {
    kind: 'unavailable-when-checked',
    identity: validIdentity({ firebaseUid: 'uid-admin', email: ROOT_EMAIL, emailVerified: true }),
  },
  'unverified-token': {
    kind: 'valid',
    identity: validIdentity({
      firebaseUid: 'uid-admin',
      email: ROOT_EMAIL,
      emailVerified: false,
    }),
  },
  'invalid-token': { kind: 'invalid' },
};

describe('AdminAuthGuard — principal separation (fixture route, real PostgreSQL)', () => {
  let prisma: PrismaService;
  let disposable: DisposableCluster | undefined;
  let app: INestApplication | undefined;
  let verifier: ReturnType<typeof createFakeFirebaseVerifier>;

  beforeAll(async () => {
    const external = process.env['TEST_DATABASE_URL'];
    let databaseUrl: string;
    if (external) {
      databaseUrl = external;
    } else {
      disposable = provisionLocalCluster(await pickFreePort());
      databaseUrl = disposable.url;
      for (const migration of [
        '0001_identity_foundation/migration.sql',
        '0002_firebase_identity/migration.sql',
        '0003_remove_ordinary_admin_capability/migration.sql',
      ]) {
        const migrationPath = resolve(__dirname, '../../prisma/migrations', migration);
        if (!existsSync(migrationPath)) throw new Error(`Migration missing: ${migrationPath}`);
        run('psql', ['--no-psqlrc', '-q', '-v', 'ON_ERROR_STOP=1', '-f', migrationPath, databaseUrl]);
      }
    }
    process.env['DATABASE_URL'] = databaseUrl;
    process.env['DIRECT_URL'] = databaseUrl;
    process.env['FIREBASE_PROJECT_ID'] = 'demo-ecom-test';
    process.env['CORS_ORIGINS'] = 'http://localhost:3000';
    // Emulator host satisfies the fail-closed credential rule (MEDIUM-04c)
    // for this disposable-DB harness; token verification uses fakes/emulator.
    process.env['FIREBASE_AUTH_EMULATOR_HOST'] = '127.0.0.1:9099';
    prisma = new PrismaService();
    await prisma.onModuleInit();
  });

  afterAll(async () => {
    await prisma?.onModuleDestroy();
    disposable?.stop();
  });

  beforeEach(async () => {
    process.env['BOOTSTRAP_ADMIN_EMAIL'] = ROOT_EMAIL;
    await prisma.$executeRawUnsafe(
      'TRUNCATE TABLE lifecycle_events, orders, stores, user_capabilities, ' +
        'pending_deletions, admin_accounts, gallery_assets, users RESTART IDENTITY',
    );
    verifier = createFakeFirebaseVerifier({
      tokens: TOKENS,
      users: {
        'uid-admin': { uid: 'uid-admin', email: ROOT_EMAIL, emailVerified: true, disabled: false },
        'uid-ordinary': {
          uid: 'uid-ordinary',
          email: 'user@example.test',
          emailVerified: true,
          disabled: false,
        },
      },
    });
    const prismaForApp = {
      onModuleInit: async (): Promise<void> => undefined,
      onModuleDestroy: async (): Promise<void> => undefined,
      $queryRaw: prisma.$queryRaw.bind(prisma),
      $transaction: prisma.$transaction.bind(prisma),
      user: prisma.user,
      userCapability: prisma.userCapability,
      adminAccount: prisma.adminAccount,
      lifecycleEvent: prisma.lifecycleEvent,
      pendingDeletion: prisma.pendingDeletion,
      order: prisma.order,
      store: prisma.store,
    } as unknown as PrismaService;

    // The fixture controller lives in this root test module, so the route
    // guard is provided here (with the overridden Prisma/verifier seams);
    // the shipped AuthModule registration serves future Phase 6 modules.
    const moduleRef: TestingModule = await Test.createTestingModule({
      imports: [AppModule],
      controllers: [AdminFixtureController],
      providers: [
        AdminAuthGuard,
        AdminAccountRepository,
        AdminAccountService,
        { provide: FIREBASE_TOKEN_VERIFIER, useValue: verifier },
        { provide: PrismaService, useValue: prismaForApp },
      ],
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
    delete process.env['BOOTSTRAP_ADMIN_EMAIL'];
  });

  function fixture(token?: string) {
    const call = request(app!.getHttpServer()).get('/admin/fixture');
    return token === undefined ? call : call.set('Authorization', `Bearer ${token}`);
  }

  it('admin token with an ACTIVE row reaches the fixture handler with only request.adminAccount set', async () => {
    const row = await prisma.adminAccount.create({
      data: { firebaseUid: 'uid-admin', email: ROOT_EMAIL },
    });
    const response = await fixture('admin-token').expect(200);
    expect(response.body).toEqual({ adminAccountId: row.id, hasOrdinaryUser: false });
    expect(verifier.verifyCalls).toContainEqual({ token: 'admin-token', checkRevoked: true });
  });

  it('ordinary token on the admin fixture route is denied 403 with no admin principal', async () => {
    await prisma.user.create({
      data: { firebaseUid: 'uid-ordinary', email: 'user@example.test', displayName: 'Ord' },
    });
    const response = await fixture('ordinary-token').expect(403);
    expect(response.body).not.toHaveProperty('adminAccountId');
    expect(await prisma.adminAccount.count()).toBe(0);
  });

  it('admin token on ordinary GET /users/me is rejected provisioning_required (no fallback)', async () => {
    await prisma.adminAccount.create({
      data: { firebaseUid: 'uid-admin', email: ROOT_EMAIL },
    });
    const response = await request(app!.getHttpServer())
      .get('/users/me')
      .set('Authorization', 'Bearer admin-token')
      .expect(403);
    expect(response.body.code).toBe('provisioning_required');
    expect(await prisma.user.count({ where: { firebaseUid: 'uid-admin' } })).toBe(0);
  });

  it('first-admin bootstrap via the guard creates the row once; a changed env afterwards creates nothing new', async () => {
    const first = await fixture('admin-token').expect(200);
    expect(first.body.adminAccountId).toBeTruthy();
    expect(await prisma.adminAccount.count()).toBe(1);
    expect(
      await prisma.lifecycleEvent.count({ where: { outcome: 'ADMIN_BOOTSTRAP_CREATED' } }),
    ).toBe(1);

    process.env['BOOTSTRAP_ADMIN_EMAIL'] = 'someone-else@example.test';
    const second = await fixture('admin-token').expect(200);
    expect(second.body.adminAccountId).toBe(first.body.adminAccountId);
    expect(await prisma.adminAccount.count()).toBe(1);

    // A different UID presenting the (now inert) bootstrap email gains nothing.
    const intruder = await request(app!.getHttpServer())
      .get('/admin/fixture')
      .set('Authorization', 'Bearer ordinary-token')
      .expect(403);
    expect(intruder.body).not.toHaveProperty('adminAccountId');
    expect(await prisma.adminAccount.count()).toBe(1);
  });

  it('checkRevoked unavailable on the admin route fails closed 503 and creates nothing', async () => {
    await fixture('unavailable-token').expect(503);
    expect(await prisma.adminAccount.count()).toBe(0);
  });

  it('revoked token on the admin route is 401 and creates nothing', async () => {
    await fixture('revoked-token').expect(401);
    expect(await prisma.adminAccount.count()).toBe(0);
  });

  it('invalid token is 401; unverified email is refused without creating a row', async () => {
    await fixture('invalid-token').expect(401);
    await fixture('unverified-token').expect(403);
    expect(await prisma.adminAccount.count()).toBe(0);
  });

  it('DISABLED admin row yields no principal (403)', async () => {
    await prisma.adminAccount.create({
      data: { firebaseUid: 'uid-admin', email: ROOT_EMAIL, status: 'DISABLED' },
    });
    await fixture('admin-token').expect(403);
  });
});
