import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Transform, Type } from 'class-transformer';
import {
  ArrayMaxSize,
  ArrayMinSize,
  IsArray,
  IsBoolean,
  IsEmail,
  IsIn,
  IsInt,
  IsOptional,
  IsString,
  Matches,
  Max,
  MaxLength,
  Min,
  MinLength,
} from 'class-validator';
import { RoleCode } from '../../common/types/auth-user.type';

const UUID_REGEX = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function normalizeOptionalString(value: unknown): unknown {
  if (value === undefined || value === null) return undefined;
  if (typeof value === 'string') {
    const trimmed = value.trim();
    return trimmed === '' ? undefined : trimmed;
  }
  return value;
}

export const ACCOUNT_REQUEST_STATUSES = [
  'PENDING_APPROVAL',
  'APPROVED_PROVISIONING',
  'AWAITING_VERIFICATION',
  'ACTIVE',
  'REJECTED',
  'EXPIRED',
  'PROVISIONING_FAILED',
] as const;

export type AccountRequestStatus = (typeof ACCOUNT_REQUEST_STATUSES)[number];

export const ASSIGNABLE_NON_MD_ROLES = [
  'factory-manager',
  'supervisor',
  'operator',
  'qc-inspector',
  'store-dispatch',
  'packing-staff',
] as const;

export type AssignableNonMdRole = (typeof ASSIGNABLE_NON_MD_ROLES)[number];

export class ApproveEmployeeDto {
  @ApiProperty({ enum: ['active', 'rejected'] })
  @IsIn(['active', 'rejected'])
  decision!: 'active' | 'rejected';

  @ApiPropertyOptional({
    enum: ['md', 'factory-manager', 'supervisor', 'operator', 'qc-inspector', 'store-dispatch', 'packing-staff'],
  })
  @IsOptional()
  @IsIn(['md', 'factory-manager', 'supervisor', 'operator', 'qc-inspector', 'store-dispatch', 'packing-staff'])
  role?: RoleCode;

  @ApiPropertyOptional()
  @IsOptional()
  @Matches(UUID_REGEX, { message: '$property must be a UUID' })
  factoryId?: string;

  @ApiPropertyOptional({ type: [String] })
  @IsOptional()
  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(20)
  @Matches(UUID_REGEX, { each: true, message: '$property must contain UUIDs' })
  factoryIds?: string[];

  @ApiPropertyOptional()
  @IsOptional()
  @Matches(UUID_REGEX, { message: '$property must be a UUID' })
  lineId?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  reason?: string;
}

export class ListAccountRequestsQueryDto {
  @ApiPropertyOptional({ enum: ACCOUNT_REQUEST_STATUSES })
  @Transform(({ value }) => normalizeOptionalString(value))
  @IsOptional()
  @IsIn([...ACCOUNT_REQUEST_STATUSES])
  status?: AccountRequestStatus;

  @ApiPropertyOptional({ description: 'Filter by authorized Factory UUID' })
  @Transform(({ value }) => normalizeOptionalString(value))
  @IsOptional()
  @Matches(UUID_REGEX, { message: '$property must be a UUID' })
  factoryId?: string;

  @ApiPropertyOptional({ enum: ASSIGNABLE_NON_MD_ROLES })
  @Transform(({ value }) => normalizeOptionalString(value))
  @IsOptional()
  @IsIn([...ASSIGNABLE_NON_MD_ROLES])
  role?: AssignableNonMdRole;

  @ApiPropertyOptional({ description: 'Search by employee ID, name, or email' })
  @Transform(({ value }) => normalizeOptionalString(value))
  @IsOptional()
  @IsString()
  @MaxLength(80)
  search?: string;

  @ApiPropertyOptional({ default: 1, minimum: 1 })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  page?: number;

  @ApiPropertyOptional({ default: 25, minimum: 1, maximum: 100 })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(100)
  limit?: number;
}

export class ApproveAccountRequestDto {
  @ApiPropertyOptional({
    enum: ['md', 'factory-manager', 'supervisor', 'operator', 'qc-inspector', 'store-dispatch', 'packing-staff'],
    description: 'Target application role (derived from trusted enrollment if omitted; md is rejected)',
  })
  @Transform(({ value }) => normalizeOptionalString(value))
  @IsOptional()
  @IsIn(['md', 'factory-manager', 'supervisor', 'operator', 'qc-inspector', 'store-dispatch', 'packing-staff'])
  role?: RoleCode;

  @ApiPropertyOptional({ description: 'Primary Factory UUID (must be within resolved factory/portfolio scope)' })
  @Transform(({ value }) => normalizeOptionalString(value))
  @IsOptional()
  @Matches(UUID_REGEX, { message: '$property must be a UUID' })
  factoryId?: string;

  @ApiPropertyOptional({ type: [String], description: 'Multi-factory UUIDs (only allowed for factory-manager approved by owning MD)' })
  @IsOptional()
  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(20)
  @Matches(UUID_REGEX, { each: true, message: '$property must contain UUIDs' })
  factoryIds?: string[];

  @ApiPropertyOptional()
  @Transform(({ value }) => normalizeOptionalString(value))
  @IsOptional()
  @Matches(UUID_REGEX, { message: '$property must be a UUID' })
  unitId?: string;

  @ApiPropertyOptional()
  @Transform(({ value }) => normalizeOptionalString(value))
  @IsOptional()
  @Matches(UUID_REGEX, { message: '$property must be a UUID' })
  departmentId?: string;

  @ApiPropertyOptional()
  @Transform(({ value }) => normalizeOptionalString(value))
  @IsOptional()
  @Matches(UUID_REGEX, { message: '$property must be a UUID' })
  lineId?: string;

  @ApiPropertyOptional()
  @Transform(({ value }) => normalizeOptionalString(value))
  @IsOptional()
  @Matches(UUID_REGEX, { message: '$property must be a UUID' })
  workstationId?: string;

  @ApiPropertyOptional()
  @Transform(({ value }) => normalizeOptionalString(value))
  @IsOptional()
  @IsString()
  @MaxLength(500)
  reason?: string;
}

export class RejectAccountRequestDto {
  @ApiProperty({ minLength: 3, maxLength: 500, description: 'Clear audit reason for rejecting the registration request' })
  @Transform(({ value }) => (typeof value === 'string' ? value.trim() : value))
  @IsString()
  @MinLength(3)
  @MaxLength(500)
  reason!: string;

  @ApiPropertyOptional({ default: true, description: 'Whether controlled resubmission is permitted for this employee' })
  @IsOptional()
  @IsBoolean()
  resubmissionAllowed?: boolean;
}

export class UpdateUserFactoriesDto {
  @ApiProperty({ type: [String] })
  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(20)
  @Matches(UUID_REGEX, { each: true, message: '$property must contain UUIDs' })
  factoryIds!: string[];

  @ApiPropertyOptional()
  @IsOptional()
  @Matches(UUID_REGEX, { message: '$property must be a UUID' })
  primaryFactoryId?: string;
}

export class UpdateAccountStatusDto {
  @ApiProperty({ enum: ['active', 'suspended'] })
  @IsIn(['active', 'suspended'])
  status!: 'active' | 'suspended';

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  reason?: string;
}

export class ProvisionRosterDto {
  @ApiProperty()
  @IsString()
  @MinLength(2)
  @MaxLength(64)
  @Matches(/^\S(?:.*\S)?$/)
  employeeId!: string;

  @ApiProperty()
  @IsEmail()
  email!: string;

  @ApiProperty()
  @Matches(UUID_REGEX, { message: '$property must be a UUID' })
  factoryId!: string;

  @ApiPropertyOptional({ enum: ASSIGNABLE_NON_MD_ROLES })
  @Transform(({ value }) => normalizeOptionalString(value))
  @IsOptional()
  @IsIn([...ASSIGNABLE_NON_MD_ROLES])
  intendedRole?: AssignableNonMdRole;

  @ApiPropertyOptional()
  @Transform(({ value }) => normalizeOptionalString(value))
  @IsOptional()
  @Matches(UUID_REGEX, { message: '$property must be a UUID' })
  reportingSupervisorId?: string;

  @ApiPropertyOptional()
  @Transform(({ value }) => normalizeOptionalString(value))
  @IsOptional()
  @Matches(UUID_REGEX, { message: '$property must be a UUID' })
  unitId?: string;

  @ApiPropertyOptional()
  @Transform(({ value }) => normalizeOptionalString(value))
  @IsOptional()
  @Matches(UUID_REGEX, { message: '$property must be a UUID' })
  departmentId?: string;

  @ApiPropertyOptional()
  @Transform(({ value }) => normalizeOptionalString(value))
  @IsOptional()
  @Matches(UUID_REGEX, { message: '$property must be a UUID' })
  lineId?: string;

  @ApiPropertyOptional()
  @Transform(({ value }) => normalizeOptionalString(value))
  @IsOptional()
  @Matches(UUID_REGEX, { message: '$property must be a UUID' })
  workstationId?: string;
}

export class UpdateRosterStatusDto {
  @ApiProperty()
  @IsBoolean()
  isActive!: boolean;
}

export class RevokeEnrollmentInviteDto {
  @ApiProperty()
  @IsString()
  @MinLength(16)
  @MaxLength(2048)
  inviteToken!: string;
}

export class DirectInviteEmployeeDto {
  @ApiProperty({ example: 'EMP-1055' })
  @Transform(({ value }) => (typeof value === 'string' ? value.trim().toUpperCase() : value))
  @IsString()
  @MinLength(2)
  @MaxLength(64)
  @Matches(/^\S(?:.*\S)?$/)
  employeeId!: string;

  @ApiProperty({ example: 'Anitha Raj' })
  @Transform(({ value }) => (typeof value === 'string' ? value.trim() : value))
  @IsString()
  @MinLength(2)
  @MaxLength(160)
  fullName!: string;

  @ApiProperty({ example: 'anitha@stitchflow.com' })
  @Transform(({ value }) => (typeof value === 'string' ? value.trim().toLowerCase() : value))
  @IsEmail()
  @MaxLength(254)
  email!: string;

  @ApiProperty()
  @Matches(UUID_REGEX, { message: '$property must be a UUID' })
  factoryId!: string;

  @ApiPropertyOptional({ type: [String] })
  @IsOptional()
  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(20)
  @Matches(UUID_REGEX, { each: true, message: '$property must contain UUIDs' })
  factoryIds?: string[];

  @ApiProperty({ enum: ASSIGNABLE_NON_MD_ROLES })
  @IsIn([...ASSIGNABLE_NON_MD_ROLES])
  role!: AssignableNonMdRole;

  @ApiPropertyOptional()
  @Transform(({ value }) => normalizeOptionalString(value))
  @IsOptional()
  @IsString()
  @MaxLength(40)
  phone?: string;

  @ApiPropertyOptional()
  @Transform(({ value }) => normalizeOptionalString(value))
  @IsOptional()
  @IsString()
  @MaxLength(80)
  designation?: string;
}

export class RevokeAccountRequestDto {
  @ApiPropertyOptional({ maxLength: 500 })
  @Transform(({ value }) => normalizeOptionalString(value))
  @IsOptional()
  @IsString()
  @MaxLength(500)
  reason?: string;
}

export class CheckReRegistrationEligibilityQueryDto {
  @ApiPropertyOptional()
  @Transform(({ value }) => normalizeOptionalString(value))
  @IsOptional()
  @IsString()
  @MaxLength(64)
  employeeId?: string;

  @ApiPropertyOptional()
  @Transform(({ value }) => normalizeOptionalString(value))
  @IsOptional()
  @IsEmail()
  email?: string;

  @ApiPropertyOptional()
  @Transform(({ value }) => normalizeOptionalString(value))
  @IsOptional()
  @Matches(UUID_REGEX, { message: '$property must be a UUID' })
  factoryId?: string;
}

export class CloseEmployeeAccountDto {
  @ApiPropertyOptional({ maxLength: 500 })
  @Transform(({ value }) => normalizeOptionalString(value))
  @IsOptional()
  @IsString()
  @MaxLength(500)
  reason?: string;
}
