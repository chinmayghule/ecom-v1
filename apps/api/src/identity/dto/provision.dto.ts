import { ApiProperty } from '@nestjs/swagger';
import { Transform } from 'class-transformer';
import { IsString, Length, Matches } from 'class-validator';

/** Phase 1 display-name limit, matching the `display_name` column (VARCHAR 150). */
export const DISPLAY_NAME_MAX_LENGTH = 150;
export const DISPLAY_NAME_MIN_LENGTH = 1;

/**
 * POST /users/me/provision body (D-06). Display name is app-collected and
 * validated here — Firebase does not enforce it and there is no display-name
 * claim in the verified token. Blank/whitespace-only and over-long values are
 * rejected by the global validation pipe (400 VALIDATION_FAILED).
 */
export class ProvisionDto {
  @ApiProperty({
    type: String,
    minLength: DISPLAY_NAME_MIN_LENGTH,
    maxLength: DISPLAY_NAME_MAX_LENGTH,
    description: 'Required display name for the new local profile.',
  })
  @Transform(({ value }: { value: unknown }) => (typeof value === 'string' ? value.trim() : value))
  @IsString()
  @Length(DISPLAY_NAME_MIN_LENGTH, DISPLAY_NAME_MAX_LENGTH)
  @Matches(/\S/, { message: 'displayName must not be blank' })
  readonly displayName!: string;
}
