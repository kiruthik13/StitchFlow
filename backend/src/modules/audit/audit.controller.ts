import { BadRequestException, Controller, ForbiddenException, Get, Query, UseGuards } from '@nestjs/common';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import { CurrentUser, RequirePermissions } from '../../common/decorators/auth.decorators';
import { FactoryScopeGuard } from '../../common/guards/factory-scope.guard';
import { AuthenticatedUser } from '../../common/types/auth-user.type';
import { AuditService } from './audit.service';

@ApiTags('Audit')
@ApiBearerAuth()
@Controller('audit')
@UseGuards(FactoryScopeGuard)
export class AuditController {
  constructor(private readonly auditService: AuditService) {}

  @Get()
  @RequirePermissions('CAN_VIEW_EXECUTIVE_REPORTS')
  async listAuditLogs(
    @CurrentUser() user: AuthenticatedUser,
    @Query('factoryId') factoryId?: string,
    @Query('limit') limit?: string,
  ) {
    if (user.assignedFactoryIds.length === 0) {
      throw new ForbiddenException('A factory assignment is required to view audit logs');
    }
    let parsedLimit = 50;
    if (limit !== undefined && limit.trim() !== '') {
      if (!/^\d+$/.test(limit.trim())) {
        throw new BadRequestException('limit must be an integer between 1 and 200');
      }
      parsedLimit = Number(limit.trim());
      if (parsedLimit < 1 || parsedLimit > 200) {
        throw new BadRequestException('limit must be between 1 and 200');
      }
    }
    const allowedFactoryIds = factoryId ? [factoryId] : user.assignedFactoryIds;
    return this.auditService.list(
      user.organizationId,
      allowedFactoryIds,
      parsedLimit,
      user.id,
    );
  }
}
