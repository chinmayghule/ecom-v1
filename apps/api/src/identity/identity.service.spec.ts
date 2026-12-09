import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { resolve } from 'node:path';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { VerifiedFirebaseIdentity } from '../common/auth/auth.types';
import { PrismaService } from '../common/database/prisma.service';
import { IdentityRepository } from './identity.repository';
import { IdentityService } from './identity.service';

/**
 * Real-PostgreSQL provisioning tests. No repository or SQL behaviour is
 * mocked: a disposable local cluster is provisioned and the committed
 * migration is applied before the service is exercised.
 */
interface DisposableCluster {
  readonly url: string;
  stop(): void;
}

let databaseUrl: string;
let disposable: DisposableCluster | undefined;
let prisma: PrismaService;
let service: IdentityService;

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
  const root = mkdtempSync(resolve(tmpdir(), 'ecom-v1-identity-pg-'));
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
    '-c', 'CREATE DATABASE ecom_identity_test;',
  ]);
  return {
    url: `postgresql://postgres@127.0.0.1:${port}/ecom_identity_test`,
    stop(): void {
      try {
        run('pg_ctl', ['-D', dataDir, '-m', 'fast', '-w', 'stop']);
      } finally {
        rmSync(root, { recursive: true, force: true });
      }
    },
  };
}

function identity(overrides: Partial<VerifiedFirebaseIdentity> = {}): VerifiedFirebaseIdentity {
  return {
    firebaseUid: 'uid-default',
    email: 'default@example.test',
    emailVerified: true,
    ...overrides,
  };
}

beforeAll(async () => {
  const external = process.env['TEST_DATABASE_URL'];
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
  }

  // beforeAll runs before the shared setup file's per-test defaults, so set
  // every required variable explicitly before constructing PrismaService.
  process.env['DATABASE_URL'] = databaseUrl;
  process.env['DIRECT_URL'] = databaseUrl;
  process.env['CLERK_SECRET_KEY'] = 'sk_test_placeholder';
  process.env['FIREBASE_PROJECT_ID'] = 'demo-ecom-test';
  process.env['CORS_ORIGINS'] = 'http://localhost:3000';
  process.env['CLERK_JWT_KEY'] = 'jwt_test_placeholder';
  process.env['CLERK_WEB_ORIGIN'] = 'http://localhost:3000';
  process.env['CLERK_ISSUER'] = 'https://clerk.example.test';
  process.env['CLERK_AUDIENCE'] = 'clerk.example.test';
  process.env['ADMIN_EMAILS'] = 'owner@example.test';
  process.env['TOMBSTONE_SECRET'] = 'test-tombstone-hmac-secret';
  prisma = new PrismaService();
  await prisma.onModuleInit();
  service = new IdentityService(new IdentityRepository(prisma));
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
});

describe('IdentityService.resolveVerifiedIdentity — read-only (real PostgreSQL)', () => {
  it('returns null and creates no row for a verified-but-unprovisioned identity', async () => {
    const verified = identity({ firebaseUid: 'uid-ghost-1' });
    const result = await service.resolveVerifiedIdentity({ identity: verified });
    expect(result.user).toBeNull();
    expect(result.created).toBe(false);
    expect(await prisma.user.count({ where: { firebaseUid: 'uid-ghost-1' } })).toBe(0);
  });

  it('creates nothing under concurrent resolution of an unprovisioned identity', async () => {
    const verified = identity({ firebaseUid: 'uid-ghost-race' });
    const results = await Promise.all(
      Array.from({ length: 8 }, () => service.resolveVerifiedIdentity({ identity: verified })),
    );
    expect(results.every((result) => result.user === null)).toBe(true);
    expect(await prisma.user.count({ where: { firebaseUid: 'uid-ghost-race' } })).toBe(0);
  });

  it('returns the stored local user without refreshing profile copies on read', async () => {
    const seeded = await prisma.user.create({
      data: {
        firebaseUid: 'uid-existing-1',
        email: 'stored@example.test',
        displayName: 'Stored Name',
        capabilities: { create: [{ capability: 'CUSTOMER' }] },
      },
      select: { id: true },
    });
    const result = await service.resolveVerifiedIdentity({
      identity: identity({
        firebaseUid: 'uid-existing-1',
        email: 'changed-claim@example.test',
      }),
    });
    expect(result.user?.id).toBe(seeded.id);
    expect(result.user?.email).toBe('stored@example.test');
    expect(result.user?.displayName).toBe('Stored Name');
    const row = await prisma.user.findUniqueOrThrow({ where: { id: seeded.id } });
    expect(row.email).toBe('stored@example.test');
    expect(row.displayName).toBe('Stored Name');
  });

  it('returns a DELETION_PENDING local user for guard denial (never provisions over it)', async () => {
    await prisma.user.create({
      data: {
        firebaseUid: 'uid-pending-1',
        email: null,
        displayName: null,
        lifecycleStatus: 'DELETION_PENDING',
      },
    });
    const result = await service.resolveVerifiedIdentity({
      identity: identity({ firebaseUid: 'uid-pending-1', email: 'pending@example.test' }),
    });
    expect(result.user?.lifecycleStatus).toBe('DELETION_PENDING');
    expect(await prisma.user.count({ where: { firebaseUid: 'uid-pending-1' } })).toBe(1);
  });

  it('grant/revoke capability still operate on an explicitly seeded user', async () => {
    const seeded = await prisma.user.create({
      data: {
        firebaseUid: 'uid-caps-1',
        email: 'caps@example.test',
        displayName: 'Caps',
        capabilities: { create: [{ capability: 'CUSTOMER' }] },
      },
      select: { id: true },
    });
    await service.grantCapability(seeded.id, 'MERCHANT');
    await service.revokeCapability(seeded.id, 'MERCHANT');
    const capabilities = await prisma.userCapability.findMany({ where: { userId: seeded.id } });
    expect(capabilities.map((row) => row.capability)).toEqual(['CUSTOMER']);
  });
});

