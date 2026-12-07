import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Transform } from 'class-transformer';
import { IsEmail, IsIn, IsOptional, IsString, Matches, MaxLength, MinLength } from 'class-validator';

const UUID_REGEX = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function normalizeRequiredString(value: unknown): unknown {
  return typeof value === 'string' ? value.trim() : value;
}

function normalizeOptionalString(value: unknown): unknown {
  if (value === undefined || value === null) return undefined;
  if (typeof value === 'string') {
    const trimmed = value.trim();
    return trimmed === '' ? undefined : trimmed;
  }
  return value;
}

export const SELF_REGISTRATION_ALLOWED_ROLES = [
  'supervisor',
  'operator',
  'qc-inspector',
  'store-dispatch',
  'packing-staff',
] as const;

export type SelfRegistrationRole = (typeof SELF_REGISTRATION_ALLOWED_ROLES)[number];

export class LoginDto {
  @ApiProperty({ example: 'priya@stitchflow.com' })
  @Transform(({ value }) => (typeof value === 'string' ? value.trim().toLowerCase() : value))
  @IsEmail()
  email!: string;

  @ApiProperty({ minLength: 8 })
  @IsString()
  @MinLength(8)
  password!: string;
}

export class RegisterEmployeeDto {
  @ApiProperty({ example: 'EMP-1042', description: 'Unique employee identifier from roster' })
  @Transform(({ value }) => normalizeRequiredString(value))
  @IsString()
  @MinLength(2)
  @MaxLength(64)
  @Matches(/^\S(?:.*\S)?$/)
  employeeId!: string;

  @ApiProperty({ example: 'Karthik Rajan', description: 'Full name of applicant' })
  @Transform(({ value }) => normalizeRequiredString(value))
  @IsString()
  @MinLength(2)
  @MaxLength(160)
  @Matches(/\S/)
  name!: string;

  @ApiProperty({ example: 'karthik@stitchflow.com', description: 'Pre-enrolled employee email address' })
  @Transform(({ value }) => (typeof value === 'string' ? value.trim().toLowerCase() : value))
  @IsEmail()
  @MaxLength(254)
  email!: string;

  @ApiPropertyOptional({
    minLength: 8,
    maxLength: 128,
    nullable: true,
    description:
      'Optional legacy field accepted for mobile backward compatibility. Never persisted; secure password setup occurs after approval.',
  })
  @Transform(({ value }) => normalizeOptionalString(value))
  @IsOptional()
  @IsString()
  @MinLength(8)
  @MaxLength(128)
  password?: string | null;

  @ApiPropertyOptional({ nullable: true, description: 'Optional Organization UUID (validated against roster when supplied)' })
  @Transform(({ value }) => normalizeOptionalString(value))
  @IsOptional()
  @Matches(UUID_REGEX, { message: '$property must be a UUID' })
  organizationId?: string | null;

  @ApiPropertyOptional({ nullable: true, description: 'Optional Factory UUID (validated against roster when supplied)' })
  @Transform(({ value }) => normalizeOptionalString(value))
  @IsOptional()
  @Matches(UUID_REGEX, { message: '$property must be a UUID' })
  factoryId?: string | null;

  @ApiPropertyOptional({ example: 'ORG-STITCH-DEMO', nullable: true, description: 'Optional Organization code' })
  @Transform(({ value }) => normalizeOptionalString(value))
  @IsOptional()
  @IsString()
  @MinLength(2)
  @MaxLength(64)
  @Matches(/^\S(?:.*\S)?$/)
  organizationCode?: string | null;

  @ApiPropertyOptional({ example: 'FAC-TPR-1', nullable: true, description: 'Optional Factory code' })
  @Transform(({ value }) => normalizeOptionalString(value))
  @IsOptional()
  @IsString()
  @MinLength(2)
  @MaxLength(64)
  @Matches(/^\S(?:.*\S)?$/)
  factoryCode?: string | null;

  @ApiPropertyOptional({ nullable: true, description: 'Optional signed enrollment invite token provisioned by management' })
  @Transform(({ value }) => normalizeOptionalString(value))
  @IsOptional()
  @IsString()
  @MaxLength(2048)
  enrollmentToken?: string | null;

  @ApiPropertyOptional({ nullable: true, description: 'Optional contact phone number' })
  @Transform(({ value }) => normalizeOptionalString(value))
  @IsOptional()
  @IsString()
  @Matches(/^\+?[0-9][0-9 ()-]{5,23}$/)
  phone?: string | null;

  @ApiPropertyOptional({ nullable: true, description: 'Optional designation / shift summary' })
  @Transform(({ value }) => normalizeOptionalString(value))
  @IsOptional()
  @IsString()
  @MaxLength(120)
  designation?: string | null;

  // Client-supplied requestedRole is non-authoritative metadata only and strictly limited to floor roles.
  // Authoritative role is derived from employee_enrollment or selected by authorized superior at approval.
  @ApiPropertyOptional({ enum: SELF_REGISTRATION_ALLOWED_ROLES, nullable: true })
  @Transform(({ value }) => normalizeOptionalString(value))
  @IsOptional()
  @IsIn([...SELF_REGISTRATION_ALLOWED_ROLES])
  requestedRole?: SelfRegistrationRole | null;

  @ApiPropertyOptional({ nullable: true, description: 'Optional Unit UUID within factory' })
  @Transform(({ value }) => normalizeOptionalString(value))
  @IsOptional()
  @Matches(UUID_REGEX, { message: '$property must be a UUID' })
  unitId?: string | null;

  @ApiPropertyOptional({ nullable: true, description: 'Optional Department UUID within unit' })
  @Transform(({ value }) => normalizeOptionalString(value))
  @IsOptional()
  @Matches(UUID_REGEX, { message: '$property must be a UUID' })
  departmentId?: string | null;

  @ApiPropertyOptional({ nullable: true, description: 'Optional Production Line UUID within factory' })
  @Transform(({ value }) => normalizeOptionalString(value))
  @IsOptional()
  @Matches(UUID_REGEX, { message: '$property must be a UUID' })
  lineId?: string | null;

  @ApiPropertyOptional({ nullable: true, description: 'Optional Workstation UUID within line' })
  @Transform(({ value }) => normalizeOptionalString(value))
  @IsOptional()
  @Matches(UUID_REGEX, { message: '$property must be a UUID' })
  workstationId?: string | null;

  @ApiPropertyOptional({ nullable: true, description: 'Optional client idempotency key for safe retries' })
  @Transform(({ value }) => normalizeOptionalString(value))
  @IsOptional()
  @IsString()
  @MaxLength(128)
  idempotencyKey?: string | null;
}

export class RegistrationStatusLookupDto {
  @ApiProperty({ description: 'Account creation request UUID' })
  @Transform(({ value }) => normalizeRequiredString(value))
  @Matches(UUID_REGEX, { message: '$property must be a UUID' })
  requestId!: string;

  @ApiProperty({ description: 'Opaque status lookup token returned at submission' })
  @Transform(({ value }) => normalizeRequiredString(value))
  @IsString()
  @MinLength(16)
  @MaxLength(256)
  statusToken!: string;
}

export class RefreshTokenDto {
  @ApiProperty()
  @IsString()
  refreshToken!: string;
}

export class ForgotPasswordDto {
  @ApiProperty({ example: 'employee@stitchflow.com' })
  @Transform(({ value }) => (typeof value === 'string' ? value.trim().toLowerCase() : value))
  @IsEmail()
  email!: string;
}

export class ResendVerificationDto {
  @ApiProperty({ example: 'employee@stitchflow.com' })
  @Transform(({ value }) => (typeof value === 'string' ? value.trim().toLowerCase() : value))
  @IsEmail()
  email!: string;
}

export class CompletePasswordSetupDto {
  @ApiProperty({ description: 'Verified Supabase invite or recovery session access token' })
  @Transform(({ value }) => normalizeRequiredString(value))
  @IsString()
  @MinLength(16)
  @MaxLength(4096)
  accessToken!: string;

  @ApiProperty({ minLength: 8, maxLength: 128, description: 'New account password' })
  @IsString()
  @MinLength(8)
  @MaxLength(128)
  password!: string;
}

export class VerifyEmailTokenDto {
  @ApiProperty({ description: 'Supabase one-time token_hash from email deep link' })
  @Transform(({ value }) => normalizeRequiredString(value))
  @IsString()
  @MinLength(16)
  @MaxLength(512)
  tokenHash!: string;

  @ApiProperty({ enum: ['invite', 'recovery', 'signup', 'email'] })
  @IsIn(['invite', 'recovery', 'signup', 'email'])
  type!: 'invite' | 'recovery' | 'signup' | 'email';
}
