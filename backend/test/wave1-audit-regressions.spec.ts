import {
  BadRequestException,
  ConflictException,
  ExecutionContext,
  ForbiddenException,
  UnauthorizedException,
} from '@nestjs/common';
import { loadEnv } from '../src/config/env.config';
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
import { allocateProportionalDecimal, distributeBoundedTotals } from '../src/modules/planning/phase11-optimization.service';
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

    // Explicitly rejects totals exceeding capacity instead of silently clamping
    expect(() => distributeBoundedTotals(11, [4, 6])).toThrow(ConflictException);
  });

  it('allocateProportionalDecimal conserves meter and kilogram fabric allocations to 3 decimal places', () => {
    // Mandatory test: 10 garments, 12.000 metres, split 4 and 6 -> 4.800 and 7.200 metres
    const meterSplit = allocateProportionalDecimal('12.000', [4, 6], 3);
    expect(meterSplit).toEqual([4.8, 7.2]);
    expect(Number((meterSplit[0] + meterSplit[1]).toFixed(3))).toBe(12);

    // Kilogram uneven fractional split: 1.000 kg across [1, 1, 1] -> 0.334 + 0.333 + 0.333 = 1.000 kg
    const kgSplit = allocateProportionalDecimal('1.000', [1, 1, 1], 3);
    expect(kgSplit).toEqual([0.334, 0.333, 0.333]);
    expect(Number(kgSplit.reduce((s, v) => s + v, 0).toFixed(3))).toBe(1);

    // Large lot precision preservation
    const multiRoll = allocateProportionalDecimal('1234.567', [3, 7], 3);
    expect(Number((multiRoll[0] + multiRoll[1]).toFixed(3))).toBe(1234.567);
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

  it('AuthService.completePasswordSetup enforces purpose-bound tokens, single-use replay, verified email, factory scope, and approval', async () => {
    const makeJwt = (overrides: Record<string, unknown> = {}) => {
      const env = loadEnv();
      const header = Buffer.from(JSON.stringify({ alg: 'HS256', typ: 'JWT' })).toString('base64url');
      const payload = Buffer.from(
        JSON.stringify({
          iss: env.supabaseUrl ? new URL('/auth/v1', env.supabaseUrl).href : undefined,
          aud: 'authenticated',
          sub: 'u-1',
          exp: Math.floor(Date.now() / 1000) + 3600,
          session_id: 'sess-1',
          amr: [{ method: 'recovery', timestamp: Math.floor(Date.now() / 1000) }],
          ...overrides,
        }),
      ).toString('base64url');
      return `${header}.${payload}.sig`;
    };

    const updateUserById = jest.fn().mockResolvedValue({ error: null });
    const signOut = jest.fn().mockResolvedValue({ error: null });
    const getUser = jest.fn().mockResolvedValue({
      data: { user: { id: 'u-1', email: 'worker@stitchflow.test', email_confirmed_at: new Date().toISOString() } },
      error: null,
    });
    const usedLocks = new Set<string>();
    const redisMock: any = {
      checkRateLimit: jest.fn().mockResolvedValue(true),
      invalidateUserAuthCache: jest.fn(),
      acquireOneTimeKey: jest.fn(async (k: string) => {
        if (usedLocks.has(k)) return false;
        usedLocks.add(k);
        return true;
      }),
      releaseOneTimeKey: jest.fn(async (k: string) => {
        usedLocks.delete(k);
      }),
    };

    let scenarioMode: 'unapproved' | 'no_factory' | 'approved' = 'unapproved';
    const dbMock: any = {
      getSupabaseAdmin: () => ({ auth: { getUser, admin: { updateUserById, signOut } } }),
      withTransaction: jest.fn(async (fn: any) =>
        fn({
          query: jest.fn(async (sql: string) => {
            if (sql.includes('FROM public.profiles WHERE id = $1 FOR UPDATE')) {
              return { rows: [{ id: 'u-1', organization_id: ORG_ID, employee_id: 'E1', name: 'Worker', role_code: 'operator', account_status: 'pending' }] };
            }
            if (sql.includes('FROM public.audit_logs')) {
              return { rows: [{ exists: false }] };
            }
            if (sql.includes('FROM public.user_assignments ua')) {
              return { rows: scenarioMode === 'no_factory' ? [] : [{ id: 'ua-1' }] };
            }
            if (sql.includes('FROM public.account_creation_requests') && sql.includes('FOR UPDATE')) {
              if (scenarioMode === 'unapproved') return { rows: [] };
              return { rows: [{ id: 'req-1', factory_id: FAC_1, approved_by: mdUser.id, status: 'AWAITING_VERIFICATION' }] };
            }
            return { rows: [], rowCount: 1 };
          }),
        }),
      ),
    };
    const authSvc = new AuthService(
      dbMock,
      redisMock,
      { record: jest.fn() } as any,
      { enqueueInTransaction: jest.fn(), scheduleDrain: jest.fn() } as any,
      { submitRegistrationRequest: jest.fn(), lookupRequestStatusByToken: jest.fn() } as any,
    );

    // 1. Ordinary login password token is rejected
    await expect(
      authSvc.completePasswordSetup({
        accessToken: makeJwt({ amr: [{ method: 'password', timestamp: 123 }] }),
        password: 'StrongPassword123!',
      }),
    ).rejects.toThrow(ForbiddenException);

    // 2. Expired recovery token is rejected
    await expect(
      authSvc.completePasswordSetup({
        accessToken: makeJwt({ exp: Math.floor(Date.now() / 1000) - 60 }),
        password: 'StrongPassword123!',
      }),
    ).rejects.toThrow(UnauthorizedException);

    // 3. Unverified email is rejected (never forces email_confirm: true)
    getUser.mockResolvedValueOnce({
      data: { user: { id: 'u-1', email: 'worker@stitchflow.test', email_confirmed_at: null } },
      error: null,
    });
    await expect(
      authSvc.completePasswordSetup({ accessToken: makeJwt(), password: 'StrongPassword123!' }),
    ).rejects.toThrow(ForbiddenException);

    // 4. Unapproved pending profile is rejected
    scenarioMode = 'unapproved';
    await expect(
      authSvc.completePasswordSetup({ accessToken: makeJwt(), password: 'StrongPassword123!' }),
    ).rejects.toThrow(ForbiddenException);

    // 5. Account without active factory assignment is rejected
    scenarioMode = 'no_factory';
    await expect(
      authSvc.completePasswordSetup({ accessToken: makeJwt(), password: 'StrongPassword123!' }),
    ).rejects.toThrow(ForbiddenException);
    expect(updateUserById).not.toHaveBeenCalled();

    // 6. Approved AWAITING_VERIFICATION account succeeds without forcing email_confirm, signs out, and rejects replay
    scenarioMode = 'approved';
    const inviteToken = makeJwt({ session_id: 'sess-invite-1', amr: [{ method: 'invite', timestamp: 123 }] });
    const res = await authSvc.completePasswordSetup({ accessToken: inviteToken, password: 'StrongPassword123!' });
    expect(res.updated).toBe(true);
    expect(res.accountActivated).toBe(true);
    expect(updateUserById).toHaveBeenCalledWith('u-1', { password: 'StrongPassword123!' });
    expect(signOut).toHaveBeenCalledWith(inviteToken, 'local');

    // Replay of identical invite token is rejected with 409 ConflictException
    await expect(
      authSvc.completePasswordSetup({ accessToken: inviteToken, password: 'OtherPassword123!' }),
    ).rejects.toThrow(ConflictException);
  });

  it('AuthService.completePasswordSetup rejects passwordless otp/magiclink sessions without a server-verified recovery grant', async () => {
    const env = loadEnv();
    const nowSec = Math.floor(Date.now() / 1000);
    const makeJwt = (overrides: Record<string, unknown> = {}) => {
      const header = Buffer.from(JSON.stringify({ alg: 'HS256', typ: 'JWT' })).toString('base64url');
      const payload = Buffer.from(
        JSON.stringify({
          iss: env.supabaseUrl ? new URL('/auth/v1', env.supabaseUrl).href : undefined,
          aud: 'authenticated',
          sub: 'u-active-1',
          iat: nowSec,
          exp: nowSec + 3600,
          session_id: 'sess-otp-1',
          amr: [{ method: 'otp', timestamp: nowSec }],
          ...overrides,
        }),
      ).toString('base64url');
      return `${header}.${payload}.sig`;
    };

    const kv = new Map<string, any>();
    const usedLocks = new Set<string>();
    const redisMock: any = {
      checkRateLimit: jest.fn().mockResolvedValue(true),
      invalidateUserAuthCache: jest.fn(),
      getJson: jest.fn(async (k: string) => kv.get(k) ?? null),
      setJson: jest.fn(async (k: string, v: unknown) => {
        kv.set(k, v);
      }),
      del: jest.fn(async (k: string) => {
        kv.delete(k);
      }),
      acquireOneTimeKey: jest.fn(async (k: string) => {
        if (usedLocks.has(k)) return false;
        usedLocks.add(k);
        return true;
      }),
      releaseOneTimeKey: jest.fn(async (k: string) => {
        usedLocks.delete(k);
      }),
    };

    const updateUserById = jest.fn().mockResolvedValue({ error: null });
    const signOut = jest.fn().mockResolvedValue({ error: null });
    const getUser = jest.fn().mockResolvedValue({
      data: {
        user: {
          id: 'u-active-1',
          email: 'active@stitchflow.test',
          email_confirmed_at: new Date().toISOString(),
          recovery_sent_at: null,
          app_metadata: { provider: 'email' },
        },
      },
      error: null,
    });
    const dbMock: any = {
      getSupabaseAdmin: () => ({ auth: { getUser, admin: { updateUserById, signOut } } }),
      withTransaction: jest.fn(async (fn: any) =>
        fn({
          query: jest.fn(async (sql: string) => {
            if (sql.includes('FROM public.profiles WHERE id = $1 FOR UPDATE')) {
              return { rows: [{ id: 'u-active-1', organization_id: ORG_ID, employee_id: 'E2', name: 'Active', role_code: 'operator', account_status: 'active' }] };
            }
            if (sql.includes('FROM public.user_assignments ua')) {
              return { rows: [{ id: 'ua-2' }] };
            }
            if (sql.includes('FROM public.audit_logs')) {
              return { rows: [] };
            }
            return { rows: [], rowCount: 1 };
          }),
        }),
      ),
    };

    const authSvc = new AuthService(
      dbMock,
      redisMock,
      { record: jest.fn() } as any,
      { enqueueInTransaction: jest.fn(), scheduleDrain: jest.fn() } as any,
      { submitRegistrationRequest: jest.fn(), lookupRequestStatusByToken: jest.fn() } as any,
    );

    // 1. Passwordless OTP/magiclink session without any server recovery grant MUST fail
    await expect(
      authSvc.completePasswordSetup({ accessToken: makeJwt(), password: 'NewStrongPassword123!' }),
    ).rejects.toThrow(ForbiddenException);

    // 2. Even if a recovery grant exists now, a pre-existing OTP session (iat before grant) MUST fail
    kv.set('sf:auth:purpose_grant:u-active-1', {
      jti: 'grant-1',
      purpose: 'recovery',
      issuedAtSec: nowSec,
      expiresAtSec: nowSec + 3600,
    });
    await expect(
      authSvc.completePasswordSetup({
        accessToken: makeJwt({ iat: nowSec - 120, session_id: 'sess-old-otp' }),
        password: 'NewStrongPassword123!',
      }),
    ).rejects.toThrow(ForbiddenException);

    // 3. Valid recovery grant + matching recovery_sent_at succeeds and consumes the grant
    getUser.mockResolvedValueOnce({
      data: {
        user: {
          id: 'u-active-1',
          email: 'active@stitchflow.test',
          email_confirmed_at: new Date().toISOString(),
          recovery_sent_at: new Date(nowSec * 1000).toISOString(),
          app_metadata: { provider: 'email' },
        },
      },
      error: null,
    });
    const ok = await authSvc.completePasswordSetup({
      accessToken: makeJwt({ iat: nowSec + 1, session_id: 'sess-rec-1' }),
      password: 'NewStrongPassword123!',
    });
    expect(ok.updated).toBe(true);
    expect(kv.has('sf:auth:purpose_grant:u-active-1')).toBe(false);
    expect(updateUserById).toHaveBeenCalledWith('u-active-1', { password: 'NewStrongPassword123!' });
  });
});
