import {
  BadRequestException,
  ConflictException,
  ExecutionContext,
  ForbiddenException,
} from '@nestjs/common';
import { validate } from 'class-validator';
import { plainToInstance } from 'class-transformer';
import { FactoryScopeGuard } from '../src/common/guards/factory-scope.guard';
import { AuthenticatedUser } from '../src/common/types/auth-user.type';
import { AuditController } from '../src/modules/audit/audit.controller';
import { AuditService } from '../src/modules/audit/audit.service';
import { AuthService } from '../src/modules/auth/auth.service';
import { HealthController } from '../src/modules/health/health.controller';
import { JobWorkflowService } from '../src/modules/jobs/job-workflow.service';
import { RecipientResolverService } from '../src/modules/notifications/recipient-resolver.service';
import { distributeBoundedTotals } from '../src/modules/planning/phase11-optimization.service';
import { MdGovernanceService } from '../src/modules/users/md-governance.service';
import {
  AcknowledgeExceptionInput,
  TransitionExceptionInput,
} from '../src/modules/workflow/workflow-intelligence.service';

const ORG_ID = '11111111-1111-4111-8111-111111111111';
const FAC_1 = '22222222-2222-4222-8222-222222222201';
const FAC_2 = '22222222-2222-4222-8222-222222222202';
const FAC_3 = '22222222-2222-4222-8222-222222222203';

const mdUser: AuthenticatedUser = {
  id: '00000000-0000-4000-8000-000000000101',
  email: 'md1@stitchflow.test',
  employeeId: 'EMP-MD1',
  name: 'MD One',
  role: 'md',
  accountStatus: 'active',
  organizationId: ORG_ID,
  assignedFactoryIds: [FAC_1, FAC_2],
  primaryFactoryId: FAC_1,
  permissions: ['CAN_MANAGE_USERS'],
};

function makeExecCtx(user: AuthenticatedUser, reqOverrides: Record<string, any> = {}): ExecutionContext {
  const req = {
    user,
    params: {},
    query: {},
    body: {},
    baseUrl: '/api/v1/users',
    originalUrl: '/api/v1/users/u1/factories',
    path: '/api/v1/users/u1/factories',
    ...reqOverrides,
  };
  return {
    switchToHttp: () => ({
      getRequest: () => req,
    }),
  } as unknown as ExecutionContext;
}

describe('Wave 1 Full-Stack Audit Regressions', () => {
  it('FactoryScopeGuard enforces portfolio scope on PATCH /users/:id/factories instead of bypassing via substring match', () => {
    const guard = new FactoryScopeGuard();
    // Same-portfolio factories pass
    expect(
      guard.canActivate(
        makeExecCtx(mdUser, {
          params: { id: '00000000-0000-4000-8000-000000000201' },
          body: { factoryIds: [FAC_1, FAC_2] },
        }),
      ),
    ).toBe(true);

    // Cross-portfolio factory in /users/:id/factories body must be blocked even though URL ends with /factories
    expect(() =>
      guard.canActivate(
        makeExecCtx(mdUser, {
          params: { id: '00000000-0000-4000-8000-000000000201' },
          body: { factoryIds: [FAC_1, FAC_3] },
        }),
      ),
    ).toThrow(ForbiddenException);
  });

  it('AuditController rejects non-numeric limit and clamps bounded integers', async () => {
    const listMock = jest.fn().mockResolvedValue([]);
    const ctrl = new AuditController({ list: listMock } as unknown as AuditService);

    await expect(ctrl.listAuditLogs(mdUser, undefined, 'abc')).rejects.toThrow(BadRequestException);
    await expect(ctrl.listAuditLogs(mdUser, undefined, '0')).rejects.toThrow(BadRequestException);
    await expect(ctrl.listAuditLogs(mdUser, undefined, '500')).rejects.toThrow(BadRequestException);

    await ctrl.listAuditLogs(mdUser, FAC_1, '25');
    expect(listMock).toHaveBeenCalledWith(mdUser.organizationId, [FAC_1], 25, mdUser.id);
  });

  it('JobWorkflowService raises 409 ERR_AMBIGUOUS_BARCODE when normalized barcode matches distinct entities', async () => {
    const dbMock = {
      query: jest
        .fn()
        .mockResolvedValueOnce({ rows: [{ id: 'bnd-1', bundleCode: 'BND-001', isExactMatch: true, factoryId: FAC_1 }] })
        .mockResolvedValueOnce({ rows: [{ id: 'ctn-1', barcode: 'BND-001', isExactMatch: true, factoryId: FAC_2 }] })
        .mockResolvedValueOnce({ rows: [] })
        .mockResolvedValueOnce({ rows: [] }),
    } as any;
    const svc = new JobWorkflowService(dbMock, {} as any);

    await expect(svc.resolveUniversalBarcode(mdUser, { barcode: 'BND-001' })).rejects.toThrow(ConflictException);
  });

  it('RecipientResolverService queries route step assignees without PostgreSQL 42P10 DISTINCT/ORDER BY violation', async () => {
    let executedSql = '';
    const dbMock = {
      query: jest.fn(async (sql: string) => {
        executedSql = sql;
        return { rows: [{ profile_id: 'u1' }] };
      }),
    };
    const resolver = new RecipientResolverService(dbMock as any);
    const ids = await (resolver as any).findFirstRouteStepAssignees('job-1');
    expect(ids).toEqual(['u1']);
    expect(executedSql).toContain('GROUP BY ua.profile_id');
    expect(executedSql).toContain('MIN(s.ordinal)');
    expect(executedSql).not.toMatch(/SELECT DISTINCT[\s\S]*ORDER BY s\.ordinal/);
  });

  it('TransitionExceptionInput & AcknowledgeExceptionInput reject invalid payloads via class-validator', async () => {
    const invalidAck = plainToInstance(AcknowledgeExceptionInput, { notes: 'a'.repeat(501) });
    expect((await validate(invalidAck)).length).toBeGreaterThan(0);

    const validAck = plainToInstance(AcknowledgeExceptionInput, { notes: 'Reviewed on floor' });
    expect(await validate(validAck)).toHaveLength(0);

    const invalidTrans = plainToInstance(TransitionExceptionInput, { status: 'deleted' });
    expect((await validate(invalidTrans)).length).toBeGreaterThan(0);

    const validTrans = plainToInstance(TransitionExceptionInput, {
      status: 'resolved',
      notes: 'Fixed machine tension',
    });
    expect(await validate(validTrans)).toHaveLength(0);
  });

  it('distributeBoundedTotals conserves QC child quantities within capacity without violating check constraints', () => {
    const capacities = [1, 1, 98];
    const parentInspected = 50;
    const parentPassed = 47;
    const parentRework = 2;
    const parentRejected = 1;
    const parentHeld = 0;
    const parentReworked = 1;
    const parentReleased = 46;

    const insp = distributeBoundedTotals(parentInspected, capacities);
    const pass = distributeBoundedTotals(parentPassed, insp);
    const remAfterPass = insp.map((v, i) => v - pass[i]);
    const rwk = distributeBoundedTotals(parentRework, remAfterPass);
    const remAfterRwk = remAfterPass.map((v, i) => v - rwk[i]);
    const rej = distributeBoundedTotals(parentRejected, remAfterRwk);
    const hld = remAfterRwk.map((v, i) => v - rej[i]);
    const rwked = distributeBoundedTotals(parentReworked, rwk);
    const rel = distributeBoundedTotals(parentReleased, pass);

    expect(insp.reduce((a, b) => a + b, 0)).toBe(parentInspected);
    expect(pass.reduce((a, b) => a + b, 0)).toBe(parentPassed);
    expect(rwk.reduce((a, b) => a + b, 0)).toBe(parentRework);
    expect(rej.reduce((a, b) => a + b, 0)).toBe(parentRejected);
    expect(hld.reduce((a, b) => a + b, 0)).toBe(parentHeld);
    expect(rwked.reduce((a, b) => a + b, 0)).toBe(parentReworked);
    expect(rel.reduce((a, b) => a + b, 0)).toBe(parentReleased);

    for (let i = 0; i < capacities.length; i += 1) {
      expect(insp[i]).toBeLessThanOrEqual(capacities[i]);
      expect(pass[i] + rwk[i] + rej[i] + hld[i]).toBe(insp[i]);
      expect(rwked[i]).toBeLessThanOrEqual(rwk[i]);
      expect(rel[i]).toBeLessThanOrEqual(pass[i]);
    }
  });

  it('MdGovernanceService.transferFactoryOwnership synchronizes open account_creation_requests in-transaction', async () => {
    const executedQueries: string[] = [];
    const toMdId = '00000000-0000-4000-8000-000000000102';
    const client = {
      query: jest.fn(async (sql: string) => {
        executedQueries.push(sql);
        if (sql.includes('FROM public.factories')) {
          return { rows: [{ id: FAC_1, organization_id: ORG_ID }], rowCount: 1 };
        }
        if (sql.includes('FROM public.profiles')) {
          return {
            rows: [
              { id: mdUser.id, role_code: 'md', organization_id: ORG_ID, account_status: 'active' },
              { id: toMdId, role_code: 'md', organization_id: ORG_ID, account_status: 'active' },
            ],
            rowCount: 2,
          };
        }
        if (sql.includes('WHERE profile_id = $1 AND factory_id = ANY($2::uuid[]) AND is_active = TRUE') && sql.includes('SELECT factory_id')) {
          return { rows: [{ factory_id: FAC_1 }], rowCount: 1 };
        }
        if (sql.includes("to_regclass('public.account_creation_requests')")) {
          return { rows: [{ exists: true }], rowCount: 1 };
        }
        return { rows: [], rowCount: 0 };
      }),
    };
    const svc = new MdGovernanceService(
      { withTransaction: async (fn: any) => fn(client) } as any,
      { invalidateFactoryScope: jest.fn(), invalidateUserAuthCache: jest.fn() } as any,
      { record: jest.fn() } as any,
    );

    const res = await svc.transferFactoryOwnership({
      fromMdId: mdUser.id,
      toMdId,
      factoryIds: [FAC_1],
      reason: 'Portfolio rebalance',
    });
    expect(res.transferredFactoryIds).toEqual([FAC_1]);
    expect(res.toMdId).toBe(toMdId);
    expect(executedQueries.some((q) => q.includes('UPDATE public.account_creation_requests'))).toBe(true);
  });

  it('HealthController surfaces schema compatibility status for client detection', async () => {
    const ctrl = new HealthController(
      {
        checkHealth: jest.fn().mockResolvedValue({ status: 'up' }),
        getSchemaCompatibility: jest.fn().mockResolvedValue({
          appliedCount: 27,
          latestMigration: '202612030027_exclusive_md_portfolio_ownership.sql',
          approvalFirstReady: false,
          multiMdReady: true,
          mathematicalIntegrityReady: true,
        }),
      } as any,
      { isAvailable: jest.fn().mockReturnValue(true) } as any,
    );
    const body = await ctrl.check();
    expect(body.compatibility.status).toBe('schema_migration_required');
    expect(body.compatibility.features.approvalFirstRegistration).toBe(false);
    expect(body.compatibility.features.multiMdPortfolioIsolation).toBe(true);
  });

  it('AuthService.completePasswordSetup blocks unapproved pending profiles and activates approved AWAITING_VERIFICATION accounts', async () => {
    const updateUserById = jest.fn().mockResolvedValue({ error: null });
    const getUser = jest.fn().mockResolvedValue({
      data: { user: { id: 'u-1', email: 'worker@stitchflow.test' } },
      error: null,
    });
    const dbMock: any = {
      getSupabaseAdmin: () => ({ auth: { getUser, admin: { updateUserById } } }),
      query: jest.fn(),
      withTransaction: jest.fn(async (fn: any) =>
        fn({
          query: jest.fn(async (sql: string) => {
            if (sql.includes('FROM public.account_creation_requests') && sql.includes('FOR UPDATE')) {
              return { rows: [{ id: 'req-1', factory_id: FAC_1, approved_by: mdUser.id, status: 'AWAITING_VERIFICATION' }] };
            }
            if (sql.includes('FROM public.profiles WHERE id = $1 FOR UPDATE')) {
              return { rows: [{ account_status: 'pending' }] };
            }
            return { rows: [], rowCount: 1 };
          }),
        }),
      ),
    };
    const authSvc = new AuthService(
      dbMock,
      { checkRateLimit: jest.fn().mockResolvedValue(true), invalidateUserAuthCache: jest.fn() } as any,
      { record: jest.fn() } as any,
      { enqueueInTransaction: jest.fn(), scheduleDrain: jest.fn() } as any,
      { submitRegistrationRequest: jest.fn(), lookupRequestStatusByToken: jest.fn() } as any,
    );

    // Unapproved pending profile (no AWAITING_VERIFICATION approved request) must fail 403
    dbMock.query
      .mockResolvedValueOnce({ rows: [{ id: 'u-1', organization_id: ORG_ID, employee_id: 'E1', name: 'Worker', role_code: 'operator', account_status: 'pending' }] })
      .mockResolvedValueOnce({ rows: [] });
    await expect(authSvc.completePasswordSetup({ accessToken: 'tok-1234567890abcdef', password: 'StrongPassword123!' }))
      .rejects.toThrow(ForbiddenException);
    expect(updateUserById).not.toHaveBeenCalled();

    // Approved AWAITING_VERIFICATION account succeeds and finalizes to active
    dbMock.query
      .mockResolvedValueOnce({ rows: [{ id: 'u-1', organization_id: ORG_ID, employee_id: 'E1', name: 'Worker', role_code: 'operator', account_status: 'pending' }] })
      .mockResolvedValueOnce({ rows: [{ status: 'AWAITING_VERIFICATION', approved_by: mdUser.id }] })
      .mockResolvedValueOnce({ rows: [{ id: 'req-1', factory_id: FAC_1, approved_by: mdUser.id }] });
    const res = await authSvc.completePasswordSetup({ accessToken: 'tok-1234567890abcdef', password: 'StrongPassword123!' });
    expect(res.updated).toBe(true);
    expect(res.accountActivated).toBe(true);
    expect(updateUserById).toHaveBeenCalledWith('u-1', { password: 'StrongPassword123!', email_confirm: true });
  });
});
