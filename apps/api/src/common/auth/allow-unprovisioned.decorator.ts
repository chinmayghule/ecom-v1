import { SetMetadata } from '@nestjs/common';

/**
 * Stable metadata key: the route may be reached by a verified Firebase
 * identity that has no local user row yet (provisioning and the orphan
 * deletion entry, D-06/D-13). Beside `@IsPublic()` — public routes skip
 * verification entirely; allow-unprovisioned routes still require a valid
 * token and the locked 401/403 precedence in FirebaseAuthGuard.
 */
export const ALLOW_UNPROVISIONED_KEY = 'allowUnprovisioned';

/** Mark a handler as reachable by a verified-but-unprovisioned identity. */
export const AllowUnprovisioned = (): MethodDecorator & ClassDecorator =>
  SetMetadata(ALLOW_UNPROVISIONED_KEY, true);
