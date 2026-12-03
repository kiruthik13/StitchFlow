import { ConflictException, ExecutionContext, ForbiddenException, NotFoundException, ServiceUnavailableException } from '@nestjs/common';
import { FactoryScopeGuard } from '../src/common/guards/factory-scope.guard';
import { PlatformAdminGuard } from '../src/common/guards/platform-admin.guard';
import { AuthenticatedUser } from '../src/common/types/auth-user.type';
import { DatabaseService } from '../src/database/database.service';
import { AuditController } from '../src/modules/audit/audit.controller';
import { AuditService } from '../src/modules/audit/audit.service';
import { FactoriesController } from '../src/modules/factories/factories.controller';
import { CutStockService } from '../src/modules/inventory/cut-stock.service';
import { RawMaterialsService } from '../src/modules/inventory/raw-materials';
import { jobScopeParams } from '../src/modules/jobs/jobs.service';
import { RecipientResolverService } from '../src/modules/notifications/recipient-resolver.service';
import { Phase11OptimizationService } from '../src/modules/planning/phase11-optimization.service';
import { RedisService } from '../src/modules/redis/redis.service';
import { MdGovernanceService } from '../src/modules/users/md-governance.service';
import { UsersService } from '../src/modules/users/users.service';

const ORG_ID = '11111111-1111-4111-8111-111111111111';
const FAC_1 = '22222222-2222-4222-8222-222222222201';
const FAC_2 = '22222222-2222-4222-8222-222222222202';
const FAC_3 = '22222222-2222-4222-8222-222222222203';
const FAC_4 = '22222222-2222-4222-8222-222222222204';

const mdOne: AuthenticatedUser = {
  id: '00000000-0000-4000-8000-000000000101',
  email: 'md1@stitchflow.test',
  employeeId: 'EMP-MD01',
  name: 'MD One',
  role: 'md',
  accountStatus: 'active',
  organizationId: ORG_ID,
  assignedFactoryIds: [FAC_1, FAC_2],
  primaryFactoryId: FAC_1,
  permissions: ['CAN_MANAGE_USERS', 'CAN_VIEW_EXECUTIVE_REPORTS', 'CAN_VIEW_FINANCIAL_SAM'],
};

const mdTwo: AuthenticatedUser = {
  id: '00000000-0000-4000-8000-000000000102',
  email: 'md2@stitchflow.test',
  employeeId: 'EMP-MD02',
  name: 'MD Two',
  role: 'md',
  accountStatus: 'active',
  organizationId: ORG_ID,
  assignedFactoryIds: [FAC_3, FAC_4],
  primaryFactoryId: FAC_3,
  permissions: ['CAN_MANAGE_USERS', 'CAN_VIEW_EXECUTIVE_REPORTS', 'CAN_VIEW_FINANCIAL_SAM'],
};

function mockCtx(user: AuthenticatedUser, reqOverrides: Record<string, any> = {}): ExecutionContext {
  const req = {
    user,
    params: {},
    query: {},
    body: {},
    baseUrl: '/api/v1',
    originalUrl: '/api/v1',
    path: '/api/v1',
    ...reqOverrides,
  };
  return {
    switchToHttp: () => ({ getRequest: () => req }),
  } as unknown as ExecutionContext;
}

describe('Multi-MD & Multi-Factory Portfolio Isolation', () => {
  it('enforces FactoryScopeGuard boundaries between MD-1 ([F1, F2]) and MD-2 ([F3, F4])', () => {
    const guard = new FactoryScopeGuard();

    expect(guard.canActivate(mockCtx(mdOne, { baseUrl: '/api/v1/factories', params: { id: FAC_1 } }))).toBe(true);
    expect(guard.canActivate(mockCtx(mdOne, { query: { factoryId: FAC_2 } }))).toBe(true);
    expect(guard.canActivate(mockCtx(mdTwo, { baseUrl: '/api/v1/factories', params: { id: FAC_3 } }))).toBe(true);

    // Cross-MD access must throw ForbiddenException across params, query, body, factoryIds array, and parameter pollution
    expect(() => guard.canActivate(mockCtx(mdOne, { baseUrl: '/api/v1/factories', params: { id: FAC_3 } }))).toThrow(ForbiddenException);
    expect(() => guard.canActivate(mockCtx(mdOne, { query: { factoryId: FAC_4 } }))).toThrow(ForbiddenException);
    expect(() => guard.canActivate(mockCtx(mdOne, { query: { factoryId: [FAC_1, FAC_3] } }))).toThrow(ForbiddenException);
    expect(() => guard.canActivate(mockCtx(mdTwo, { body: { factoryId: FAC_1 } }))).toThrow(ForbiddenException);
    expect(() => guard.canActivate(mockCtx(mdOne, { body: { factoryIds: [FAC_1, FAC_3] } }))).toThrow(ForbiddenException);
    expect(() =>
      guard.canActivate(mockCtx(mdOne, { baseUrl: '/api/v1/factories', params: { id: FAC_1 }, query: { factoryId: FAC_3 } })),
    ).toThrow(ForbiddenException);
  });

  it('never enables org-wide bypass in jobScopeParams or FactoriesController', async () => {
    expect(jobScopeParams(mdOne)).toEqual([ORG_ID, false, mdOne.id]);
    expect(jobScopeParams(mdTwo)).toEqual([ORG_ID, false, mdTwo.id]);

    const query = jest.fn().mockResolvedValue({ rows: [] });
    const fc = new FactoriesController({ query } as unknown as DatabaseService);
    await fc.list(mdOne);
    expect(query).toHaveBeenCalledTimes(1);
    expect(query.mock.calls[0][1]).toEqual([ORG_ID, [FAC_1, FAC_2], mdOne.id]);
    expect(String(query.mock.calls[0][0])).toContain('JOIN public.user_assignments ua_viewer');
  });

  it('scopes AuditController and AuditService strictly to actor assignedFactoryIds and live assignments', async () => {
    const query = jest.fn().mockResolvedValue({ rows: [] });
    const auditSvc = new AuditService({ query } as unknown as DatabaseService);
    const controller = new AuditController(auditSvc);

    await controller.listAuditLogs(mdOne, undefined, '25');
    expect(query).toHaveBeenCalledTimes(1);
    expect(query.mock.calls[0][1]).toEqual([ORG_ID, [FAC_1, FAC_2], 25, mdOne.id]);
    expect(String(query.mock.calls[0][0])).toContain('JOIN public.user_assignments ua');

    await expect(controller.listAuditLogs({ ...mdOne, assignedFactoryIds: [] })).rejects.toThrow(ForbiddenException);
  });

  it('prevents MD-1 from viewing roster, provisioning, approving, or assigning factories belonging to MD-2', async () => {
    const query = jest.fn().mockResolvedValue({ rows: [], rowCount: 0 });
    const clientQuery = jest.fn().mockResolvedValue({
      rows: [
        {
          id: 'target-u1',
          email: 'u@test.local',
          account_status: 'pending',
          role_code: 'factory-manager',
          factory_id: FAC_1,
          primary_factory_id: FAC_1,
          assigned_factory_id: FAC_1,
        },
      ],
      rowCount: 1,
    });
    const db = {
      query,
      withTransaction: async (fn: any) => fn({ query: clientQuery }),
      getSupabaseAdmin: () => ({
        auth: { admin: { getUserById: jest.fn().mockResolvedValue({ data: { user: { email_confirmed_at: '2026-12-01T00:00:00Z', email: 'u@test.local' } }, error: null }) } },
      }),
    } as unknown as DatabaseService;
    const redis = { invalidateUserAuthCache: jest.fn() } as unknown as RedisService;
    const audit = { record: jest.fn() } as unknown as AuditService;
    const users = new UsersService(db, redis, audit);

    // 1. Cross-MD roster query blocked
    await expect(users.listRoster(mdOne, FAC_3)).rejects.toThrow(ForbiddenException);

    // 2. Own-portfolio roster filters strictly by actor.assignedFactoryIds and live assignments
    await users.listRoster(mdOne);
    expect(query.mock.calls[0][1]).toEqual([ORG_ID, [FAC_1, FAC_2], null, mdOne.id]);

    // 2b. Ordinary MDs cannot promote anyone to peer 'md' role or assign multiple factories to single-factory roles
    await expect(
      users.approveEmployee(mdOne, 'target-u1', {
        decision: 'active',
        role: 'md',
        factoryId: FAC_1,
      }),
    ).rejects.toThrow(ForbiddenException);

    await expect(
      users.approveEmployee(mdOne, 'target-u1', {
        decision: 'active',
        role: 'operator',
        factoryIds: [FAC_1, FAC_2],
      }),
    ).rejects.toThrow(ForbiddenException);

    const singleRoleClient = jest.fn()
      .mockResolvedValueOnce({ rows: [] }) // lockTargetScopeFactories
      .mockResolvedValueOnce({ rows: [{ role_code: 'operator', account_status: 'active' }] });
    await expect(
      new UsersService(
        { withTransaction: async (fn: any) => fn({ query: singleRoleClient }) } as unknown as DatabaseService,
        redis,
        audit,
      ).updateUserFactories(mdOne, 'target-op1', { factoryIds: [FAC_1, FAC_2] }),
    ).rejects.toThrow(ForbiddenException);

    // 2c. provisionRoster rejects out-of-scope factory with ForbiddenException BEFORE duplicate check
    await expect(
      users.provisionRoster(mdOne, { employeeId: 'EMP-OTHER', email: 'other@stitchflow.test', factoryId: FAC_3 }),
    ).rejects.toThrow(ForbiddenException);

    // 3. Cross-MD factory assignment on approve & updateUserFactories blocked immediately
    await expect(
      users.approveEmployee(mdOne, 'target-u1', {
        decision: 'active',
        role: 'factory-manager',
        factoryId: FAC_1,
        factoryIds: [FAC_1, FAC_3],
      }),
    ).rejects.toThrow(ForbiddenException);

    await expect(
      users.updateUserFactories(mdOne, 'target-fm1', { factoryIds: [FAC_1, FAC_3] }),
    ).rejects.toThrow(ForbiddenException);

    // 4. Multi-factory assignment within MD-1's own portfolio ([FAC_1, FAC_2]) succeeds
    const okClientQuery = jest.fn()
      .mockResolvedValueOnce({ rows: [] }) // lockTargetScopeFactories
      .mockResolvedValueOnce({ rows: [{ role_code: 'factory-manager', account_status: 'active' }] }) // target lock
      .mockResolvedValueOnce({ rowCount: 2, rows: [{ id: FAC_1 }, { id: FAC_2 }] }) // valid factories
      .mockResolvedValue({ rows: [], rowCount: 1 });
    const okUsers = new UsersService(
      { withTransaction: async (fn: any) => fn({ query: okClientQuery }) } as unknown as DatabaseService,
      redis,
      audit,
    );
    const updated = await okUsers.updateUserFactories(mdOne, 'target-fm1', {
      factoryIds: [FAC_1, FAC_2],
      primaryFactoryId: FAC_1,
    });
    expect(updated.factoryIds).toEqual([FAC_1, FAC_2]);
    expect(redis.invalidateUserAuthCache).toHaveBeenCalledWith('target-fm1');
  });

  it('delivers factory alerts only to MDs assigned to that factory in RecipientResolverService', async () => {
    const query = jest.fn().mockResolvedValue({ rows: [{ id: mdOne.id }] });
    const resolver = new RecipientResolverService({
      isDatabaseConfigured: () => true,
      query,
    } as unknown as DatabaseService);

    const recipients = await resolver.resolveRecipients({
      id: 'evt-1',
      organization_id: ORG_ID,
      factory_id: FAC_1,
      event_type: 'BOTTLENECK_CRITICAL',
      actor_user_id: null,
      entity_type: 'job',
      entity_id: 'job-1',
      job_id: null,
      bundle_id: null,
      production_line_id: null,
      event_payload: {},
    });

    expect(recipients.length).toBeGreaterThan(0);
    // All SQL calls for BOTTLENECK_CRITICAL pass FAC_1 (never null) and never contain p.role_code = 'md' bypass
    for (const call of query.mock.calls) {
      expect(call[1][2]).toBe(FAC_1);
      expect(String(call[0])).not.toContain("p.role_code = 'md'");
    }
  });

  it('scopes RawMaterialsService destinations to shared-MD portfolio and aggregates multi-factory MD digest without clamping to primaryFactoryId', async () => {
    const rawQuery = jest.fn().mockResolvedValueOnce({ rows: [] });
    const raw = new RawMaterialsService(
      { query: rawQuery } as unknown as DatabaseService,
      { record: jest.fn() } as unknown as AuditService,
    );
    await raw.destinations(mdOne, { factoryId: FAC_1 });
    expect(String(rawQuery.mock.calls[0][0])).toContain("pm.role_code = 'md'");
    expect(rawQuery.mock.calls[0][1][0]).toBe(ORG_ID);
    expect(rawQuery.mock.calls[0][1][1]).toBe(false);

    const p11Query = jest.fn().mockResolvedValueOnce({
      rows: [{ activeJobs: '2', completedJobs: '1', overdueJobs: '0', inspected: '100', passed: '90', rework: '5', rejected: '5', held: '0', released: '90', packed: '40', dispatched: '20', openIssues: '0' }],
    });
    const p11 = new Phase11OptimizationService(
      { query: p11Query } as unknown as DatabaseService,
      { record: jest.fn() } as unknown as AuditService,
    );
    const digest = await p11.getDailyDigest(mdOne);
    expect(digest.scope).toBe('assigned_factories');
    expect(digest.factoryId).toBeNull();
    expect(p11Query.mock.calls[0][1]).toEqual([ORG_ID, false, mdOne.id, null]);
  });

  it('prevents CutStockService.setLocationActive cross-MD oracle, enforces PlatformAdminGuard, and blocks null-factory broadcasts', async () => {
    // 1. CutStockService.setLocationActive scopes/locks BEFORE checking stock/handovers
    const csClientQuery = jest.fn().mockResolvedValueOnce({ rows: [] });
    const cutStock = new CutStockService(
      { withTransaction: async (fn: any) => fn({ query: csClientQuery }) } as unknown as DatabaseService,
      { record: jest.fn() } as unknown as AuditService,
    );
    await expect(cutStock.setLocationActive(mdOne, 'loc-md2', FAC_1, false)).rejects.toThrow(NotFoundException);
    expect(csClientQuery).toHaveBeenCalledTimes(1);

    // 2. PlatformAdminGuard remains disabled unless BOTH PLATFORM_GOVERNANCE_HTTP_ENABLED=true and PLATFORM_ADMIN_KEY are configured,
    // and blocks ordinary user Bearer sessions and invalid keys.
    const oldKey = process.env.PLATFORM_ADMIN_KEY;
    const oldEnabled = process.env.PLATFORM_GOVERNANCE_HTTP_ENABLED;
    try {
      delete process.env.PLATFORM_GOVERNANCE_HTTP_ENABLED;
      delete process.env.PLATFORM_ADMIN_KEY;
      const pGuard = new PlatformAdminGuard();
      expect(() => pGuard.canActivate(mockCtx(mdOne, { headers: {} }))).toThrow(ServiceUnavailableException);

      // Even if key is configured, HTTP endpoints stay disabled without explicit PLATFORM_GOVERNANCE_HTTP_ENABLED=true
      process.env.PLATFORM_ADMIN_KEY = 'super-secret-platform-governance-key-0001';
      expect(() =>
        pGuard.canActivate({ switchToHttp: () => ({ getRequest: () => ({ headers: { 'x-platform-admin-key': 'super-secret-platform-governance-key-0001' } }) }) } as unknown as ExecutionContext),
      ).toThrow(ServiceUnavailableException);

      process.env.PLATFORM_GOVERNANCE_HTTP_ENABLED = 'true';
      expect(() =>
        pGuard.canActivate(mockCtx(mdOne, { headers: { authorization: 'Bearer user-jwt', 'x-platform-admin-key': 'super-secret-platform-governance-key-0001' } })),
      ).toThrow(ForbiddenException);
      expect(() =>
        pGuard.canActivate(mockCtx(mdOne, { headers: { 'x-platform-admin-key': 'wrong-key' } })),
      ).toThrow(ForbiddenException);
      expect(
        pGuard.canActivate({ switchToHttp: () => ({ getRequest: () => ({ headers: { 'x-platform-admin-key': 'super-secret-platform-governance-key-0001' } }) }) } as unknown as ExecutionContext),
      ).toBe(true);
    } finally {
      if (oldKey === undefined) delete process.env.PLATFORM_ADMIN_KEY;
      else process.env.PLATFORM_ADMIN_KEY = oldKey;
      if (oldEnabled === undefined) delete process.env.PLATFORM_GOVERNANCE_HTTP_ENABLED;
      else process.env.PLATFORM_GOVERNANCE_HTTP_ENABLED = oldEnabled;
    }

    // 3. MdGovernanceService blocks enrolling an MD onto a factory already owned by another MD
    const mdGov = new MdGovernanceService(
      {
        query: jest.fn()
          .mockResolvedValueOnce({ rows: [{ id: ORG_ID }] })
          .mockResolvedValueOnce({ rows: [] })
          .mockResolvedValueOnce({ rows: [{ factory_id: FAC_1 }] }),
      } as unknown as DatabaseService,
      { invalidateUserAuthCache: jest.fn() } as unknown as RedisService,
      { record: jest.fn() } as unknown as AuditService,
    );
    await expect(
      mdGov.enrollMd({
        organizationId: ORG_ID,
        employeeId: 'EMP-MD09',
        name: 'Rogue MD',
        email: 'rogue@stitchflow.test',
        password: 'StrongPassword99!',
        factoryIds: [FAC_1],
      }),
    ).rejects.toThrow(ConflictException);

    // 4. RecipientResolverService never broadcasts org-wide when factory_id is null
    const nrQuery = jest.fn();
    const resolver = new RecipientResolverService({ isDatabaseConfigured: () => true, query: nrQuery } as unknown as DatabaseService);
    const nullFacRecipients = await resolver.resolveRecipients({
      id: 'evt-null',
      organization_id: ORG_ID,
      factory_id: null,
      event_type: 'BOTTLENECK_CRITICAL',
      actor_user_id: null,
      entity_type: 'job',
      entity_id: 'job-1',
      job_id: null,
      bundle_id: null,
      production_line_id: null,
      event_payload: {},
    });
    expect(nullFacRecipients).toEqual([]);
    expect(nrQuery).not.toHaveBeenCalled();
  });
});
