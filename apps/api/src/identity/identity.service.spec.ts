import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { resolve } from 'node:path';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { VerifiedFirebaseIdentity } from '../common/auth/auth.types';
import { BadRequestException, ForbiddenException, ServiceUnavailableException, UnauthorizedException } from '@nestjs/common';
import { PrismaService } from '../common/database/prisma.service';
import {
  createFakeFirebaseVerifier,
  validIdentity,
} from '../test/fixtures/firebase-verifier.fixture';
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
    const migration3Path = resolve(
      __dirname,
      '../../prisma/migrations/0003_remove_ordinary_admin_capability/migration.sql',
    );
    run('psql', ['--no-psqlrc', '-q', '-v', 'ON_ERROR_STOP=1', '-f', migration3Path, databaseUrl]);
  }

  // beforeAll runs before the shared setup file's per-test defaults, so set
  // every required variable explicitly before constructing PrismaService.
  process.env['DATABASE_URL'] = databaseUrl;
  process.env['DIRECT_URL'] = databaseUrl;
  process.env['FIREBASE_PROJECT_ID'] = 'demo-ecom-test';
  process.env['CORS_ORIGINS'] = 'http://localhost:3000';
  // Emulator host satisfies the fail-closed credential rule (MEDIUM-04c).
  process.env['FIREBASE_AUTH_EMULATOR_HOST'] = '127.0.0.1:9099';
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

  it('provisions exactly one row for a verified identity and returns the minimal profile', async () => {
    const verifier = createFakeFirebaseVerifier({
      tokens: {
        'provision-token': {
          kind: 'valid',
          identity: validIdentity({ firebaseUid: 'uid-prov-1', email: 'prov@example.test' }),
        },
      },
      users: {
        'uid-prov-1': {
          uid: 'uid-prov-1',
          email: 'prov@example.test',
          emailVerified: true,
          disabled: false,
        },
      },
    });
    const result = await service.provision(
      { token: 'provision-token', displayName: '  Provisioned User  ' },
      verifier,
    );
    expect(result.created).toBe(true);
    expect(result.profile.email).toBe('prov@example.test');
    expect(result.profile.displayName).toBe('Provisioned User');
    expect(result.profile.capabilities).toEqual(['CUSTOMER']);
    expect(result.profile.id).toBeTruthy();
    expect(await prisma.user.count({ where: { firebaseUid: 'uid-prov-1' } })).toBe(1);
    expect(verifier.verifyCalls).toContainEqual({ token: 'provision-token', checkRevoked: true });
  });

  it('repeat and concurrent provisioning return the existing profile with exactly one row', async () => {
    const verifier = createFakeFirebaseVerifier({
      tokens: {
        'provision-token': {
          kind: 'valid',
          identity: validIdentity({ firebaseUid: 'uid-prov-2', email: 'prov2@example.test' }),
        },
      },
      users: {
        'uid-prov-2': {
          uid: 'uid-prov-2',
          email: 'prov2@example.test',
          emailVerified: true,
          disabled: false,
        },
      },
    });
    const input = { token: 'provision-token', displayName: 'Race User' };
    const results = await Promise.all(
      Array.from({ length: 6 }, () => service.provision(input, verifier)),
    );
    expect(new Set(results.map((result) => result.profile.id)).size).toBe(1);
    expect(results.filter((result) => result.created)).toHaveLength(1);
    expect(await prisma.user.count({ where: { firebaseUid: 'uid-prov-2' } })).toBe(1);

    const repeat = await service.provision(input, verifier);
    expect(repeat.created).toBe(false);
    expect(repeat.profile.id).toBe(results[0]?.profile.id);
    expect(await prisma.user.count({ where: { firebaseUid: 'uid-prov-2' } })).toBe(1);
  });

  it('IN-04: rejects a getUser result whose uid or email disagrees with the token identity', async () => {
    const mismatchedUid = createFakeFirebaseVerifier({
      tokens: {
        't-uid': {
          kind: 'valid',
          identity: validIdentity({ firebaseUid: 'uid-token', email: 'token@example.test' }),
        },
      },
      users: {
        'uid-token': {
          uid: 'uid-someone-else',
          email: 'token@example.test',
          emailVerified: true,
          disabled: false,
        },
      },
    });
    await expect(
      service.provision({ token: 't-uid', displayName: 'Mismatch' }, mismatchedUid),
    ).rejects.toBeInstanceOf(UnauthorizedException);
    expect(await prisma.user.count({ where: { firebaseUid: 'uid-token' } })).toBe(0);

    const mismatchedEmail = createFakeFirebaseVerifier({
      tokens: {
        't-email': {
          kind: 'valid',
          identity: validIdentity({ firebaseUid: 'uid-token-2', email: 'token@example.test' }),
        },
      },
      users: {
        'uid-token-2': {
          uid: 'uid-token-2',
          email: 'other@example.test',
          emailVerified: true,
          disabled: false,
        },
      },
    });
    await expect(
      service.provision({ token: 't-email', displayName: 'Mismatch' }, mismatchedEmail),
    ).rejects.toBeInstanceOf(UnauthorizedException);
    expect(await prisma.user.count({ where: { firebaseUid: 'uid-token-2' } })).toBe(0);

    // Case/whitespace-only differences normalize away and provision fine.
    const equivalentEmail = createFakeFirebaseVerifier({
      tokens: {
        't-case': {
          kind: 'valid',
          identity: validIdentity({ firebaseUid: 'uid-token-3', email: 'Token@Example.Test' }),
        },
      },
      users: {
        'uid-token-3': {
          uid: 'uid-token-3',
          email: ' token@example.test ',
          emailVerified: true,
          disabled: false,
        },
      },
    });
    const result = await service.provision(
      { token: 't-case', displayName: 'Equivalent' },
      equivalentEmail,
    );
    expect(result.created).toBe(true);
    expect(result.profile.email).toBe('token@example.test');
  });

  it('rejects unverified email, admin UID, pending deletion, missing user, outage and blank name', async () => {
    const makeVerifier = (
      uid: string,
      overrides: Partial<import('../common/auth/auth.types').VerifiedFirebaseIdentity> = {},
      tokenKind: 'valid' | 'unavailable-when-checked' = 'valid',
      includeUser = true,
    ) =>
      createFakeFirebaseVerifier({
        tokens: {
          't': {
            kind: tokenKind,
            identity: validIdentity({ firebaseUid: uid, email: `${uid}@example.test`, ...overrides }),
          } as never,
        },
        users: includeUser
          ? { [uid]: { uid, email: `${uid}@example.test`, emailVerified: true, disabled: false } }
          : {},
      });

    await expect(
      service.provision(
        { token: 't', displayName: 'Nope' },
        makeVerifier('uid-unverified', { emailVerified: false }),
      ),
    ).rejects.toMatchObject({ message: 'email_not_verified' });
    expect(await prisma.user.count({ where: { firebaseUid: 'uid-unverified' } })).toBe(0);

    await prisma.adminAccount.create({
      data: { firebaseUid: 'uid-adminacct', email: 'adminacct@example.test' },
    });
    await expect(
      service.provision({ token: 't', displayName: 'Admin' }, makeVerifier('uid-adminacct')),
    ).rejects.toMatchObject({ message: 'provisioning_required' });
    expect(await prisma.user.count({ where: { firebaseUid: 'uid-adminacct' } })).toBe(0);

    const pending = await prisma.user.create({
      data: { firebaseUid: 'uid-pending-prov', lifecycleStatus: 'DELETION_PENDING' },
      select: { id: true },
    });
    await prisma.pendingDeletion.create({ data: { userId: pending.id } });
    await expect(
      service.provision({ token: 't', displayName: 'Pending' }, makeVerifier('uid-pending-prov')),
    ).rejects.toBeInstanceOf(UnauthorizedException);

    await expect(
      service.provision(
        { token: 't', displayName: 'Ghost' },
        makeVerifier('uid-missing', {}, 'valid', false),
      ),
    ).rejects.toBeInstanceOf(UnauthorizedException);
    expect(await prisma.user.count({ where: { firebaseUid: 'uid-missing' } })).toBe(0);

    await expect(
      service.provision(
        { token: 't', displayName: 'Down' },
        makeVerifier('uid-down', {}, 'unavailable-when-checked'),
      ),
    ).rejects.toBeInstanceOf(ServiceUnavailableException);
    expect(await prisma.user.count({ where: { firebaseUid: 'uid-down' } })).toBe(0);

    await expect(
      service.provision({ token: 't', displayName: '   ' }, makeVerifier('uid-blank')),
    ).rejects.toBeInstanceOf(BadRequestException);
    expect(await prisma.user.count({ where: { firebaseUid: 'uid-blank' } })).toBe(0);
    expect(ForbiddenException).toBeDefined();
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

