import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import {
  ArrayMaxSize,
  ArrayMinSize,
  IsArray,
  IsBoolean,
  IsEmail,
  IsIn,
  IsOptional,
  IsString,
  Matches,
  MaxLength,
  MinLength,
} from 'class-validator';
import { RoleCode } from '../../common/types/auth-user.type';

const UUID_REGEX = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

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
  @Matches(/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i, { message: '$property must be a UUID' })
  factoryId!: string;
}

export class UpdateRosterStatusDto {
  @ApiProperty()
  @IsBoolean()
  isActive!: boolean;
}
