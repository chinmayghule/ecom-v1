/*
 * Emit the single deterministic OpenAPI baseline artifact for local inspection.
 *
 * It boots the real AppModule with a stubbed PrismaService and placeholder
 * environment values (no database connection, no Firebase call), reuses the one
 * OpenAPI assembler from dist/openapi.js, and writes to a gitignored location.
 * Phase 4 owns the contract freeze and the generated frontend client.
 */
'use strict';

require('reflect-metadata');

const { mkdirSync, writeFileSync } = require('node:fs');
const { dirname, resolve } = require('node:path');
const { Test } = require('@nestjs/testing');

const TEST_ENV = {
  DATABASE_URL: 'postgresql://test@127.0.0.1:5432/ecom_test',
  DIRECT_URL: 'postgresql://test@127.0.0.1:5432/ecom_test',
  FIREBASE_PROJECT_ID: 'demo-ecom-test',
  CORS_ORIGINS: 'http://localhost:3000',
};
for (const [key, value] of Object.entries(TEST_ENV)) {
  if (process.env[key] === undefined) process.env[key] = value;
}
// WR-02: satisfy the credential-required rule (MEDIUM-04c) and the emulator
// NODE_ENV allowlist (WR-01) in a clean environment, mirroring
// src/test/setup.ts. Only defaults are filled in; an explicitly configured
// emulator host / service account / NODE_ENV is never overridden.
if (
  process.env['FIREBASE_AUTH_EMULATOR_HOST'] === undefined &&
  process.env['FIREBASE_SERVICE_ACCOUNT_JSON'] === undefined
) {
  process.env['FIREBASE_AUTH_EMULATOR_HOST'] = '127.0.0.1:9099';
  if (process.env['NODE_ENV'] === undefined) process.env['NODE_ENV'] = 'test';
}

const { AppModule } = require('../dist/app.module');
const { PrismaService } = require('../dist/common/database/prisma.service');
const { buildOpenApiDocument, serializeOpenApiBaseline } = require('../dist/openapi');

async function main() {
  const prismaStub = {
    onModuleInit: async () => undefined,
    onModuleDestroy: async () => undefined,
    $queryRaw: async () => [{ ok: true }],
  };
  const moduleRef = await Test.createTestingModule({ imports: [AppModule] })
    .overrideProvider(PrismaService)
    .useValue(prismaStub)
    .compile();

  const app = moduleRef.createNestApplication();
  await app.init();
  try {
    const baseline = serializeOpenApiBaseline(buildOpenApiDocument(app));
    const outputPath = resolve(__dirname, '../.generated/openapi.baseline.json');
    mkdirSync(dirname(outputPath), { recursive: true });
    writeFileSync(outputPath, baseline, 'utf8');
    process.stdout.write(`OpenAPI baseline written to ${outputPath}\n`);
  } finally {
    await app.close();
  }
}

main().catch((error) => {
  process.stderr.write(`${error && error.stack ? error.stack : String(error)}\n`);
  process.exitCode = 1;
});
