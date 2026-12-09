import 'reflect-metadata';
import { getApps, initializeApp } from 'firebase-admin/app';
import { getAuth } from 'firebase-admin/auth';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  FirebaseAuthInvalidError,
  type FirebaseTokenVerifier,
} from '../common/auth/auth.types';
import { FirebaseTokenVerifierService } from '../common/auth/firebase-token-verifier';

/**
 * Emulator-backed real Admin SDK spec (D-14, Plan 01.2-06 Task 1).
 *
 * This suite deliberately uses the REAL FirebaseTokenVerifierService seam
 * (no fake) against the Firebase Auth emulator — the fake seam owns the fast
 * role/lifecycle matrix, this spec proves the production wiring end to end.
 *
 * Emulator divergences from production (RESEARCH §Emulator Capability Matrix,
 * empirically verified — encoded here so nobody "fixes" these assertions):
 *  1. The Admin SDK forces the revocation check in emulator mode
 *     (`checkRevoked || isEmulator` in firebase-admin base-auth), so an
 *     ordinary verifyIdToken ALSO rejects revoked tokens emulator-side.
 *     Production only checks revocation when checkRevoked:true is passed.
 *     Therefore the checkRevoked:false fast path is NOT asserted here; the
 *     fake seam owns it.
 *  2. Emulator tokens are unsigned by design; signature-forgery rejection
 *     can never be proven against the emulator and is never asserted here.
 *  3. Revocation comparison is second-granularity: a revoke within the same
 *     second as sign-in is invisible until tokensValidAfterTime advances
 *     past auth_time. The revocation case therefore POLLS on that condition
 *     (bounded) instead of sleeping a fixed duration.
 *
 * Fixtures are created via the Admin SDK (createUser) — test/tooling only;
 * production code never creates users. The suite is skipped when
 * FIREBASE_AUTH_EMULATOR_HOST is absent (plain unit runs); the
 * verify:phase-01 gate runs it via `emulators:exec` and fails if it was
 * skipped, so CI always proves it ran.
 */

// Captured at module load, before the shared setup's per-test env defaults
// run, so the emulator host survives into this suite.
const EMULATOR_HOST = process.env['FIREBASE_AUTH_EMULATOR_HOST'];
const PROJECT_ID = 'demo-ecom-test';
const RUN_ID = `${Date.now()}-${Math.floor(Math.random() * 1_000_000)}`;

const REVOCATION_POLL_ATTEMPTS = 50;
const REVOCATION_POLL_INTERVAL_MS = 200;

interface FixtureUser {
  readonly uid: string;
  readonly email: string;
  readonly token: string;
}

function base64UrlJson(value: unknown): string {
  return Buffer.from(JSON.stringify(value), 'utf8').toString('base64url');
}

/** Decode (test-side only, never for verification) to read auth_time. */
function decodePayload(token: string): Readonly<Record<string, unknown>> {
  const segment = token.split('.')[1];
  if (segment === undefined) throw new Error('token has no payload segment');
  return JSON.parse(Buffer.from(segment, 'base64url').toString('utf8')) as Record<
    string,
    unknown
  >;
}

describe.skipIf(!EMULATOR_HOST)('Firebase Auth emulator (real Admin SDK)', () => {
  let verifier: FirebaseTokenVerifier;
  const createdUids: string[] = [];

  async function createFixtureUser(label: string): Promise<FixtureUser> {
    const auth = getAuth();
    const email = `emulator-${label}-${RUN_ID}@example.test`;
    const user = await auth.createUser({ email, emailVerified: true });
    createdUids.push(user.uid);
    const customToken = await auth.createCustomToken(user.uid);
    const response = await fetch(
      `http://${EMULATOR_HOST}/identitytoolkit.googleapis.com/v1/accounts:signInWithCustomToken?key=fake-api-key`,
      {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ token: customToken, returnSecureToken: true }),
      },
    );
    if (!response.ok) {
      throw new Error(`emulator sign-in failed (${response.status})`);
    }
    const body = (await response.json()) as { idToken?: unknown };
    if (typeof body.idToken !== 'string') {
      throw new Error('emulator sign-in returned no idToken');
    }
    return { uid: user.uid, email, token: body.idToken };
  }

  beforeAll(() => {
    // The shared setup's env defaults are applied per-test, after beforeAll;
    // the real verifier validates env at construction, so self-contain the
    // non-secret placeholders here (no database is contacted by this spec).
    process.env['DATABASE_URL'] ??= 'postgresql://test@127.0.0.1:5432/ecom_test';
    process.env['DIRECT_URL'] ??= 'postgresql://test@127.0.0.1:5432/ecom_test';
    process.env['FIREBASE_PROJECT_ID'] ??= PROJECT_ID;
    process.env['CORS_ORIGINS'] ??= 'http://localhost:3000';
    // Restore the host if the shared setup cleared it for this test.
    if (EMULATOR_HOST !== undefined) {
      process.env['FIREBASE_AUTH_EMULATOR_HOST'] = EMULATOR_HOST;
    }
    if (getApps().length === 0) {
      initializeApp({ projectId: PROJECT_ID });
    }
    verifier = new FirebaseTokenVerifierService();
  });

  afterAll(async () => {
    const auth = getAuth();
    for (const uid of createdUids) {
      try {
        await auth.deleteUser(uid);
      } catch {
        // Best-effort fixture cleanup; the emulator is disposable.
      }
    }
  });

  it('verifies a real emulator token and returns uid/email/email_verified claims', async () => {
    const fixture = await createFixtureUser('happy');
    const identity = await verifier.verifyIdToken(fixture.token);
    expect(identity).toMatchObject({
      firebaseUid: fixture.uid,
      email: fixture.email,
      emailVerified: true,
    });
    const record = await verifier.getUser(fixture.uid);
    expect(record).toMatchObject({ uid: fixture.uid, emailVerified: true });
  }, 30_000);

  it('rejects an expired hand-crafted token and a garbage token', async () => {
    const fixture = await createFixtureUser('expired');
    const nowSeconds = Math.floor(Date.now() / 1000);
    const expiredToken = [
      base64UrlJson({ alg: 'none', typ: 'JWT' }),
      base64UrlJson({
        iss: `https://securetoken.google.com/${PROJECT_ID}`,
        aud: PROJECT_ID,
        sub: fixture.uid,
        uid: fixture.uid,
        email: fixture.email,
        email_verified: true,
        auth_time: nowSeconds - 7200,
        iat: nowSeconds - 7200,
        exp: nowSeconds - 3600,
      }),
      '',
    ].join('.');
    await expect(verifier.verifyIdToken(expiredToken)).rejects.toMatchObject({
      name: 'FirebaseAuthInvalidError',
      code: 'auth/id-token-expired',
    });
    // Garbage is rejected; signature-forgery rejection is NOT asserted
    // emulator-side (divergence 2 above).
    await expect(verifier.verifyIdToken('not-a-token')).rejects.toBeInstanceOf(
      FirebaseAuthInvalidError,
    );
  }, 30_000);

  it('reports user-not-found for missing users and for a second delete (D-13 success semantics)', async () => {
    await expect(verifier.getUser(`missing-${RUN_ID}`)).rejects.toMatchObject({
      name: 'FirebaseAuthInvalidError',
      code: 'auth/user-not-found',
    });
    const fixture = await createFixtureUser('delete');
    await verifier.deleteUser(fixture.uid);
    await expect(verifier.deleteUser(fixture.uid)).rejects.toMatchObject({
      name: 'FirebaseAuthInvalidError',
      code: 'auth/user-not-found',
    });
  }, 30_000);

  it('rejects a revoked token under checkRevoked once tokensValidAfterTime passes auth_time', async () => {
    const fixture = await createFixtureUser('revoke');
    const payload = decodePayload(fixture.token);
    const authTimeSeconds = payload['auth_time'];
    if (typeof authTimeSeconds !== 'number') {
      throw new Error('id token carries no numeric auth_time');
    }
    // Bounded condition poll (divergence 3): revocation is second-granular,
    // so a revoke issued in the same second as sign-in leaves
    // tokensValidAfterTime == auth_time*1000. Re-issuing revoke until the
    // provider-side watermark actually passes auth_time is the condition
    // wait RESEARCH prescribes (never a fixed sleep-and-hope).
    let advanced = false;
    for (let attempt = 0; attempt < REVOCATION_POLL_ATTEMPTS; attempt += 1) {
      await verifier.revokeRefreshTokens(fixture.uid);
      const record = await getAuth().getUser(fixture.uid);
      const rawValidAfter: unknown = record.tokensValidAfterTime;
      // firebase-admin 14.5.1 surfaces this watermark as an HTTP-date string
      // against the emulator (verified by probe); normalize to epoch ms.
      const validAfterMs =
        typeof rawValidAfter === 'number'
          ? rawValidAfter
          : Date.parse(String(rawValidAfter));
      if (Number.isFinite(validAfterMs) && validAfterMs > authTimeSeconds * 1000) {
        advanced = true;
        break;
      }
      await new Promise((resolve) => setTimeout(resolve, REVOCATION_POLL_INTERVAL_MS));
    }
    expect(advanced).toBe(true);
    await expect(
      verifier.verifyIdToken(fixture.token, { checkRevoked: true }),
    ).rejects.toMatchObject({
      name: 'FirebaseAuthInvalidError',
      code: 'auth/id-token-revoked',
    });
    // The ordinary checkRevoked:false path is intentionally NOT asserted
    // here (divergence 1): the emulator forces the revocation check, the
    // fake seam owns the production fast path.
  }, 30_000);
});
