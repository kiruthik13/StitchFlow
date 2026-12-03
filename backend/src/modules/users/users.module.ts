import { Module } from '@nestjs/common';
import { UsersController } from './users.controller';
import { UsersService } from './users.service';
import { MdGovernanceController } from './md-governance.controller';
import { MdGovernanceService } from './md-governance.service';
import { PlatformAdminGuard } from '../../common/guards/platform-admin.guard';

@Module({
  controllers: [UsersController, MdGovernanceController],
  providers: [UsersService, MdGovernanceService, PlatformAdminGuard],
  exports: [MdGovernanceService],
})
export class UsersModule {}
