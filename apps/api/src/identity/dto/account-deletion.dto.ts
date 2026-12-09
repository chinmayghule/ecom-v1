import { ApiProperty } from '@nestjs/swagger';
import { IsEmpty, IsOptional } from 'class-validator';
import type {
  AccountDeletionCode,
  UserLifecycleStatus,
} from '../account-lifecycle.types';

export const ACCOUNT_DELETION_CODES = ['ACCOUNT_ANONYMIZED', 'DELETION_PENDING'] as const;

export const ACCOUNT_LIFECYCLE_STATUSES = [
  'ACTIVE',
  'DELETION_PENDING',
  'ANONYMIZED',
] as const;

/**
 * DELETE /users/me accepts no client input. The single guarded field gives
 * the global validation pipe metadata to validate against, so any supplied
 * user id, role or owner field is rejected at the boundary. The target
 * identity is derived only from the verified token (T-1.2-12).
 */
export class AccountDeletionRequestDto {
  @ApiProperty({ required: false, type: String, description: 'Never accepted; must be empty.' })
  @IsOptional()
  @IsEmpty()
  readonly userId?: string;
}

/** Non-sensitive outcome returned for the pending (202) case. */
export class AccountDeletionResultDto {
  @ApiProperty({
    enum: ACCOUNT_DELETION_CODES,
    description: 'Stable outcome code; never a provider or internal message.',
  })
  readonly code!: AccountDeletionCode;

  @ApiProperty({
    enum: ACCOUNT_LIFECYCLE_STATUSES,
    description: 'Non-sensitive lifecycle status of the local account.',
  })
  readonly lifecycleStatus!: UserLifecycleStatus;
}
