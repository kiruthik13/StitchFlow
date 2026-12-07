import { Body, Controller, Get, Optional, Param, ParseUUIDPipe, Patch, Post, Query, UseGuards } from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { CurrentUser, RequireAnyPermissions, RequirePermissions } from '../../common/decorators/auth.decorators';
import { FactoryScopeGuard } from '../../common/guards/factory-scope.guard';
import { AuthenticatedUser } from '../../common/types/auth-user.type';
import { AccountRequestsService } from './account-requests.service';
import {
  ApproveAccountRequestDto,
  ApproveEmployeeDto,
  ListAccountRequestsQueryDto,
  ProvisionRosterDto,
  RejectAccountRequestDto,
  RevokeEnrollmentInviteDto,
  UpdateAccountStatusDto,
  UpdateRosterStatusDto,
  UpdateUserFactoriesDto,
} from './users.dto';
import { UsersService } from './users.service';

@ApiTags('Users')
@ApiBearerAuth()
@Controller('users')
@UseGuards(FactoryScopeGuard)
export class UsersController {
  constructor(
    private readonly usersService: UsersService,
    @Optional() private readonly accountRequestsService?: AccountRequestsService,
  ) {}

  @Get()
  @RequirePermissions('CAN_MANAGE_USERS')
  list(@CurrentUser() user: AuthenticatedUser) {
    return this.usersService.listUsers(user);
  }

  @Get('roster')
  @RequirePermissions('CAN_MANAGE_USERS')
  listRoster(@CurrentUser() user: AuthenticatedUser, @Query('factoryId') factoryId?: string) {
    return this.usersService.listRoster(user, factoryId);
  }

  @Post('roster')
  @RequirePermissions('CAN_MANAGE_USERS')
  provisionRoster(@CurrentUser() user: AuthenticatedUser, @Body() dto: ProvisionRosterDto) {
    return this.usersService.provisionRoster(user, dto);
  }

  @Patch('roster/:employeeId')
  @RequirePermissions('CAN_MANAGE_USERS')
  updateRosterStatus(
    @CurrentUser() user: AuthenticatedUser,
    @Param('employeeId') employeeId: string,
    @Body() dto: UpdateRosterStatusDto,
  ) {
    return this.usersService.updateRosterStatus(user, employeeId, dto);
  }

  @Post('roster/revoke-invite')
  @RequirePermissions('CAN_MANAGE_USERS')
  @ApiOperation({ summary: 'Revoke an issued signed employee enrollment invitation token' })
  revokeEnrollmentInvite(@CurrentUser() user: AuthenticatedUser, @Body() dto: RevokeEnrollmentInviteDto) {
    return this.usersService.revokeEnrollmentInvite(user, dto);
  }

  @Get('registration-requests')
  @RequireAnyPermissions('CAN_APPROVE_SUBORDINATE_ACCOUNTS', 'CAN_MANAGE_USERS')
  @ApiOperation({ summary: 'List paginated pending/historical account creation requests within authorized superior scope' })
  listRegistrationRequests(
    @CurrentUser() user: AuthenticatedUser,
    @Query() query: ListAccountRequestsQueryDto,
  ) {
    return this.accountRequestsService!.listRequests(user, query);
  }

  @Get('registration-requests/pending-count')
  @RequireAnyPermissions('CAN_APPROVE_SUBORDINATE_ACCOUNTS', 'CAN_MANAGE_USERS')
  @ApiOperation({ summary: 'Count pending account creation requests within authorized superior scope' })
  getPendingRegistrationCount(
    @CurrentUser() user: AuthenticatedUser,
    @Query('factoryId') factoryId?: string,
  ) {
    return this.accountRequestsService!.getPendingCount(user, factoryId);
  }

  @Get('registration-requests/:id')
  @RequireAnyPermissions('CAN_APPROVE_SUBORDINATE_ACCOUNTS', 'CAN_MANAGE_USERS')
  @ApiOperation({ summary: 'Retrieve details of a scoped account creation request' })
  getRegistrationRequest(
    @CurrentUser() user: AuthenticatedUser,
    @Param('id', ParseUUIDPipe) id: string,
  ) {
    return this.accountRequestsService!.getRequestDetails(user, id);
  }

  @Get('registration-requests/:id/status')
  @RequireAnyPermissions('CAN_APPROVE_SUBORDINATE_ACCOUNTS', 'CAN_MANAGE_USERS')
  @ApiOperation({ summary: 'Retrieve authorized account creation request lifecycle status' })
  getRegistrationRequestStatus(
    @CurrentUser() user: AuthenticatedUser,
    @Param('id', ParseUUIDPipe) id: string,
  ) {
    return this.accountRequestsService!.getRequestStatusForActor(user, id);
  }

  @Post('registration-requests/:id/approve')
  @RequireAnyPermissions('CAN_APPROVE_SUBORDINATE_ACCOUNTS', 'CAN_MANAGE_USERS')
  @ApiOperation({ summary: 'Approve subordinate registration request and provision Supabase Auth + profile idempotently' })
  approveRegistrationRequest(
    @CurrentUser() user: AuthenticatedUser,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: ApproveAccountRequestDto,
  ) {
    return this.accountRequestsService!.approveRequest(user, id, dto);
  }

  @Post('registration-requests/:id/reject')
  @RequireAnyPermissions('CAN_APPROVE_SUBORDINATE_ACCOUNTS', 'CAN_MANAGE_USERS')
  @ApiOperation({ summary: 'Reject subordinate registration request without creating Auth or profile records' })
  rejectRegistrationRequest(
    @CurrentUser() user: AuthenticatedUser,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: RejectAccountRequestDto,
  ) {
    return this.accountRequestsService!.rejectRequest(user, id, dto);
  }

  @Post('registration-requests/:id/retry-provisioning')
  @RequireAnyPermissions('CAN_APPROVE_SUBORDINATE_ACCOUNTS', 'CAN_MANAGE_USERS')
  @ApiOperation({ summary: 'Safely retry failed Auth/database provisioning for an approved request' })
  retryRegistrationProvisioning(
    @CurrentUser() user: AuthenticatedUser,
    @Param('id', ParseUUIDPipe) id: string,
  ) {
    return this.accountRequestsService!.retryProvisioning(user, id);
  }

  @Post('registration-requests/:id/resend-setup')
  @RequireAnyPermissions('CAN_APPROVE_SUBORDINATE_ACCOUNTS', 'CAN_MANAGE_USERS')
  @ApiOperation({ summary: 'Resend verification & password setup email for an approved awaiting-verification request' })
  resendRegistrationSetup(
    @CurrentUser() user: AuthenticatedUser,
    @Param('id', ParseUUIDPipe) id: string,
  ) {
    return this.accountRequestsService!.resendSetupInstructions(user, id);
  }

  @Patch(':id/approval')
  @RequirePermissions('CAN_MANAGE_USERS')
  approve(
    @CurrentUser() user: AuthenticatedUser,
    @Param('id') id: string,
    @Body() dto: ApproveEmployeeDto,
  ) {
    return this.usersService.approveEmployee(user, id, dto);
  }

  @Patch(':id/status')
  @RequirePermissions('CAN_MANAGE_USERS')
  updateStatus(
    @CurrentUser() user: AuthenticatedUser,
    @Param('id') id: string,
    @Body() dto: UpdateAccountStatusDto,
  ) {
    return this.usersService.updateStatus(user, id, dto);
  }

  @Patch(':id/factories')
  @RequirePermissions('CAN_MANAGE_USERS')
  updateFactories(
    @CurrentUser() user: AuthenticatedUser,
    @Param('id') id: string,
    @Body() dto: UpdateUserFactoriesDto,
  ) {
    return this.usersService.updateUserFactories(user, id, dto);
  }
}
