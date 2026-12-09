import { SetMetadata } from '@nestjs/common';
import type { ApplicationCapability } from '../auth/auth.types';

/** Stable metadata key read by the capability guard (never from client input). */
export const REQUIRE_CAPABILITY_KEY = 'requireCapability';

/**
 * Privileged capabilities that an action must explicitly require.
 *
 * CUSTOMER is the implicit baseline for every authenticated local user, so it
 * is deliberately not a value here: an unannotated route remains available to
 * any resolved user. MERCHANT is the only privileged ordinary capability;
 * administrator authority is exclusively an AdminAccount row (AUTH-05), never
 * an ordinary capability, so 'ADMIN' cannot be required here at type level.
 */
export type RequiredCapability = Exclude<ApplicationCapability, 'CUSTOMER'>;

/** Attach the required capability to a route or controller as server metadata. */
export const RequireCapability = (
  capability: RequiredCapability,
): MethodDecorator & ClassDecorator => SetMetadata(REQUIRE_CAPABILITY_KEY, capability);
