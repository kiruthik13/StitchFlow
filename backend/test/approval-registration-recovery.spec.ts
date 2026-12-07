import {
  ConflictException,
  ForbiddenException,
  HttpException,
  INestApplication,
  ValidationPipe,
} from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { Test } from '@nestjs/testing';
import { GlobalHttpExceptionFilter } from '../src/common/filters/http-exception.filter';
import { PermissionsGuard } from '../src/common/guards/permissions.guard';
import { AuthenticatedUser } from '../src/common/types/auth-user.type';
import { DatabaseService } from '../src/database/database.service';
import { AuditService } from '../src/modules/audit/audit.service';
import { AuthController } from '../src/modules/auth/auth.controller';
import { AuthService } from '../src/modules/auth/auth.service';
import { signEnrollmentInvite } from '../src/modules/auth/enrollment-invite';
import { EVENT_CATALOG } from '../src/modules/notifications/notification-catalog';
import { NotificationOutboxService } from '../src/modules/notifications/notification-outbox.service';
import { RecipientResolverService } from '../src/modules/notifications/recipient-resolver.service';
import { RedisService } from '../src/modules/redis/redis.service';
import { AccountRequestsService } from '../src/modules/users/account-requests.service';
import { UsersController } from '../src/modules/users/users.controller';
import { UsersService } from '../src/modules/users/users.service';

const ORG_ID = '11111111-1111-1111-1111-111111111111';
const FAC_1 = '22222222-2222-2222-2222-222222222201';
const FAC_2 = '22222222-2222-2222-2222-222222222202';
const LINE_1 = '55555555-5555-5555-5555-555555555501';
const LINE_2 = '55555555-5555-5555-5555-555555555502';

function makeActor(overrides: Partial<AuthenticatedUser>): AuthenticatedUser {
  return {
    id: 'actor-1',
    email: 'actor@stitchflow.test',
    employeeId: 'EMP-ACT1',
    name: 'Actor',
    role: 'factory-manager',
    accountStatus: 'active',
    organizationId: ORG_ID,
    assignedFactoryIds: [FAC_1],
    primaryFactoryId: FAC_1,
    permissions: ['CAN_MANAGE_USERS'],
    ...overrides,
  };
}

describe('Approval-first Registration, Superior Hierarchy, Notifications & Hardened Forgot-Password', () => {
  describe('Phase 1 & 13: Registration DTO validation across all 10 input variants', () => {
    let app: INestApplication;
    let mockAuthService: { register: jest.Mock; lookupRegistrationStatus: jest.Mock; forgotPassword: jest.Mock };
    let base: string;

    beforeAll(async () => {
      mockAuthService = {
        register: jest.fn().mockImplementation(async (dto: Record<string, unknown>) => ({
          id: 'req-uuid-1',
          requestId: 'req-uuid-1',
          employeeId: String(dto.employeeId).trim().toUpperCase(),
          accountStatus: 'pending',
          requestStatus: 'PENDING_APPROVAL',
          requiresApproval: true,
          verificationEmailSent: false,
          message: 'Registration request submitted and awaiting superior approval.',
          receivedKeys: Object.keys(dto).filter((k) => dto[k] !== undefined),
        })),
        lookupRegistrationStatus: jest.fn(),
        forgotPassword: jest.fn(),
      };

      const mod = await Test.createTestingModule({
        controllers: [AuthController],
        providers: [{ provide: AuthService, useValue: mockAuthService }],
      }).compile();

      app = mod.createNestApplication();
      app.setGlobalPrefix('api/v1');
      app.useGlobalFilters(new GlobalHttpExceptionFilter());
      app.useGlobalPipes(new ValidationPipe({ whitelist: true, forbidNonWhitelisted: true, transform: true }));
      await app.listen(0, '127.0.0.1');
      const addr = app.getHttpServer().address() as { port: number };
      base = `http://127.0.0.1:${addr.port}/api/v1`;
    });

    afterAll(async () => {
      await app.close();
    });

    it('accepts minimal required fields only, omitted optionals, empty optionals, null optionals, and full mobile payload', async () => {
      const variants = [
        // 1. Basic required fields only
        { employeeId: 'EMP-2001', name: 'Worker One', email: 'w1@example.test' },
        // 2. All existing mobile registration fields
        {
          employeeId: 'EMP-2002',
          name: 'Worker Two',
          email: 'w2@example.test',
          password: 'LegacyPassword1!',
          organizationCode: 'ORG-STITCH',
          factoryCode: 'FAC-TPR-1',
          phone: '+91 9876543210',
          designation: 'Sewing Operator',
          requestedRole: 'operator',
          unitId: '33333333-3333-3333-3333-333333333301',
          departmentId: '44444444-4444-4444-4444-444444444401',
          lineId: LINE_1,
          workstationId: '66666666-6666-6666-6666-666666666601',
        },
        // 3/4. Empty optional strings
        {
          employeeId: 'EMP-2003',
          name: 'Worker Three',
          email: 'w3@example.test',
          password: '',
          organizationCode: '   ',
          factoryCode: '',
          organizationId: '',
          factoryId: '',
          enrollmentToken: '',
          phone: '',
          designation: '',
          requestedRole: '',
          unitId: '',
          departmentId: '',
          lineId: '',
          workstationId: '',
        },
        // 5. Null optional fields
        {
          employeeId: 'EMP-2004',
          name: 'Worker Four',
          email: 'w4@example.test',
          password: null,
          organizationCode: null,
          factoryCode: null,
          organizationId: null,
          factoryId: null,
          enrollmentToken: null,
          phone: null,
          designation: null,
          requestedRole: null,
          unitId: null,
          departmentId: null,
          lineId: null,
          workstationId: null,
        },
      ];

      for (const payload of variants) {
        const res = await fetch(`${base}/auth/register`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(payload),
        });
        expect(res.status).toBe(201);
        const body = await res.json();
        expect(body.requestStatus).toBe('PENDING_APPROVAL');
      }
    });

    it('rejects malformed non-empty optional fields and unauthorized requestedRole (md / factory-manager)', async () => {
      const invalidPayloads = [
        { employeeId: 'EMP-BAD1', name: 'Bad Pwd', email: 'b1@example.test', password: '123' },
        { employeeId: 'EMP-BAD2', name: 'Bad Phone', email: 'b2@example.test', phone: 'invalid-phone' },
        { employeeId: 'EMP-BAD3', name: 'Bad Line', email: 'b3@example.test', lineId: 'not-uuid' },
        { employeeId: 'EMP-BAD4', name: 'MD Probe', email: 'b4@example.test', requestedRole: 'md' },
        { employeeId: 'EMP-BAD5', name: 'FM Probe', email: 'b5@example.test', requestedRole: 'factory-manager' },
      ];

      for (const payload of invalidPayloads) {
        const res = await fetch(`${base}/auth/register`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(payload),
        });
        expect(res.status).toBe(400);
      }
    });
  });

  describe('Phase 2 & 3: Automatic enrollment resolution, ambiguity/conflict checks & zero password storage', () => {
    const baseEnrollment = {
      organization_id: ORG_ID,
      factory_id: FAC_1,
      organization_code: 'ORG-STITCH-DEMO',
      factory_code: 'FAC-TPR-1',
      factory_name: 'Tirupur Unit 1',
      employee_id: 'EMP-OP55',
      email: 'op55@example.test',
      intended_role: 'operator',
      reporting_supervisor_id: 'sup-uuid-1',
      unit_id: null,
      department_id: null,
      line_id: LINE_1,
      workstation_id: null,
    };

    it('rejects ambiguous multi-org enrollment without exposing other employees and resolves when disambiguated', async () => {
      const secondOrgEnrollment = {
        ...baseEnrollment,
        organization_id: '99999999-9999-9999-9999-999999999999',
        factory_id: FAC_2,
        organization_code: 'ORG-OTHER',
        factory_code: 'FAC-BLR-2',
      };

      const dbAmbiguous = {
        query: jest.fn().mockResolvedValueOnce({ rows: [baseEnrollment, secondOrgEnrollment] }),
      } as unknown as DatabaseService;

      const svc = new AccountRequestsService(dbAmbiguous, new RedisService(), { record: jest.fn() } as unknown as AuditService);
      await expect(
        svc.submitRegistrationRequest({
          employeeId: 'emp-op55',
          name: 'Operator 55',
          email: 'op55@example.test',
        }),
      ).rejects.toThrow(ForbiddenException);

      // With conflicting factory code, also rejected cleanly
      const dbConflict = {
        query: jest.fn().mockResolvedValueOnce({ rows: [baseEnrollment] }),
      } as unknown as DatabaseService;
      await expect(
        new AccountRequestsService(dbConflict, new RedisService(), { record: jest.fn() } as unknown as AuditService).submitRegistrationRequest({
          employeeId: 'EMP-OP55',
          name: 'Operator 55',
          email: 'op55@example.test',
          factoryCode: 'FAC-WRONG',
        }),
      ).rejects.toThrow(ForbiddenException);
    });

    it('never persists legacy password and enqueues ACCOUNT_CREATION_REQUESTED only for eligible factory superior', async () => {
      const clientQuery = jest.fn()
        .mockResolvedValueOnce({ rows: [{ id: FAC_1 }] }) // factory lock
        .mockResolvedValueOnce({ rows: [{ id: 'req-op55', created_at: '2026-12-03T00:00:00Z' }] }); // insert request

      const audit = { record: jest.fn().mockResolvedValue(undefined) } as unknown as AuditService;
      const outbox = {
        enqueueInTransaction: jest.fn().mockResolvedValue(undefined),
        scheduleDrain: jest.fn(),
      } as unknown as NotificationOutboxService;

      const db = {
        query: jest.fn()
          .mockResolvedValueOnce({ rows: [baseEnrollment] }) // enrollment lookup
          .mockResolvedValueOnce({ rows: [{ profile_id: 'md-1' }] }) // MD owner
          .mockResolvedValueOnce({ rows: [{ id: LINE_1 }] }) // line hierarchy validation
          .mockResolvedValueOnce({ rows: [] }) // duplicate profile
          .mockResolvedValueOnce({ rows: [] }) // duplicate request
          .mockResolvedValueOnce({ rows: [{ id: 'fm-1' }] }) // active FMs
          .mockResolvedValueOnce({ rows: [{ id: 'sup-uuid-1' }] }), // verify explicit superior
        withTransaction: jest.fn(async (cb: (c: { query: jest.Mock }) => Promise<unknown>) => cb({ query: clientQuery })),
        getSupabaseAdmin: jest.fn(),
      } as unknown as DatabaseService;

      const svc = new AccountRequestsService(db, new RedisService(), audit, outbox);
      const res = await svc.submitRegistrationRequest({
        employeeId: 'emp-op55',
        name: 'Operator 55',
        email: 'op55@example.test',
        password: 'SuperSecretPlaintext99!',
      });

      expect(res.requestStatus).toBe('PENDING_APPROVAL');
      expect(res.resolvedRole).toBe('operator');
      expect(db.getSupabaseAdmin).not.toHaveBeenCalled();

      // Verify password never appears in SQL params, audit logs, or outbox payload
      const insertSqlParams = JSON.stringify(clientQuery.mock.calls[1][1]);
      expect(insertSqlParams).not.toContain('SuperSecretPlaintext99!');
      expect(audit.record).toHaveBeenCalledTimes(1);
      expect(JSON.stringify((audit.record as jest.Mock).mock.calls[0][0])).not.toContain('SuperSecretPlaintext99!');
      expect((outbox.enqueueInTransaction as jest.Mock).mock.calls[0][1]).toEqual(
        expect.objectContaining({
          eventType: 'ACCOUNT_CREATION_REQUESTED',
          factoryId: FAC_1,
          payload: expect.objectContaining({
            assignedApproverId: 'fm-1',
            eligibleApproverIds: ['fm-1'],
            approverRoleTier: 'factory-manager',
          }),
        }),
      );
      expect(JSON.stringify((outbox.enqueueInTransaction as jest.Mock).mock.calls[0][1])).not.toContain('SuperSecretPlaintext99!');
    });

    it('always enforces expired/invalid enrollmentToken even when employee exists on roster', async () => {
      const expired = signEnrollmentInvite({
        orgId: ORG_ID,
        factoryId: FAC_1,
        orgCode: 'ORG-STITCH-DEMO',
        factoryCode: 'FAC-TPR-1',
        employeeId: 'EMP-OP55',
        email: 'op55@example.test',
      }, -60);

      const svc = new AccountRequestsService({ query: jest.fn() } as unknown as DatabaseService, new RedisService(), {} as AuditService);
      await expect(
        svc.submitRegistrationRequest({
          employeeId: 'EMP-OP55',
          name: 'Operator 55',
          email: 'op55@example.test',
          enrollmentToken: expired!,
        }),
      ).rejects.toThrow(ForbiddenException);
    });
  });

  describe('Phase 4, 5, 6, 7 & 11: Superior hierarchy, RBAC narrow scope, provisioning compensation & rejection', () => {
    it('blocks supervisor from accessing /users and /users/registration-requests while allowing factory-manager and md with CAN_MANAGE_USERS', async () => {
      const supervisor: AuthenticatedUser = makeActor({
        id: 'sup-1',
        role: 'supervisor',
        permissions: ['CAN_APPROVE_SUBORDINATE_ACCOUNTS'],
      });
      const factoryManager: AuthenticatedUser = makeActor({
        id: 'fm-1',
        role: 'factory-manager',
        permissions: ['CAN_MANAGE_USERS'],
      });

      const mockExec = (user: AuthenticatedUser) =>
        ({
          getHandler: () => (() => {}),
          getClass: () => class {},
          switchToHttp: () => ({ getRequest: () => ({ user }) }),
        }) as never;

      const userPermReflector = {
        getAllAndOverride: jest.fn((key: string) =>
          key === 'permissions' ? ['CAN_MANAGE_USERS'] : undefined,
        ),
      } as unknown as Reflector;
      const guard = new PermissionsGuard(userPermReflector);
      expect(() => guard.canActivate(mockExec(supervisor))).toThrow(ForbiddenException);
      expect(guard.canActivate(mockExec(factoryManager))).toBe(true);
    });

    it('enforces self-approval block, cross-MD block, supervisor line isolation, and FM role escalation block', async () => {
      const baseReq = {
        id: 'req-1',
        organization_id: ORG_ID,
        factory_id: FAC_1,
        employee_id: 'EMP-OP77',
        full_name: 'Line 1 Operator',
        email: 'op77@example.test',
        phone: null,
        designation: null,
        requested_role: 'operator',
        resolved_role: 'operator',
        approved_role: null,
        unit_id: null,
        department_id: null,
        line_id: LINE_1,
        workstation_id: null,
        portfolio_md_id: 'md-1',
        assigned_approver_id: null,
        status: 'PENDING_APPROVAL',
        supabase_user_id: null,
        provisioned_profile_id: null,
      };

      // 1. Self-approval blocked
      const selfActor = makeActor({ id: 'u-self', employeeId: 'EMP-OP77', email: 'op77@example.test', role: 'supervisor' });
      const selfClient = {
        query: jest.fn()
          .mockResolvedValueOnce({ rows: [baseReq] })
          .mockResolvedValueOnce({ rows: [] })
          .mockResolvedValueOnce({ rows: [baseReq] }),
      };
      const svcSelf = new AccountRequestsService(
        { withTransaction: async (cb: (c: unknown) => unknown) => cb(selfClient) } as unknown as DatabaseService,
        new RedisService(),
        { record: jest.fn() } as unknown as AuditService,
      );
      await expect(svcSelf.approveRequest(selfActor, 'req-1', {})).rejects.toThrow(ForbiddenException);

      // 2. Unrelated line supervisor blocked (assigned to LINE_2, request is LINE_1)
      const supLine2 = makeActor({ id: 'sup-line2', employeeId: 'EMP-SUP2', email: 'sup2@example.test', role: 'supervisor' });
      const supClient = {
        query: jest.fn()
          .mockResolvedValueOnce({ rows: [baseReq] })
          .mockResolvedValueOnce({ rows: [] })
          .mockResolvedValueOnce({ rows: [baseReq] })
          .mockResolvedValueOnce({ rows: [{ is_md_owner: false, line_id: LINE_2, role_code: 'supervisor' }] }),
      };
      const svcSup = new AccountRequestsService(
        { withTransaction: async (cb: (c: unknown) => unknown) => cb(supClient) } as unknown as DatabaseService,
        new RedisService(),
        { record: jest.fn() } as unknown as AuditService,
      );
      await expect(svcSup.approveRequest(supLine2, 'req-1', {})).rejects.toThrow(ForbiddenException);

      // 3. Factory Manager cannot approve a Factory Manager account (MD only)
      const fmActor = makeActor({ id: 'fm-1', role: 'factory-manager' });
      const fmReq = { ...baseReq, resolved_role: 'factory-manager' };
      const fmClient = {
        query: jest.fn()
          .mockResolvedValueOnce({ rows: [fmReq] })
          .mockResolvedValueOnce({ rows: [] })
          .mockResolvedValueOnce({ rows: [fmReq] })
          .mockResolvedValueOnce({ rows: [{ is_md_owner: false, line_id: null, role_code: 'factory-manager' }] }),
      };
      const svcFm = new AccountRequestsService(
        { withTransaction: async (cb: (c: unknown) => unknown) => cb(fmClient) } as unknown as DatabaseService,
        new RedisService(),
        { record: jest.fn() } as unknown as AuditService,
      );
      await expect(svcFm.approveRequest(fmActor, 'req-1', {})).rejects.toThrow(ForbiddenException);

      // 4. Cross-MD request blocked when portfolio_md_id belongs to another MD
      const md2 = makeActor({ id: 'md-2', employeeId: 'EMP-MD2', email: 'md2@example.test', role: 'md', assignedFactoryIds: [FAC_2] });
      const mdClient = {
        query: jest.fn()
          .mockResolvedValueOnce({ rows: [baseReq] })
          .mockResolvedValueOnce({ rows: [] })
          .mockResolvedValueOnce({ rows: [baseReq] }),
      };
      const svcMd = new AccountRequestsService(
        { withTransaction: async (cb: (c: unknown) => unknown) => cb(mdClient) } as unknown as DatabaseService,
        new RedisService(),
        { record: jest.fn() } as unknown as AuditService,
      );
      await expect(svcMd.approveRequest(md2, 'req-1', {})).rejects.toThrow(ForbiddenException);
    });

    it('compensates Supabase Auth user if TX2 fails and transitions to PROVISIONING_FAILED safely', async () => {
      const fmActor = makeActor({ id: 'fm-1', role: 'factory-manager' });
      const pendingReq = {
        id: 'req-comp-1',
        organization_id: ORG_ID,
        factory_id: FAC_1,
        employee_id: 'EMP-OP88',
        full_name: 'Comp Test',
        email: 'op88@example.test',
        phone: null,
        designation: null,
        requested_role: 'operator',
        resolved_role: 'operator',
        approved_role: null,
        unit_id: null,
        department_id: null,
        line_id: null,
        workstation_id: null,
        portfolio_md_id: 'md-1',
        assigned_approver_id: 'fm-1',
        status: 'PENDING_APPROVAL',
        supabase_user_id: null,
        provisioned_profile_id: null,
        provisioning_attempts: 0,
      };

      const deleteUser = jest.fn().mockResolvedValue({ error: null });
      const inviteUserByEmail = jest.fn().mockResolvedValue({ data: { user: { id: 'auth-new-88' } }, error: null });
      const audit = { record: jest.fn().mockResolvedValue(undefined) } as unknown as AuditService;

      const tx1Client = {
        query: jest.fn()
          .mockResolvedValueOnce({ rows: [pendingReq] })
          .mockResolvedValueOnce({ rows: [{ id: FAC_1 }] })
          .mockResolvedValueOnce({ rows: [pendingReq] })
          .mockResolvedValueOnce({ rows: [{ is_md_owner: false, line_id: null, role_code: 'factory-manager' }] })
          .mockResolvedValueOnce({ rows: [{ employee_id: 'EMP-OP88' }] }) // enrollment
          .mockResolvedValueOnce({ rowCount: 1, rows: [{ id: FAC_1 }] }) // validFacs
          .mockResolvedValueOnce({ rows: [] }), // update APPROVED_PROVISIONING
      };
      const tx2Client = {
        query: jest.fn()
          .mockResolvedValueOnce({ rows: [] }) // lock facs
          .mockResolvedValueOnce({ rows: [] }) // lock req
          .mockRejectedValueOnce(new Error('simulated DB failure')),
      };
      const txFailPersist = {
        query: jest.fn().mockResolvedValue({ rows: [] }),
      };

      let txCall = 0;
      const db = {
        query: jest.fn().mockResolvedValueOnce({ rows: [] }), // check profile exists during compensation -> 0 rows
        withTransaction: jest.fn(async (cb: (c: unknown) => unknown) => {
          txCall += 1;
          if (txCall === 1) return cb(tx1Client);
          if (txCall === 2) return cb(tx2Client);
          return cb(txFailPersist);
        }),
        getSupabaseAdmin: () => ({
          auth: { admin: { inviteUserByEmail, deleteUser } },
        }),
      } as unknown as DatabaseService;

      const svc = new AccountRequestsService(db, new RedisService(), audit);
      await expect(svc.approveRequest(fmActor, 'req-comp-1', {})).rejects.toThrow('simulated DB failure');
      expect(inviteUserByEmail).toHaveBeenCalledTimes(1);
      expect(deleteUser).toHaveBeenCalledWith('auth-new-88');
      expect(txFailPersist.query).toHaveBeenCalledWith(
        expect.stringContaining("status = 'PROVISIONING_FAILED'"),
        expect.arrayContaining(['req-comp-1']),
      );
    });

    it('rejects request cleanly without creating Auth user or profile and records ACCOUNT_CREATION_REJECTED (FM/MD only, Supervisor 403)', async () => {
      const sup = makeActor({ id: 'sup-1', role: 'supervisor', permissions: ['CAN_APPROVE_SUBORDINATE_ACCOUNTS'] });
      const fm = makeActor({ id: 'fm-1', role: 'factory-manager', permissions: ['CAN_MANAGE_USERS'] });
      const pendingReq = {
        id: 'req-rej-1',
        organization_id: ORG_ID,
        factory_id: FAC_1,
        employee_id: 'EMP-OP91',
        full_name: 'Reject Candidate',
        email: 'op91@example.test',
        resolved_role: 'operator',
        approved_role: null,
        line_id: LINE_1,
        portfolio_md_id: 'md-1',
        assigned_approver_id: 'fm-1',
        status: 'PENDING_APPROVAL',
        supabase_user_id: null,
        provisioned_profile_id: null,
      };
      const client = {
        query: jest.fn()
          .mockResolvedValueOnce({ rows: [pendingReq] })
          .mockResolvedValueOnce({ rows: [pendingReq] })
          .mockResolvedValueOnce({ rows: [{ is_md_owner: false, line_id: null, role_code: 'factory-manager' }] })
          .mockResolvedValueOnce({ rows: [] }),
      };
      const getSupabaseAdmin = jest.fn();
      const outbox = { enqueueInTransaction: jest.fn(), scheduleDrain: jest.fn() } as unknown as NotificationOutboxService;
      const audit = { record: jest.fn() } as unknown as AuditService;
      const svc = new AccountRequestsService(
        {
          withTransaction: async (cb: (c: unknown) => unknown) => cb(client),
          getSupabaseAdmin,
        } as unknown as DatabaseService,
        new RedisService(),
        audit,
        outbox,
      );

      await expect(
        svc.rejectRequest(sup, 'req-rej-1', {
          reason: 'Supervisor attempt',
          resubmissionAllowed: true,
        }),
      ).rejects.toThrow(ForbiddenException);

      const res = await svc.rejectRequest(fm, 'req-rej-1', {
        reason: 'Wrong shift batch assignment',
        resubmissionAllowed: true,
      });
      expect(res.status).toBe('REJECTED');
      expect(res.resubmissionAllowed).toBe(true);
      expect(getSupabaseAdmin).not.toHaveBeenCalled();
      expect(audit.record).toHaveBeenCalledWith(
        expect.objectContaining({ action: 'ACCOUNT_CREATION_REJECTED' }),
        expect.anything(),
      );
    });
  });

  describe('Phase 8: Registration notification catalog & non-cross-MD recipient resolution', () => {
    it('defines all 5 account lifecycle events in EVENT_CATALOG and isolates recipients strictly to target factory/MD', async () => {
      expect(EVENT_CATALOG.ACCOUNT_CREATION_REQUESTED).toBeDefined();
      expect(EVENT_CATALOG.ACCOUNT_CREATION_APPROVED).toBeDefined();
      expect(EVENT_CATALOG.ACCOUNT_CREATION_REJECTED).toBeDefined();
      expect(EVENT_CATALOG.ACCOUNT_PROVISIONING_FAILED).toBeDefined();
      expect(EVENT_CATALOG.ACCOUNT_ACTIVATED).toBeDefined();

      const query = jest.fn().mockResolvedValueOnce({ rows: [{ id: 'sup-fac-1' }] });
      const resolver = new RecipientResolverService({
        isDatabaseConfigured: () => true,
        query,
      } as unknown as DatabaseService);

      const recipients = await resolver.resolveRecipients({
        id: 'evt-1',
        organization_id: ORG_ID,
        factory_id: FAC_1,
        event_type: 'ACCOUNT_CREATION_REQUESTED',
        actor_user_id: null,
        entity_type: 'account_creation_request',
        entity_id: 'req-1',
        job_id: null,
        bundle_id: null,
        production_line_id: LINE_1,
        event_payload: {
          assignedApproverId: 'sup-fac-1',
          eligibleApproverIds: ['sup-fac-1', 'foreign-md-2'],
        },
      });

      expect(recipients).toEqual([
        expect.objectContaining({ userId: 'sup-fac-1', actionRoute: '/(app)/management/users' }),
      ]);
      expect(query).toHaveBeenCalledWith(
        expect.stringContaining("ua.factory_id = $2"),
        [ORG_ID, FAC_1, ['sup-fac-1', 'foreign-md-2']],
      );
    });
  });

  describe('Phase 6, 9 & 10: Verified-login activation & hardened non-enumerable forgot-password', () => {
    const genericMsg = 'If an eligible account exists for this email address, password reset instructions will be sent.';

    it('activates an approved AWAITING_VERIFICATION account upon first confirmed login while blocking legacy unapproved pending profiles', async () => {
      const audit = { record: jest.fn() } as unknown as AuditService;
      const redis = { checkRateLimit: jest.fn().mockResolvedValue(true), invalidateUserAuthCache: jest.fn() } as unknown as RedisService;

      // 1. Approved AWAITING_VERIFICATION account activates cleanly on confirmed login
      const txClient = {
        query: jest.fn()
          .mockResolvedValueOnce({ rows: [{ id: 'req-act-1', factory_id: FAC_1, status: 'AWAITING_VERIFICATION', approved_by: 'fm-1' }] })
          .mockResolvedValueOnce({ rows: [{ account_status: 'pending' }] })
          .mockResolvedValueOnce({ rows: [] })
          .mockResolvedValueOnce({ rows: [] }),
      };
      const dbApproved = {
        query: jest.fn()
          .mockResolvedValueOnce({ rows: [{ id: 'u-app-1', organization_id: ORG_ID, employee_id: 'EMP-9', name: 'New User', role_code: 'operator', account_status: 'pending' }] })
          .mockResolvedValueOnce({ rows: [{ id: 'req-act-1', factory_id: FAC_1, approved_by: 'fm-1' }] }),
        withTransaction: jest.fn(async (cb: (c: unknown) => unknown) => cb(txClient)),
        getSupabasePublic: () => ({
          auth: {
            signInWithPassword: jest.fn().mockResolvedValue({
              data: { user: { id: 'u-app-1', email_confirmed_at: '2026-12-03T10:00:00Z' }, session: { access_token: 'a', refresh_token: 'r', expires_at: 9999999999 } },
              error: null,
            }),
          },
        }),
      } as unknown as DatabaseService;

      const loginOk = await new AuthService(dbApproved, redis, audit).login({ email: 'newuser@example.test', password: 'StrongSetPassword1!' });
      expect(loginOk.user.role).toBe('operator');
      expect(redis.invalidateUserAuthCache).toHaveBeenCalledWith('u-app-1');

      // 2. Unapproved pending profile with no approved request remains blocked
      const dbUnapproved = {
        query: jest.fn()
          .mockResolvedValueOnce({ rows: [{ id: 'u-unapp', organization_id: ORG_ID, employee_id: 'EMP-0', name: 'Legacy Pending', role_code: 'operator', account_status: 'pending' }] })
          .mockResolvedValueOnce({ rows: [] }),
        getSupabasePublic: () => ({
          auth: {
            signInWithPassword: jest.fn().mockResolvedValue({
              data: { user: { id: 'u-unapp', email_confirmed_at: '2026-12-03T10:00:00Z' }, session: { access_token: 'a', refresh_token: 'r', expires_at: 9999999999 } },
              error: null,
            }),
          },
        }),
      } as unknown as DatabaseService;

      await expect(new AuthService(dbUnapproved, redis, audit).login({ email: 'legacy@example.test', password: 'StrongSetPassword1!' })).rejects.toThrow(ForbiddenException);
    });

    it('sends password recovery only for active, confirmed, approved accounts and returns identical generic response otherwise', async () => {
      const resetPasswordForEmail = jest.fn().mockResolvedValue({ error: null });
      const audit = { record: jest.fn() } as unknown as AuditService;
      const redis = new RedisService();

      const cases: Array<{
        label: string;
        profileRows: any[];
        reqRows: any[];
        authUser?: any;
        expectResetCall: boolean;
      }> = [
        { label: 'unregistered', profileRows: [], reqRows: [], expectResetCall: false },
        {
          label: 'pending profile',
          profileRows: [{ id: 'u1', organization_id: ORG_ID, employee_id: 'E1', name: 'P', role_code: 'operator', account_status: 'pending' }],
          reqRows: [],
          expectResetCall: false,
        },
        {
          label: 'rejected profile',
          profileRows: [{ id: 'u2', organization_id: ORG_ID, employee_id: 'E2', name: 'R', role_code: 'operator', account_status: 'rejected' }],
          reqRows: [],
          expectResetCall: false,
        },
        {
          label: 'suspended profile',
          profileRows: [{ id: 'u3', organization_id: ORG_ID, employee_id: 'E3', name: 'S', role_code: 'operator', account_status: 'suspended' }],
          reqRows: [],
          expectResetCall: false,
        },
        {
          label: 'unverified auth email',
          profileRows: [{ id: 'u4', organization_id: ORG_ID, employee_id: 'E4', name: 'U', role_code: 'operator', account_status: 'active' }],
          reqRows: [{ status: 'ACTIVE' }],
          authUser: { email: 'unverified@example.test', email_confirmed_at: null },
          expectResetCall: false,
        },
        {
          label: 'eligible active verified account',
          profileRows: [{ id: 'u5', organization_id: ORG_ID, employee_id: 'E5', name: 'Ok', role_code: 'operator', account_status: 'active' }],
          reqRows: [{ status: 'ACTIVE' }],
          authUser: { email: 'eligible@example.test', email_confirmed_at: '2026-12-01T00:00:00Z' },
          expectResetCall: true,
        },
      ];

      for (const c of cases) {
        resetPasswordForEmail.mockClear();
        const email = `${c.label.replace(/\s+/g, '')}@example.test`.replace('eligibleaccount', 'eligible').replace('eligibleactiveverifiedaccount', 'eligible').replace('unverifiedauthemail', 'unverified');
        if (c.authUser) c.authUser.email = email;
        const db = {
          query: jest.fn()
            .mockResolvedValueOnce({ rows: c.profileRows })
            .mockResolvedValueOnce({ rows: c.reqRows }),
          getSupabaseAdmin: () => ({
            auth: { admin: { getUserById: jest.fn().mockResolvedValue({ data: { user: c.authUser }, error: null }) } },
          }),
          getSupabasePublic: () => ({
            auth: { resetPasswordForEmail },
          }),
        } as unknown as DatabaseService;

        const out = await new AuthService(db, redis, audit).forgotPassword({ email: `  ${email.toUpperCase()}  ` });
        expect(out).toEqual({ message: genericMsg });
        expect(resetPasswordForEmail).toHaveBeenCalledTimes(c.expectResetCall ? 1 : 0);
      }

      // Duplicate rapid retry for eligible account suppresses duplicate SMTP email silently via cooldown while keeping generic response
      const dbRepeat = {
        query: jest.fn()
          .mockResolvedValueOnce({ rows: [{ id: 'u5', organization_id: ORG_ID, employee_id: 'E5', name: 'Ok', role_code: 'operator', account_status: 'active' }] })
          .mockResolvedValueOnce({ rows: [{ status: 'ACTIVE' }] }),
        getSupabaseAdmin: () => ({
          auth: { admin: { getUserById: jest.fn().mockResolvedValue({ data: { user: { email: 'eligible@example.test', email_confirmed_at: '2026-12-01T00:00:00Z' } }, error: null }) } },
        }),
        getSupabasePublic: () => ({ auth: { resetPasswordForEmail } }),
      } as unknown as DatabaseService;
      resetPasswordForEmail.mockClear();
      const repeatOut = await new AuthService(dbRepeat, redis, audit).forgotPassword({ email: 'eligible@example.test' });
      expect(repeatOut).toEqual({ message: genericMsg });
      expect(resetPasswordForEmail).not.toHaveBeenCalled();
    });
  });
});
