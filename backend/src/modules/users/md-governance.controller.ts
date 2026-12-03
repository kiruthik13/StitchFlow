import { Body, Controller, Param, ParseUUIDPipe, Patch, Post, UseGuards } from '@nestjs/common';
import { ApiHeader, ApiTags } from '@nestjs/swagger';
import {
  ArrayMaxSize,
  ArrayMinSize,
  IsArray,
  IsEmail,
  IsIn,
  IsOptional,
  IsString,
  Matches,
  MaxLength,
  MinLength,
} from 'class-validator';
import { Public } from '../../common/decorators/auth.decorators';
import { PlatformAdminGuard } from '../../common/guards/platform-admin.guard';
import { MdGovernanceService } from './md-governance.service';

const UUID_REGEX = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export class EnrollMdDto {
  @Matches(UUID_REGEX) organizationId!: string;
  @IsString() @MinLength(2) @MaxLength(64) employeeId!: string;
  @IsString() @MinLength(2) @MaxLength(120) name!: string;
  @IsEmail() email!: string;
  @IsString() @MinLength(8) @MaxLength(128) password!: string;

  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(20)
  @Matches(UUID_REGEX, { each: true })
  factoryIds!: string[];

  @IsOptional() @Matches(UUID_REGEX) primaryFactoryId?: string;
  @IsOptional() @IsString() phone?: string;
  @IsOptional() @IsString() designation?: string;
}

export class AssignMdFactoriesDto {
  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(20)
  @Matches(UUID_REGEX, { each: true })
  factoryIds!: string[];

  @IsOptional() @Matches(UUID_REGEX) primaryFactoryId?: string;
}

export class SetMdStatusDto {
  @IsIn(['active', 'suspended'])
  status!: 'active' | 'suspended';

  @IsOptional() @IsString() reason?: string;
}

export class TransferMdOwnershipDto {
  @Matches(UUID_REGEX) fromMdId!: string;
  @Matches(UUID_REGEX) toMdId!: string;

  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(20)
  @Matches(UUID_REGEX, { each: true })
  factoryIds!: string[];

  @IsOptional() @IsString() reason?: string;
}

@ApiTags('Platform MD Governance')
@ApiHeader({ name: 'X-Platform-Admin-Key', required: true })
@Public()
@UseGuards(PlatformAdminGuard)
@Controller('governance/mds')
export class MdGovernanceController {
  constructor(private readonly mdGovernance: MdGovernanceService) {}

  @Post('enroll')
  enroll(@Body() dto: EnrollMdDto) {
    return this.mdGovernance.enrollMd(dto);
  }

  @Patch(':id/activate')
  activate(@Param('id', ParseUUIDPipe) id: string) {
    return this.mdGovernance.activateMd(id);
  }

  @Patch(':id/factories')
  assignFactories(@Param('id', ParseUUIDPipe) id: string, @Body() dto: AssignMdFactoriesDto) {
    return this.mdGovernance.addFactoriesToMd(id, dto);
  }

  @Patch(':id/status')
  setStatus(@Param('id', ParseUUIDPipe) id: string, @Body() dto: SetMdStatusDto) {
    return this.mdGovernance.setMdStatus(id, dto.status, dto.reason);
  }

  @Post('transfer-ownership')
  transferOwnership(@Body() dto: TransferMdOwnershipDto) {
    return this.mdGovernance.transferFactoryOwnership(dto);
  }
}
