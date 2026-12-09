import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { resolve } from 'node:path';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type { VerifiedFirebaseIdentity } from '../common/auth/auth.types';
import { validateEnv } from '../common/config/env.validation';
import { PrismaService } from '../common/database/prisma.service';
import { AdminAccountRepository } from './admin-account.repository';
import {
  AdminAccountService,
  LastAdminProtectionError,
} from './admin-account.service';
import { IdentityService } from './identity.service';

/**
 * Real-PostgreSQL bootstrap tests (D-11/D-12): first-row-only env seed,
 * env inert afterwards, race-safe single creation, last-admin refusal.
 * `checkRevoked` is proven at the guard layer (admin-guard.e2e-spec.ts);
 * this service assumes the caller verified with checkRevoked:true.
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
  const root = mkdtempSync(resolve(tmpdir(), 'ecom-v1-admin-pg-'));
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
    '-d', 'postgres', '-c', 'CREATE DATABASE ecom_admin_test;',
  ]);
  return {
    url: `postgresql://postgres@127.0.0.1:${port}/ecom_admin_test`,
    stop(): void {
      try {
        run('pg_ctl', ['-D', dataDir, '-m', 'fast', '-w', 'stop']);
      } finally {
        rmSync(root, { recursive: true, force: true });
      }
    },
  };
}

const BOOTSTRAP_EMAIL = 'root@example.test';

function identity(overrides: Partial<VerifiedFirebaseIdentity> = {}): VerifiedFirebaseIdentity {
  return Object.freeze<VerifiedFirebaseIdentity>({
    firebaseUid: overrides.firebaseUid ?? 'uid-root',
    email: overrides.email !== undefined ? overrides.email : BOOTSTRAP_EMAIL,
    emailVerified: overrides.emailVerified ?? true,
  });
}

describe('AdminAccountService — bootstrap-only seed + last-admin guard (real PostgreSQL)', () => {
  let prisma: PrismaService;
  let disposable: DisposableCluster | undefined;
  let service: AdminAccountService;
  let repository: AdminAccountRepository;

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
    repository = new AdminAccountRepository(prisma);
    service = new AdminAccountService(repository);
  });

  afterAll(async () => {
    await prisma?.onModuleDestroy();
    disposable?.stop();
  });

  /** Rebuild the service from the current env so its validated AppConfig
   * snapshot (MEDIUM-05) reflects the test's BOOTSTRAP_ADMIN_EMAIL. */
  function serviceFromEnv(): AdminAccountService {
    return new AdminAccountService(repository, validateEnv());
  }

  beforeEach(async () => {
    process.env['BOOTSTRAP_ADMIN_EMAIL'] = BOOTSTRAP_EMAIL;
    service = serviceFromEnv();
    await prisma.$executeRawUnsafe(
      'TRUNCATE TABLE lifecycle_events, orders, stores, user_capabilities, ' +
        'pending_deletions, admin_accounts, gallery_assets, users RESTART IDENTITY',
    );
  });

  afterEach(() => {
    delete process.env['BOOTSTRAP_ADMIN_EMAIL'];
  });

  it('creates the first admin + audit event when all D-11 conditions hold', async () => {
    const created = await service.resolveBootstrapAdmin(identity());
    expect(created).not.toBeNull();
    expect(created?.firebaseUid).toBe('uid-root');
    expect(created?.status).toBe('ACTIVE');
    expect(await repository.countAdminAccounts()).toBe(1);

    const events = await prisma.lifecycleEvent.findMany();
    expect(events).toHaveLength(1);
    expect(events[0]?.outcome).toBe('ADMIN_BOOTSTRAP_CREATED');
    expect(events[0]?.detail).toContain(created?.id);
    // Audit detail carries only the admin id + outcome class — never PII.
    expect(events[0]?.detail).not.toContain(BOOTSTRAP_EMAIL);
    expect(events[0]?.detail).not.toContain('uid-root');
  });

  it('ignores trim/case differences on both sides of the env comparison', async () => {
    process.env['BOOTSTRAP_ADMIN_EMAIL'] = '  ROOT@Example.TEST ';
    service = serviceFromEnv();
    const created = await service.resolveBootstrapAdmin(
      identity({ email: 'Root@example.test' }),
    );
    expect(created?.firebaseUid).toBe('uid-root');
  });

  it('env is inert once any AdminAccount exists (creates nothing, even on match)', async () => {
    const first = await service.resolveBootstrapAdmin(identity());
    expect(first).not.toBeNull();
    const second = await service.resolveBootstrapAdmin(
      identity({ firebaseUid: 'uid-second', email: BOOTSTRAP_EMAIL }),
    );
    expect(second).toBeNull();
    expect(await repository.countAdminAccounts()).toBe(1);
  });

  it('creates nothing for wrong email, unverified email, or unset env', async () => {
    expect(
      await service.resolveBootstrapAdmin(identity({ email: 'attacker@example.test' })),
    ).toBeNull();
    expect(await service.resolveBootstrapAdmin(identity())).not.toBeNull();
    await prisma.$executeRawUnsafe('TRUNCATE TABLE admin_accounts RESTART IDENTITY');
    expect(await service.resolveBootstrapAdmin(identity({ emailVerified: false }))).toBeNull();
    delete process.env['BOOTSTRAP_ADMIN_EMAIL'];
    service = serviceFromEnv();
    expect(await service.resolveBootstrapAdmin(identity())).toBeNull();
    expect(await repository.countAdminAccounts()).toBe(0);
  });

  it('creates nothing when an ordinary User row exists for the UID', async () => {
    await prisma.user.create({
      data: { firebaseUid: 'uid-root', email: BOOTSTRAP_EMAIL, displayName: 'Ordinary' },
    });
    expect(await service.resolveBootstrapAdmin(identity())).toBeNull();
    expect(await repository.countAdminAccounts()).toBe(0);
  });

  it('concurrent first sign-ins create exactly one AdminAccount (losers re-read the winner)', async () => {
    const results = await Promise.all(
      Array.from({ length: 4 }, () => service.resolveBootstrapAdmin(identity())),
    );
    expect(await repository.countAdminAccounts()).toBe(1);
    const ids = new Set(results.filter((r) => r !== null).map((r) => r.id));
    expect(ids.size).toBe(1);
    const events = await prisma.lifecycleEvent.findMany({
      where: { outcome: 'ADMIN_BOOTSTRAP_CREATED' },
    });
    expect(events).toHaveLength(1);
  });

  it('concurrent bootstrap with different UIDs (same email) creates exactly one admin (MEDIUM-01)', async () => {
    const results = await Promise.allSettled([
      service.resolveBootstrapAdmin(identity({ firebaseUid: 'uid-race-a', email: BOOTSTRAP_EMAIL })),
      service.resolveBootstrapAdmin(identity({ firebaseUid: 'uid-race-b', email: BOOTSTRAP_EMAIL })),
    ]);
    expect(await repository.countAdminAccounts()).toBe(1);
    expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(2);
    const events = await prisma.lifecycleEvent.findMany({
      where: { outcome: 'ADMIN_BOOTSTRAP_CREATED' },
    });
    expect(events).toHaveLength(1);
  });

  it('concurrent disables of the last two ACTIVE admins leave at least one ACTIVE (MEDIUM-02)', async () => {
    const first = await service.resolveBootstrapAdmin(identity());
    expect(first).not.toBeNull();
    // WR-05: seed via the Prisma client directly (test-only surface); the
    // production repository exposes no unguarded admin-create escape hatch.
    const second = await prisma.adminAccount.create({
      data: { firebaseUid: 'uid-second-admin', email: 'second@example.test' },
    });
    const results = await Promise.allSettled([
      service.disableAdmin(first!.id),
      service.disableAdmin(second.id),
    ]);
    const fulfilled = results.filter((r) => r.status === 'fulfilled');
    const rejected = results.filter((r) => r.status === 'rejected');
    expect(fulfilled).toHaveLength(1);
    expect(rejected).toHaveLength(1);
    expect((rejected[0] as PromiseRejectedResult).reason).toBeInstanceOf(
      LastAdminProtectionError,
    );
    expect(await repository.countActiveAdminAccounts()).toBe(1);
  });

  it('resolveAdminPrincipal returns the existing ACTIVE row and null for DISABLED', async () => {
    const created = await service.resolveBootstrapAdmin(identity());
    expect(created).not.toBeNull();
    const principal = await service.resolveAdminPrincipal(identity());
    expect(principal?.id).toBe(created?.id);
    // WR-05: force DISABLED via Prisma directly (test-only); production
    // disabling goes through the last-admin-guarded service path.
    await prisma.adminAccount.update({
      where: { id: created!.id },
      data: { status: 'DISABLED' },
    });
    expect(await service.resolveAdminPrincipal(identity())).toBeNull();
  });

  it('refuses to disable or remove the last ACTIVE admin; allows it once another ACTIVE exists', async () => {
    const first = await service.resolveBootstrapAdmin(identity());
    expect(first).not.toBeNull();
    await expect(service.disableAdmin(first!.id)).rejects.toBeInstanceOf(LastAdminProtectionError);
    await expect(service.removeAdmin(first!.id)).rejects.toBeInstanceOf(LastAdminProtectionError);
    expect((await repository.findById(first!.id))?.status).toBe('ACTIVE');

    // WR-05: seed via the Prisma client directly (test-only surface); the
    // production repository exposes no unguarded admin-create escape hatch.
    const second = await prisma.adminAccount.create({
      data: { firebaseUid: 'uid-second-admin', email: 'second@example.test' },
    });
    const disabled = await service.disableAdmin(first!.id);
    expect(disabled.status).toBe('DISABLED');
    // `second` is now the last ACTIVE admin.
    await expect(service.disableAdmin(second.id)).rejects.toBeInstanceOf(LastAdminProtectionError);
    await expect(service.removeAdmin(second.id)).rejects.toBeInstanceOf(LastAdminProtectionError);
  });

  it('ordinary capability granting can never grant ADMIN (service-level rejection)', async () => {
    const granted: string[] = [];
    const stubRepository = {
      grantCapability: async (_userId: string, capability: string): Promise<void> => {
        granted.push(capability);
      },
    };
    const identityService = new IdentityService(stubRepository as never);
    await expect(
      identityService.grantCapability('some-user-id', 'ADMIN' as never),
    ).rejects.toThrowError(/ADMIN/);
    await identityService.grantCapability('some-user-id', 'MERCHANT');
    expect(granted).toEqual(['MERCHANT']);
  });

  it('the rejected allowlist policy file is deleted', () => {
    const policyPath = resolve(__dirname, 'admin-bootstrap.policy.ts');
    expect(existsSync(policyPath)).toBe(false);
  });
});

/**
 * WR-04 unit-level race mappings. A deterministic real-DB
 * provision-vs-bootstrap interleave cannot be forced without hooks inside
 * the transaction, so the mapping is proven here with stubs: trigger-style
 * failure from the locked create + an ordinary User now present must deny
 * cleanly (null), never propagate a 500; unrelated failures still throw.
 */
describe('WR-04 bootstrap race mapping (unit stubs)', () => {
  function stubService(hasOrdinarySequence: boolean[], createImpl: () => Promise<never>) {
    const repository = {
      countAdminAccounts: vi.fn(async () => 0),
      hasOrdinaryUser: vi.fn(async () => hasOrdinarySequence.shift() ?? false),
      createBootstrapAdminWithAudit: vi.fn(createImpl),
      findByFirebaseUid: vi.fn(async () => undefined),
    };
    const service = new AdminAccountService(
      repository as never,
      { bootstrapAdminEmail: BOOTSTRAP_EMAIL } as never,
    );
    return { repository, service };
  }

  it('trigger failure + ordinary user created concurrently -> clean null deny', async () => {
    const { service } = stubService([false, true], async () => {
      throw new Error('disjointness trigger raised');
    });
    await expect(service.resolveBootstrapAdmin(identity())).resolves.toBeNull();
  });

  it('create failure with no ordinary user and no winner propagates unchanged', async () => {
    const boom = new Error('boom');
    const { service } = stubService([false, false], async () => {
      throw boom;
    });
    await expect(service.resolveBootstrapAdmin(identity())).rejects.toBe(boom);
  });

  it('repository rechecks ordinary-user side inside the locked tx and aborts the create', async () => {
    const tx = {
      $executeRaw: vi.fn(async () => 1),
      adminAccount: {
        count: vi.fn(async () => 0),
        create: vi.fn(async () => {
          throw new Error('create must not be reached');
        }),
      },
      user: { findUnique: vi.fn(async () => ({ id: 'ordinary-1' })) },
      lifecycleEvent: { create: vi.fn(async () => ({})) },
    };
    const prisma = {
      $transaction: vi.fn(async (cb: (t: typeof tx) => Promise<unknown>) => cb(tx)),
    };
    const repository = new AdminAccountRepository(prisma as never);
    const result = await repository.createBootstrapAdminWithAudit({
      firebaseUid: 'uid-root',
      email: BOOTSTRAP_EMAIL,
    });
    expect(result).toBeNull();
    expect(tx.$executeRaw).toHaveBeenCalledTimes(1);
    expect(tx.adminAccount.create).not.toHaveBeenCalled();
  });
});
