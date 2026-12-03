import { BadRequestException, ConflictException, ExecutionContext, ForbiddenException, UnauthorizedException, ValidationPipe } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { Test } from '@nestjs/testing';
import { GlobalHttpExceptionFilter } from '../src/common/filters/http-exception.filter';
import { JwtAuthGuard } from '../src/common/guards/jwt-auth.guard';
import { AuthenticatedUser, RoleCode } from '../src/common/types/auth-user.type';
import { DatabaseService } from '../src/database/database.service';
import { AuditService } from '../src/modules/audit/audit.service';
import { AuthController } from '../src/modules/auth/auth.controller';
import { AuthService } from '../src/modules/auth/auth.service';
import { buildEnrollmentInviteUrl, signEnrollmentInvite, verifyEnrollmentInvite } from '../src/modules/auth/enrollment-invite';
import { RedisService } from '../src/modules/redis/redis.service';
import { UsersService } from '../src/modules/users/users.service';

describe('Employee enrollment and session gates', () => {
  const authUser = { id: 'employee-id', email_confirmed_at: '2026-01-01', email: 'worker@example.test' };
  const authResponse = { data: { user: authUser }, error: null };
  const project = 'https://example.test';
  const originalUrl = process.env.SUPABASE_URL;

  beforeEach(() => { process.env.SUPABASE_URL = project; });
  afterEach(() => {
    if (originalUrl === undefined) delete process.env.SUPABASE_URL;
    else process.env.SUPABASE_URL = originalUrl;
  });

  function context(overrides: object = {}) {
    const payload = Buffer.from(JSON.stringify({
      iss: project + '/auth/v1', aud: 'authenticated', sub: authUser.id,
      exp: Math.floor(Date.now() / 1000) + 60, ...overrides,
    })).toString('base64url');
    return {
      getHandler: () => (() => {}),
      getClass: () => class {},
      switchToHttp: () => ({ getRequest: () => ({ headers: { authorization: 'Bearer stub.' + payload + '.stub' } }) }),
    } as unknown as ExecutionContext;
  }

  it.each([{ aud: 'anon' }, { exp: 1 }, { iss: 'https://wrong.example.test/auth/v1' }])(
    'rejects invalid application claims %j before accessing a profile', async invalid => {
      const query = jest.fn();
      const db = {
        query,
        getSupabaseAdmin: () => ({ auth: { getUser: jest.fn().mockResolvedValue(authResponse) } }),
      };
      const guard = new JwtAuthGuard(new Reflector(), db as unknown as DatabaseService);
      await expect(guard.canActivate(context(invalid))).rejects.toThrow(UnauthorizedException);
      expect(query).not.toHaveBeenCalled();
    },
  );

  it('checks current account status on every request', async () => {
    const query = jest.fn()
      .mockResolvedValueOnce({ rows: [{ id: authUser.id, account_status: 'active', role_code: 'operator' }] })
      .mockResolvedValueOnce({ rows: [] })
      .mockResolvedValueOnce({ rows: [] })
      .mockResolvedValueOnce({ rows: [{ id: authUser.id, account_status: 'suspended', role_code: 'operator' }] })
      .mockResolvedValue({ rows: [] });
    const db = {
      query,
      getSupabaseAdmin: () => ({ auth: { getUser: jest.fn().mockResolvedValue(authResponse) } }),
    };
    const guard = new JwtAuthGuard(new Reflector(), db as unknown as DatabaseService);
    await expect(guard.canActivate(context())).resolves.toBe(true);
    await expect(guard.canActivate(context())).rejects.toThrow(ForbiddenException);
  });

  it('rejects a registration without a matching roster entry before creating an Auth user', async () => {
    const db = { query: jest.fn().mockResolvedValue({ rows: [] }), getSupabaseAdmin: jest.fn() };
    const service = new AuthService(db as unknown as DatabaseService, new RedisService(), {} as AuditService);
    await expect(service.register({
      employeeId: 'EMP-11', name: 'Test Operator', email: 'worker@example.test', password: 'FixtureOnly99!',
      organizationId: 'b2fda7d8-85da-463a-8492-080ce09dc735', factoryId: '715dfddb-bc49-4e9d-81a5-4b04ca7bd430',
    })).rejects.toThrow(ForbiddenException);
    expect(db.getSupabaseAdmin).not.toHaveBeenCalled();
  });

  it('normalizes employeeId case-insensitively and preserves null requestedRole for management registrations', async () => {
    const clientQuery = jest.fn()
      .mockResolvedValueOnce({ rowCount: 1, rows: [{ id: 'new-user-id' }] })
      .mockResolvedValueOnce({ rowCount: 1, rows: [] })
      .mockResolvedValueOnce({ rowCount: 1, rows: [] });
    const db = {
      query: jest.fn()
        .mockResolvedValueOnce({ rows: [{ employee_id: 'EMP-MD02' }] })
        .mockResolvedValueOnce({ rows: [] }),
      withTransaction: jest.fn(async (cb: (client: { query: jest.Mock }) => Promise<unknown>) => cb({ query: clientQuery })),
      getSupabaseAdmin: () => ({
        auth: { admin: { createUser: jest.fn().mockResolvedValue({ data: { user: { id: 'new-user-id' } }, error: null }) } },
      }),
      getSupabasePublic: () => ({
        auth: { resend: jest.fn().mockResolvedValue({ error: null }) },
      }),
    };
    const service = new AuthService(db as unknown as DatabaseService, new RedisService(), {} as AuditService);
    const result = await service.register({
      employeeId: ' emp-md02 ',
      name: 'Karthik Subramanian',
      email: ' Karthik.MD@Example.Test ',
      password: 'FixtureOnly99!',
      organizationId: '11111111-1111-1111-1111-111111111111',
      factoryId: '22222222-2222-2222-2222-222222222201',
      designation: 'Managing Director · Multi-Factory Org · All Shifts',
    });

    expect(result.employeeId).toBe('EMP-MD02');
    expect(result.verificationEmailSent).toBe(true);
    expect(db.query).toHaveBeenNthCalledWith(
      1,
      expect.stringContaining('UPPER(btrim(e.employee_id)) = $2'),
      ['11111111-1111-1111-1111-111111111111', 'EMP-MD02', '22222222-2222-2222-2222-222222222201', 'karthik.md@example.test'],
    );
    const auditPayload = JSON.parse(clientQuery.mock.calls[2][1][6] as string);
    expect(auditPayload.requestedRole).toBeNull();
  });

  it('resolves multi-factory registration securely using organizationCode and factoryCode without hardcoded UUIDs', async () => {
    const clientQuery = jest.fn()
      .mockResolvedValueOnce({ rowCount: 1, rows: [{ id: 'blr-user-id' }] })
      .mockResolvedValueOnce({ rowCount: 1, rows: [] })
      .mockResolvedValueOnce({ rowCount: 1, rows: [] });
    const db = {
      query: jest.fn()
        .mockResolvedValueOnce({ rows: [{ organization_id: 'org-uuid-1', factory_id: 'fac-uuid-2' }] })
        .mockResolvedValueOnce({ rows: [{ employee_id: 'EMP-BLR09' }] })
        .mockResolvedValueOnce({ rows: [] }),
      withTransaction: jest.fn(async (cb: (client: { query: jest.Mock }) => Promise<unknown>) => cb({ query: clientQuery })),
      getSupabaseAdmin: () => ({
        auth: { admin: { createUser: jest.fn().mockResolvedValue({ data: { user: { id: 'blr-user-id' } }, error: null }) } },
      }),
      getSupabasePublic: () => ({
        auth: { resend: jest.fn().mockResolvedValue({ error: null }) },
      }),
    };

    const service = new AuthService(db as unknown as DatabaseService, new RedisService(), {} as AuditService);
    const result = await service.register({
      organizationCode: ' org-stitch-demo ',
      factoryCode: ' fac-blr-2 ',
      employeeId: ' emp-blr09 ',
      name: 'Divya Ramesh',
      email: ' Divya.BLR@Example.Test ',
      password: 'FixtureOnly99!',
      requestedRole: 'operator',
    });

    expect(result.employeeId).toBe('EMP-BLR09');
    expect(db.query).toHaveBeenNthCalledWith(
      1,
      expect.stringContaining('FROM public.organizations o'),
      ['ORG-STITCH-DEMO', 'FAC-BLR-2'],
    );
    expect(db.query).toHaveBeenNthCalledWith(
      2,
      expect.stringContaining('WHERE e.organization_id = $1'),
      ['org-uuid-1', 'EMP-BLR09', 'fac-uuid-2', 'divya.blr@example.test'],
    );
  });

  it('validates HMAC-signed enrollment invite tokens and rejects tampered or mismatched invites', async () => {
    const prevEnv = process.env.NODE_ENV;
    process.env.NODE_ENV = 'test';
    try {
      const token = signEnrollmentInvite({
        orgId: '11111111-1111-1111-1111-111111111111',
        factoryId: '22222222-2222-2222-2222-222222222202',
        orgCode: 'ORG-STITCH-DEMO',
        factoryCode: 'FAC-BLR-2',
        employeeId: 'EMP-QC09',
        email: 'qc09@example.test',
      });
      expect(token).toBeTruthy();
      expect(verifyEnrollmentInvite(token!)?.factoryCode).toBe('FAC-BLR-2');
      expect(verifyEnrollmentInvite(`${token}tampered`)).toBeNull();

      const expired = signEnrollmentInvite({
        orgId: '11111111-1111-1111-1111-111111111111',
        factoryId: '22222222-2222-2222-2222-222222222202',
        orgCode: 'ORG-STITCH-DEMO',
        factoryCode: 'FAC-BLR-2',
        employeeId: 'EMP-QC09',
        email: 'qc09@example.test',
      }, -10);
      expect(verifyEnrollmentInvite(expired!)).toBeNull();

      const db = { query: jest.fn(), getSupabaseAdmin: jest.fn() };
      const service = new AuthService(db as unknown as DatabaseService, new RedisService(), {} as AuditService);

      await expect(service.register({
        enrollmentToken: token!,
        employeeId: 'EMP-OTHER',
        name: 'Tampered Caller',
        email: 'qc09@example.test',
        password: 'FixtureOnly99!',
      })).rejects.toThrow(ForbiddenException);

      await expect(service.register({
        employeeId: 'EMP-QC09',
        name: 'Missing Org Factory',
        email: 'qc09@example.test',
        password: 'FixtureOnly99!',
      })).rejects.toThrow(BadRequestException);
    } finally {
      process.env.NODE_ENV = prevEnv;
    }
  });

  it('cleans up Auth identity on transaction failure and maps concurrent profile conflicts cleanly', async () => {
    const deleteUser = jest.fn().mockResolvedValue({ error: null });
    const dbRollback = {
      query: jest.fn()
        .mockResolvedValueOnce({ rows: [{ employee_id: 'EMP-OP09' }] })
        .mockResolvedValueOnce({ rows: [] })
        .mockResolvedValueOnce({ rows: [] }), // committed check -> 0 rows => rollback Auth user
      withTransaction: jest.fn().mockRejectedValue({ code: '23505' }),
      getSupabaseAdmin: () => ({
        auth: {
          admin: {
            createUser: jest.fn().mockResolvedValue({ data: { user: { id: 'orphan-id' } }, error: null }),
            deleteUser,
          },
        },
      }),
    };

    const service = new AuthService(dbRollback as unknown as DatabaseService, new RedisService(), {} as AuditService);
    await expect(service.register({
      employeeId: 'EMP-OP09',
      name: 'Concurrent Worker',
      email: 'concurrent@example.test',
      password: 'FixtureOnly99!',
      organizationId: '11111111-1111-1111-1111-111111111111',
      factoryId: '22222222-2222-2222-2222-222222222201',
    })).rejects.toThrow(ConflictException);
    expect(deleteUser).toHaveBeenCalledWith('orphan-id');
  });

  it('surfaces verification email delivery warnings and supports rate-limited resend verification', async () => {
    const clientQuery = jest.fn()
      .mockResolvedValueOnce({ rowCount: 1, rows: [{ id: 'pending-user-1' }] })
      .mockResolvedValueOnce({ rowCount: 1, rows: [] })
      .mockResolvedValueOnce({ rowCount: 1, rows: [] });
    const resendMock = jest.fn()
      .mockResolvedValueOnce({ error: { message: 'Email rate limit exceeded' } })
      .mockResolvedValueOnce({ error: null });

    const db = {
      query: jest.fn()
        .mockResolvedValueOnce({ rows: [{ employee_id: 'EMP-PCK02' }] })
        .mockResolvedValueOnce({ rows: [] })
        .mockResolvedValueOnce({ rows: [{ id: 'pending-user-1', account_status: 'pending' }] }),
      withTransaction: jest.fn(async (cb: (client: { query: jest.Mock }) => Promise<unknown>) => cb({ query: clientQuery })),
      getSupabaseAdmin: () => ({
        auth: {
          admin: {
            createUser: jest.fn().mockResolvedValue({ data: { user: { id: 'pending-user-1' } }, error: null }),
            getUserById: jest.fn().mockResolvedValue({ data: { user: { id: 'pending-user-1', email_confirmed_at: null } }, error: null }),
          },
        },
      }),
      getSupabasePublic: () => ({
        auth: { resend: resendMock },
      }),
    };

    const service = new AuthService(db as unknown as DatabaseService, new RedisService(), {} as AuditService);
    const reg = await service.register({
      employeeId: 'EMP-PCK02',
      name: 'Packing Candidate',
      email: 'packing02@example.test',
      password: 'FixtureOnly99!',
      organizationId: '11111111-1111-1111-1111-111111111111',
      factoryId: '22222222-2222-2222-2222-222222222201',
    });
    expect(reg.verificationEmailSent).toBe(false);
    expect(reg.verificationWarning).toBeTruthy();

    const resent = await service.resendVerification({ email: ' Packing02@Example.Test ' });
    expect(resent.sent).toBe(true);
    expect(resendMock).toHaveBeenCalledTimes(2);
  });

  it('enforces verified email, cross-factory isolation, and RBAC across all 7 roles during management approval', async () => {
    const mdActor: AuthenticatedUser = {
      id: 'md-1',
      email: 'md@example.test',
      employeeId: 'EMP-MD01',
      name: 'MD',
      role: 'md',
      accountStatus: 'active',
      organizationId: 'org-1',
      assignedFactoryIds: ['fac-1'],
      primaryFactoryId: 'fac-1',
      permissions: ['CAN_MANAGE_USERS'],
    };
    const fmActor: AuthenticatedUser = {
      id: 'fm-1',
      email: 'fm@example.test',
      employeeId: 'EMP-FM01',
      name: 'FM',
      role: 'factory-manager',
      accountStatus: 'active',
      organizationId: 'org-1',
      assignedFactoryIds: ['fac-1'],
      primaryFactoryId: 'fac-1',
      permissions: ['CAN_MANAGE_USERS'],
    };

    const audit = { record: jest.fn().mockResolvedValue(undefined) } as unknown as AuditService;
    const redis = { invalidateUserAuthCache: jest.fn().mockResolvedValue(undefined) } as unknown as RedisService;

    // 1. FM cannot assign privileged roles
    const usersSvcDenied = new UsersService({} as DatabaseService, redis, audit);
    await expect(usersSvcDenied.approveEmployee(fmActor, 'target-1', { decision: 'active', role: 'md' })).rejects.toThrow(ForbiddenException);
    await expect(usersSvcDenied.approveEmployee(fmActor, 'target-1', { decision: 'active', role: 'factory-manager' })).rejects.toThrow(ForbiddenException);

    // 2. FM cannot provision roster outside assignedFactoryIds
    const outOfScopeClient = { query: jest.fn().mockResolvedValueOnce({ rowCount: 0, rows: [] }) };
    const outOfScopeDb = {
      query: jest.fn().mockResolvedValue({ rows: [] }),
      withTransaction: jest.fn(async (cb: (c: typeof outOfScopeClient) => Promise<unknown>) => cb(outOfScopeClient)),
    } as unknown as DatabaseService;
    await expect(
      new UsersService(outOfScopeDb, redis, audit).provisionRoster(fmActor, {
        employeeId: 'EMP-BLR99',
        email: 'blr99@example.test',
        factoryId: '22222222-2222-2222-2222-222222222202',
      }),
    ).rejects.toThrow(ForbiddenException);

    // 3. Approval blocked before email verification
    const unverifiedClient = {
      query: jest.fn()
        .mockResolvedValueOnce({ rows: [] }) // lockTargetScopeFactories
        .mockResolvedValueOnce({ rows: [{ role_code: 'operator', account_status: 'pending', email: 'u@example.test' }] }),
    };
    const unverifiedDb = {
      withTransaction: jest.fn(async (cb: (c: typeof unverifiedClient) => Promise<unknown>) => cb(unverifiedClient)),
      getSupabaseAdmin: () => ({
        auth: { admin: { getUserById: jest.fn().mockResolvedValue({ data: { user: { email_confirmed_at: null, email: 'u@example.test' } }, error: null }) } },
      }),
    } as unknown as DatabaseService;
    await expect(
      new UsersService(unverifiedDb, redis, audit).approveEmployee(mdActor, 'target-1', { decision: 'active', role: 'operator' }),
    ).rejects.toThrow(ForbiddenException);

    // 4. Ordinary MD cannot promote anyone into a peer MD account
    await expect(
      new UsersService({} as DatabaseService, redis, audit).approveEmployee(mdActor, 'target-md', { decision: 'active', role: 'md' }),
    ).rejects.toThrow(ForbiddenException);

    // 5. All 6 non-MD roles succeed once email is verified and MD approves
    const nonMdRoles: RoleCode[] = ['factory-manager', 'supervisor', 'operator', 'qc-inspector', 'store-dispatch', 'packing-staff'];
    for (const role of nonMdRoles) {
      const okClient = {
        query: jest.fn()
          .mockResolvedValueOnce({ rows: [] }) // lockTargetScopeFactories
          .mockResolvedValueOnce({ rows: [{ role_code: 'operator', account_status: 'pending', email: 'verified@example.test' }] })
          .mockResolvedValueOnce({ rowCount: 1, rows: [] }),
      };
      const okDb = {
        withTransaction: jest.fn(async (cb: (c: typeof okClient) => Promise<unknown>) => cb(okClient)),
        getSupabaseAdmin: () => ({
          auth: { admin: { getUserById: jest.fn().mockResolvedValue({ data: { user: { email_confirmed_at: '2026-12-01T00:00:00Z', email: 'verified@example.test' } }, error: null }) } },
        }),
      } as unknown as DatabaseService;
      const res = await new UsersService(okDb, redis, audit).approveEmployee(mdActor, `target-${role}`, { decision: 'active', role });
      expect(res.role).toBe(role);
      expect(res.accountStatus).toBe('active');
    }
  });

  it('validates HTTP /api/v1/auth/register and /api/v1/auth/resend-verification through Nest ValidationPipe and GlobalHttpExceptionFilter', async () => {
    const mockAuthService = {
      login: jest.fn(),
      register: jest.fn()
        .mockResolvedValueOnce({
          id: 'u-100',
          employeeId: 'EMP-BLR10',
          accountStatus: 'pending',
          verificationEmailSent: true,
          verificationWarning: null,
          message: 'Registration submitted.',
        })
        .mockRejectedValueOnce(
          new ForbiddenException({ errorCode: 'ERR_ENROLLMENT_REQUIRED', message: 'Employee enrollment could not be verified' }),
        ),
      resendVerification: jest.fn().mockResolvedValue({
        sent: true,
        message: 'If an account is awaiting email verification, a confirmation link has been sent.',
      }),
      refresh: jest.fn(),
      forgotPassword: jest.fn(),
      logout: jest.fn(),
    };

    const moduleRef = await Test.createTestingModule({
      controllers: [AuthController],
      providers: [{ provide: AuthService, useValue: mockAuthService }],
    }).compile();

    const app = moduleRef.createNestApplication();
    app.setGlobalPrefix('api/v1');
    app.useGlobalFilters(new GlobalHttpExceptionFilter());
    app.useGlobalPipes(new ValidationPipe({ whitelist: true, forbidNonWhitelisted: true, transform: true }));
    await app.listen(0, '127.0.0.1');

    try {
      const addr = app.getHttpServer().address() as { port: number };
      const base = `http://127.0.0.1:${addr.port}/api/v1`;

      // Rejects unauthorized role privilege escalation in DTO
      const badRoleRes = await fetch(`${base}/auth/register`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          organizationCode: 'ORG-STITCH-DEMO',
          factoryCode: 'FAC-BLR-2',
          employeeId: 'EMP-MD99',
          name: 'Privilege Probe',
          email: 'probe@example.test',
          password: 'FixtureOnly99!',
          requestedRole: 'md',
        }),
      });
      expect(badRoleRes.status).toBe(400);

      // Valid multi-factory code registration succeeds
      const okRes = await fetch(`${base}/auth/register`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          organizationCode: 'ORG-STITCH-DEMO',
          factoryCode: 'FAC-BLR-2',
          employeeId: 'EMP-BLR10',
          name: 'Arun Worker',
          email: 'arun@example.test',
          password: 'FixtureOnly99!',
          requestedRole: 'operator',
        }),
      });
      expect(okRes.status).toBe(201);
      const okJson = await okRes.json();
      expect(okJson.employeeId).toBe('EMP-BLR10');

      // Uniform ERR_ENROLLMENT_REQUIRED contract
      const errRes = await fetch(`${base}/auth/register`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          organizationCode: 'ORG-UNKNOWN',
          factoryCode: 'FAC-NONE',
          employeeId: 'EMP-000',
          name: 'Unknown',
          email: 'none@example.test',
          password: 'FixtureOnly99!',
        }),
      });
      expect(errRes.status).toBe(403);
      const errJson = await errRes.json();
      expect(errJson.errorCode).toBe('ERR_ENROLLMENT_REQUIRED');

      // Resend verification endpoint works cleanly
      const resendRes = await fetch(`${base}/auth/resend-verification`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ email: 'arun@example.test' }),
      });
      expect(resendRes.status).toBe(201);
    } finally {
      await app.close();
    }
  });

  it('verifies login across all 7 roles while blocking unverified emails and pending accounts', async () => {
    const allRoles: RoleCode[] = ['md', 'factory-manager', 'supervisor', 'operator', 'qc-inspector', 'store-dispatch', 'packing-staff'];
    const audit = { record: jest.fn().mockResolvedValue(undefined) } as unknown as AuditService;

    // 1. Blocks unverified email
    const unverifiedAuthDb = {
      query: jest.fn(),
      getSupabasePublic: () => ({
        auth: {
          signInWithPassword: jest.fn().mockResolvedValue({
            data: { user: { id: 'u-1', email_confirmed_at: null }, session: { access_token: 't', refresh_token: 'r', expires_at: 9999999999 } },
            error: null,
          }),
        },
      }),
    } as unknown as DatabaseService;
    await expect(
      new AuthService(unverifiedAuthDb, new RedisService(), audit).login({ email: 'u1@example.test', password: 'FixtureOnly99!' }),
    ).rejects.toThrow(ForbiddenException);

    // 2. Blocks pending account even if email is confirmed
    const pendingAuthDb = {
      query: jest.fn().mockResolvedValueOnce({
        rows: [{ id: 'u-2', organization_id: 'org-1', employee_id: 'EMP-2', name: 'Pending', role_code: 'operator', account_status: 'pending' }],
      }),
      getSupabasePublic: () => ({
        auth: {
          signInWithPassword: jest.fn().mockResolvedValue({
            data: { user: { id: 'u-2', email_confirmed_at: '2026-12-01T00:00:00Z' }, session: { access_token: 't', refresh_token: 'r', expires_at: 9999999999 } },
            error: null,
          }),
        },
      }),
    } as unknown as DatabaseService;
    await expect(
      new AuthService(pendingAuthDb, new RedisService(), audit).login({ email: 'u2@example.test', password: 'FixtureOnly99!' }),
    ).rejects.toThrow(ForbiddenException);

    // 3. Succeeds across all 7 active verified roles
    for (const role of allRoles) {
      const activeDb = {
        query: jest.fn().mockResolvedValueOnce({
          rows: [{ id: `id-${role}`, organization_id: 'org-1', employee_id: `EMP-${role}`, name: role, role_code: role, account_status: 'active' }],
        }),
        getSupabasePublic: () => ({
          auth: {
            signInWithPassword: jest.fn().mockResolvedValue({
              data: { user: { id: `id-${role}`, email_confirmed_at: '2026-12-01T00:00:00Z' }, session: { access_token: 'tok', refresh_token: 'ref', expires_at: 9999999999 } },
              error: null,
            }),
          },
        }),
      } as unknown as DatabaseService;
      const loginRes = await new AuthService(activeDb, new RedisService(), audit).login({
        email: ` ${role}@Example.Test `,
        password: 'FixtureOnly99!',
      });
      expect(loginRes.user.role).toBe(role);
    }
  });
});
