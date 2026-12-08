import * as fs from 'fs';
import * as path from 'path';
import { ExecutionContext, ForbiddenException, ConflictException, ServiceUnavailableException, UnauthorizedException } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { createClient } from '@supabase/supabase-js';
import { Client } from 'pg';
import { AccountRequestsService } from '../src/modules/users/account-requests.service';
import { AuditService } from '../src/modules/audit/audit.service';
import { JwtAuthGuard } from '../src/common/guards/jwt-auth.guard';
import { DatabaseService } from '../src/database/database.service';
import { RedisService } from '../src/modules/redis/redis.service';
import { AuthenticatedUser } from '../src/common/types/auth-user.type';

function resolveEnvVar(name: string): string | null {
  if (process.env[name]) return process.env[name]!;
  const envPath = path.resolve(__dirname, '../.env');
  if (!fs.existsSync(envPath)) return null;
  const line = fs
    .readFileSync(envPath, 'utf8')
    .split(/\r?\n/)
    .find((l) => l.startsWith(`${name}=`));
  if (!line) return null;
  return line.slice(name.length + 1).trim().replace(/^["']|["']$/g, '');
}

const DB_URL = resolveEnvVar('DATABASE_URL');
const SUPABASE_URL = resolveEnvVar('SUPABASE_URL');
const SUPABASE_SERVICE_ROLE_KEY = resolveEnvVar('SUPABASE_SERVICE_ROLE_KEY');
const SUPABASE_ANON_KEY = resolveEnvVar('SUPABASE_ANON_KEY');
if (SUPABASE_URL && !process.env.SUPABASE_URL) process.env.SUPABASE_URL = SUPABASE_URL;
if (SUPABASE_SERVICE_ROLE_KEY && !process.env.SUPABASE_SERVICE_ROLE_KEY) {
  process.env.SUPABASE_SERVICE_ROLE_KEY = SUPABASE_SERVICE_ROLE_KEY;
}
if (SUPABASE_ANON_KEY && !process.env.SUPABASE_ANON_KEY) process.env.SUPABASE_ANON_KEY = SUPABASE_ANON_KEY;
const ORG_ID = '11111111-1111-1111-1111-111111111111';
const FAC_TPR_1 = '22222222-2222-2222-2222-222222222201';
const FAC_BLR_2 = '22222222-2222-2222-2222-222222222202';
const MD01_ID = '307db93c-58d2-423a-87f3-b5d85341170c';
const MD03_ID = 'd5170adb-e8d1-4f03-b337-a0a9bfa73e36';

const describeIfDb = DB_URL ? describe : describe.skip;

describeIfDb('Live PostgreSQL Integration: Direct Invite SQL & Multi-MD Portfolio Isolation', () => {
  let client: Client;

  beforeAll(async () => {
    client = new Client({
      connectionString: DB_URL!,
      ssl: DB_URL!.includes('supabase.') || DB_URL!.includes('sslmode=require')
        ? { rejectUnauthorized: false }
        : undefined,
    });
    await client.connect();
  });

  afterAll(async () => {
    if (client) {
      await client.end();
    }
  });

  it('executes the exact inviteEmployeeDirectly factory ownership SQL against live PostgreSQL for MD01 and MD03', async () => {
    const sql = `
      SELECT f.id, md_ua.profile_id AS portfolio_md_id
      FROM public.factories f
      JOIN public.user_assignments actor_ua
        ON actor_ua.profile_id = $3 AND actor_ua.factory_id = f.id AND actor_ua.is_active = TRUE
      LEFT JOIN public.user_assignments md_ua
        ON md_ua.factory_id = f.id AND md_ua.is_active = TRUE AND md_ua.is_md_owner = TRUE
      WHERE f.id = $1 AND f.organization_id = $2 AND f.is_active = TRUE
        AND ($4::text <> 'md' OR actor_ua.is_md_owner = TRUE)
    `;

    const md01Own = await client.query(sql, [FAC_TPR_1, ORG_ID, MD01_ID, 'md']);
    expect(md01Own.rows).toEqual([{ id: FAC_TPR_1, portfolio_md_id: MD01_ID }]);

    const md01Cross = await client.query(sql, [FAC_BLR_2, ORG_ID, MD01_ID, 'md']);
    expect(md01Cross.rows).toEqual([]);

    const md03Own = await client.query(sql, [FAC_BLR_2, ORG_ID, MD03_ID, 'md']);
    expect(md03Own.rows).toEqual([{ id: FAC_BLR_2, portfolio_md_id: MD03_ID }]);

    const md03Cross = await client.query(sql, [FAC_TPR_1, ORG_ID, MD03_ID, 'md']);
    expect(md03Cross.rows).toEqual([]);
  });

  it('validates full inviteEmployeeDirectly DB transaction (enrollment upsert, request insert, triggers, duplicate block) inside ROLLBACK', async () => {
    await client.query('BEGIN');
    try {
      const syntheticAuthId = 'eeeeeeee-eeee-4eee-8eee-eeeeeeeeee99';

      const fakeDb = {
        query: (sql: string, params?: unknown[]) => client.query(sql, params),
        withTransaction: async <T>(cb: (c: Client) => Promise<T>): Promise<T> => {
          await client.query('SAVEPOINT sp_tx');
          try {
            const out = await cb(client);
            await client.query('RELEASE SAVEPOINT sp_tx');
            return out;
          } catch (err) {
            await client.query('ROLLBACK TO SAVEPOINT sp_tx');
            throw err;
          }
        },
        getSupabaseAdmin: () => ({
          auth: {
            admin: {
              inviteUserByEmail: jest.fn(async (email: string) => {
                await client.query(
                  `INSERT INTO auth.users (id, email, aud, role) VALUES ($1, $2, 'authenticated', 'authenticated') ON CONFLICT (id) DO NOTHING`,
                  [syntheticAuthId, email],
                );
                return {
                  data: { user: { id: syntheticAuthId } },
                  error: null,
                };
              }),
              updateUserById: jest.fn(async (uid: string, attrs: { email?: string }) => {
                if (attrs.email) {
                  await client.query(`UPDATE auth.users SET email = $2, banned_until = NOW() + INTERVAL '100 years' WHERE id = $1`, [
                    uid,
                    attrs.email,
                  ]);
                }
                return { data: { user: { id: uid, email: attrs.email } }, error: null };
              }),
            },
          },
        }),
      } as unknown as DatabaseService;

      const redis = {
        get: jest.fn().mockResolvedValue(null),
        set: jest.fn().mockResolvedValue(undefined),
        del: jest.fn().mockResolvedValue(undefined),
        checkRateLimit: jest.fn().mockResolvedValue(true),
        invalidateUserAuthCache: jest.fn().mockResolvedValue(undefined),
      } as unknown as RedisService;

      const audit = new AuditService(fakeDb);
      const service = new AccountRequestsService(fakeDb, redis, audit);

      const md03: AuthenticatedUser = {
        id: MD03_ID,
        organizationId: ORG_ID,
        assignedFactoryIds: [FAC_BLR_2],
        primaryFactoryId: FAC_BLR_2,
        role: 'md',
        accountStatus: 'active',
        employeeId: 'EMP-MD03',
        email: 'kiruthikbairavan12@gmail.com',
        name: 'kiruthik chidambaram',
        permissions: ['CAN_MANAGE_USERS'],
      };

      // 1. Cross-factory invite by MD03 into FAC-TPR-1 is rejected
      await expect(
        service.inviteEmployeeDirectly(md03, {
          employeeId: 'EMP-BLR-TEST1',
          fullName: 'Test Operator',
          email: 'blr.test1@stitchflow.test',
          factoryId: FAC_TPR_1,
          role: 'operator',
        }),
      ).rejects.toThrow(ForbiddenException);

      // 2. Authorized invite by MD03 into FAC-BLR-2 inserts enrollment + request + audit row cleanly
      const created = await service.inviteEmployeeDirectly(md03, {
        employeeId: 'EMP-BLR-TEST1',
        fullName: 'Test Operator',
        email: 'blr.test1@stitchflow.test',
        factoryId: FAC_BLR_2,
        role: 'operator',
      });
      expect(created.status).toBe('AWAITING_VERIFICATION');

      // 3. Duplicate invite for same Employee ID / email is blocked with ConflictException
      await expect(
        service.inviteEmployeeDirectly(md03, {
          employeeId: 'EMP-BLR-TEST1',
          fullName: 'Test Operator',
          email: 'blr.test1@stitchflow.test',
          factoryId: FAC_BLR_2,
          role: 'operator',
        }),
      ).rejects.toThrow(ConflictException);

      // 4. Cross-portfolio conflict: MD03 using email already pending under MD01 (EMP-1346) gets 409 ERR_CROSS_PORTFOLIO_CONFLICT without leaking MD01 details
      try {
        await service.inviteEmployeeDirectly(md03, {
          employeeId: 'EMP-1044',
          fullName: 'Test 1044',
          email: 'kiruthikchidambaram04@gmail.com',
          factoryId: FAC_BLR_2,
          role: 'operator',
        });
        fail('Expected ConflictException');
      } catch (err: any) {
        expect(err).toBeInstanceOf(ConflictException);
        const resp = err.getResponse();
        expect(resp.errorCode).toBe('ERR_CROSS_PORTFOLIO_CONFLICT');
        expect(resp.message).not.toContain('EMP-1346');
        expect(resp.message).not.toContain('FAC-TPR-1');
      }

      // 5. Same-portfolio pending request -> cancelRequest -> legitimate email reuse succeeds
      await client.query(
        `INSERT INTO public.account_creation_requests (
           organization_id, factory_id, employee_id, full_name, email,
           requested_role, resolved_role, portfolio_md_id, status, enrollment_verified
         ) VALUES ($1, $2, 'EMP-BLR-PEND', 'Pending Emp', 'blr.pend@stitchflow.test', 'operator', 'operator', $3, 'PENDING_APPROVAL', TRUE)`,
        [ORG_ID, FAC_BLR_2, MD03_ID],
      );
      const pendRow = await client.query(`SELECT id FROM public.account_creation_requests WHERE employee_id = 'EMP-BLR-PEND'`);
      const pendId = pendRow.rows[0].id;

      // Cross-portfolio MD01 cannot cancel MD03's pending request
      const md01: AuthenticatedUser = {
        id: MD01_ID,
        organizationId: ORG_ID,
        assignedFactoryIds: [FAC_TPR_1],
        primaryFactoryId: FAC_TPR_1,
        role: 'md',
        accountStatus: 'active',
        employeeId: 'EMP-MD01',
        email: 'md@stitchflow.dev',
        name: 'Aravind Krishnamurthy',
        permissions: ['CAN_MANAGE_USERS'],
      };
      await expect(service.cancelRequest(md01, pendId, { reason: 'Cross MD attempt' })).rejects.toThrow(ForbiddenException);

      // Same-portfolio MD03 cancels request -> email becomes eligible again
      const cancelled = await service.cancelRequest(md03, pendId, { reason: 'Re-registering' });
      expect(cancelled.status).toBe('EXPIRED');

      const eligAfterCancel = await service.checkReRegistrationEligibility(md03, {
        employeeId: 'EMP-BLR-NEW',
        email: 'blr.pend@stitchflow.test',
        factoryId: FAC_BLR_2,
      });
      expect(eligAfterCancel.eligible).toBe(true);

      // 6. Close account preserves profile + audit history, invalidates cache, and releases email immediately with 202612070030 applied
      const closeRes = await service.closeEmployeeAccount(md03, syntheticAuthId, { reason: 'Left factory' });
      expect(closeRes.closed).toBe(true);
      expect(closeRes.pendingSchemaClosure).toBe(false);
      expect(closeRes.emailReleasedForReuse).toBe(true);
      expect(redis.invalidateUserAuthCache).toHaveBeenCalledWith(syntheticAuthId);

      // 6b. Dry-run proposed migration 202612070030 inside ROLLBACK: idempotent re-closure transitions AWAITING_VERIFICATION -> CLOSED & releases email
      const migPath = path.resolve(
        __dirname,
        '../../supabase/migrations/202612070030_proposed_account_lifecycle_and_recovery.sql',
      );
      const migSql = fs
        .readFileSync(migPath, 'utf8')
        .replace(/^\s*BEGIN;\s*$/gm, '')
        .replace(/^\s*COMMIT;\s*$/gm, '');
      await client.query(migSql);

      const closeAfterMig = await service.closeEmployeeAccount(md03, syntheticAuthId, {
        reason: 'Idempotent closure after 0030',
      });
      expect(closeAfterMig.closed).toBe(true);
      expect(closeAfterMig.pendingSchemaClosure).toBe(false);
      expect(closeAfterMig.emailReleasedForReuse).toBe(true);

      const eligAfterClose = await service.checkReRegistrationEligibility(md03, {
        employeeId: 'EMP-BLR-REHIRED',
        email: 'blr.test1@stitchflow.test',
        factoryId: FAC_BLR_2,
      });
      expect(eligAfterClose.eligible).toBe(true);

      // 6c. NULL-safe check: AWAITING_VERIFICATION row with provisioned_profile_id = NULL is NOT silently bypassed
      await client.query(
        `INSERT INTO public.account_creation_requests (
           organization_id, factory_id, employee_id, full_name, email,
           requested_role, resolved_role, portfolio_md_id, status, enrollment_verified
         ) VALUES ($1, $2, 'EMP-BLR-NULLPROF', 'Null Prof', 'blr.nullprof@stitchflow.test', 'operator', 'operator', $3, 'PENDING_APPROVAL', TRUE)`,
        [ORG_ID, FAC_BLR_2, MD03_ID],
      );
      const eligNullProf = await service.checkReRegistrationEligibility(md03, {
        employeeId: 'EMP-BLR-NULLPROF',
        email: 'blr.nullprof@stitchflow.test',
        factoryId: FAC_BLR_2,
      });
      expect(eligNullProf.eligible).toBe(false);
      expect(eligNullProf.errorCode).toBe('ERR_DUPLICATE_REQUEST');

      // 6d. EMP-1346 (MD01) cancel -> EMP-1044 (MD03) email reuse workflow inside ROLLBACK
      const emp1346Req = await client.query(
        `SELECT id FROM public.account_creation_requests WHERE organization_id = $1 AND employee_id = 'EMP-1346' LIMIT 1`,
        [ORG_ID],
      );
      if (emp1346Req.rows.length > 0) {
        await service.cancelRequest(md01, emp1346Req.rows[0].id, { reason: 'Authorized cancellation for reuse test' });
        const elig1044 = await service.checkReRegistrationEligibility(md03, {
          employeeId: 'EMP-1044',
          email: 'kiruthikchidambaram04@gmail.com',
          factoryId: FAC_BLR_2,
        });
        expect(elig1044.eligible).toBe(true);
      }

      // 7. MD03 cannot close MD01's employee or run consistency audit outside scope
      const md01OpId = '448a9225-8a06-4c5f-a0b5-fb66cffe077c';
      await expect(service.closeEmployeeAccount(md03, md01OpId, { reason: 'Cross MD' })).rejects.toThrow(ForbiddenException);

      const auditSummary = await service.getConsistencyAudit(md03);
      expect(auditSummary.dryRun).toBe(true);
      expect(auditSummary.scopedFactoriesCount).toBe(1);
    } finally {
      await client.query('ROLLBACK');
    }
  }, 30000);

  it('surfaces Auth updateUserById failure as ServiceUnavailableException instead of returning emailReleasedForReuse: true', async () => {
    await client.query('BEGIN');
    try {
      const syntheticId = 'eeeeeeee-eeee-4eee-8eee-eeeeeeeeee98';
      await client.query(
        `INSERT INTO auth.users (id, email, aud, role) VALUES ($1, 'blr.authfail@stitchflow.test', 'authenticated', 'authenticated') ON CONFLICT (id) DO NOTHING`,
        [syntheticId],
      );
      await client.query(
        `INSERT INTO public.profiles (id, organization_id, employee_id, name, email, role_code, account_status)
         VALUES ($1, $2, 'EMP-BLR-AF1', 'Auth Fail Test', 'blr.authfail@stitchflow.test', 'operator', 'active')`,
        [syntheticId, ORG_ID],
      );
      await client.query(
        `INSERT INTO public.user_assignments (profile_id, factory_id, is_primary, is_active, is_md_owner)
         VALUES ($1, $2, TRUE, TRUE, FALSE)`,
        [syntheticId, FAC_BLR_2],
      );
      await client.query(
        `INSERT INTO public.employee_enrollment (organization_id, factory_id, employee_id, email, intended_role, is_active)
         VALUES ($1, $2, 'EMP-BLR-AF1', 'blr.authfail@stitchflow.test', 'operator', TRUE)`,
        [ORG_ID, FAC_BLR_2],
      );

      const fakeDb = {
        query: (sql: string, params?: unknown[]) => client.query(sql, params),
        withTransaction: async <T>(cb: (c: Client) => Promise<T>): Promise<T> => {
          await client.query('SAVEPOINT sp_tx_af');
          try {
            const out = await cb(client);
            await client.query('RELEASE SAVEPOINT sp_tx_af');
            return out;
          } catch (err) {
            await client.query('ROLLBACK TO SAVEPOINT sp_tx_af');
            throw err;
          }
        },
        getSupabaseAdmin: () => ({
          auth: {
            admin: {
              updateUserById: jest.fn().mockResolvedValue({
                data: { user: null },
                error: { message: 'Simulated Auth rate limit / outage' },
              }),
            },
          },
        }),
      } as unknown as DatabaseService;

      const redis = {
        invalidateUserAuthCache: jest.fn().mockResolvedValue(undefined),
        del: jest.fn().mockResolvedValue(undefined),
      } as unknown as RedisService;

      const service = new AccountRequestsService(fakeDb, redis, new AuditService(fakeDb));
      const md03: AuthenticatedUser = {
        id: MD03_ID,
        organizationId: ORG_ID,
        assignedFactoryIds: [FAC_BLR_2],
        primaryFactoryId: FAC_BLR_2,
        role: 'md',
        accountStatus: 'active',
        employeeId: 'EMP-MD03',
        email: 'kiruthikbairavan12@gmail.com',
        name: 'kiruthik chidambaram',
        permissions: ['CAN_MANAGE_USERS'],
      };

      await expect(service.closeEmployeeAccount(md03, syntheticId, { reason: 'Auth fail check' })).rejects.toThrow(
        ServiceUnavailableException,
      );
    } finally {
      await client.query('ROLLBACK');
    }
  }, 30000);

  it('performs non-destructive closure against real Supabase Auth without cascading profile deletion', async () => {
    if (!SUPABASE_URL || !SUPABASE_SERVICE_ROLE_KEY) {
      return;
    }

    const supabaseAdmin = createClient(SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY, {
      auth: { persistSession: false },
    });
    const testEmail = `sf.closure.${Date.now()}@example.com`;
    const created = await supabaseAdmin.auth.admin.createUser({
      email: testEmail,
      password: 'TempClosureTest!2026',
      email_confirm: true,
    });
    expect(created.error).toBeNull();
    const ephemeralUserId = created.data.user!.id;

    try {
      await client.query('BEGIN');
      await client.query(
        `INSERT INTO public.profiles (id, organization_id, employee_id, name, email, role_code, account_status)
         VALUES ($1, $2, 'EMP-BLR-REALAUTH', 'Real Auth Closure', $3, 'operator', 'active')`,
        [ephemeralUserId, ORG_ID, testEmail],
      );
      await client.query(
        `INSERT INTO public.user_assignments (profile_id, factory_id, is_primary, is_active, is_md_owner)
         VALUES ($1, $2, TRUE, TRUE, FALSE)`,
        [ephemeralUserId, FAC_BLR_2],
      );
      await client.query(
        `INSERT INTO public.employee_enrollment (organization_id, factory_id, employee_id, email, intended_role, is_active)
         VALUES ($1, $2, 'EMP-BLR-REALAUTH', $3, 'operator', TRUE)`,
        [ORG_ID, FAC_BLR_2, testEmail],
      );

      const fakeDb = {
        query: (sql: string, params?: unknown[]) => client.query(sql, params),
        withTransaction: async <T>(cb: (c: Client) => Promise<T>): Promise<T> => {
          await client.query('SAVEPOINT sp_tx_real');
          try {
            const out = await cb(client);
            await client.query('RELEASE SAVEPOINT sp_tx_real');
            return out;
          } catch (err) {
            await client.query('ROLLBACK TO SAVEPOINT sp_tx_real');
            throw err;
          }
        },
        getSupabaseAdmin: () => supabaseAdmin,
      } as unknown as DatabaseService;

      const redis = {
        invalidateUserAuthCache: jest.fn().mockResolvedValue(undefined),
        del: jest.fn().mockResolvedValue(undefined),
      } as unknown as RedisService;

      const service = new AccountRequestsService(fakeDb, redis, new AuditService(fakeDb));
      const md03: AuthenticatedUser = {
        id: MD03_ID,
        organizationId: ORG_ID,
        assignedFactoryIds: [FAC_BLR_2],
        primaryFactoryId: FAC_BLR_2,
        role: 'md',
        accountStatus: 'active',
        employeeId: 'EMP-MD03',
        email: 'kiruthikbairavan12@gmail.com',
        name: 'kiruthik chidambaram',
        permissions: ['CAN_MANAGE_USERS'],
      };

      // Obtain a real JWT before closure (when SUPABASE_ANON_KEY is available)
      let oldAccessToken: string | null = null;
      const guard = new JwtAuthGuard(new Reflector(), fakeDb);
      const makeCtx = (token: string): ExecutionContext =>
        ({
          getHandler: () => ({}),
          getClass: () => ({}),
          switchToHttp: () => ({
            getRequest: () => ({ headers: { authorization: `Bearer ${token}` } }),
          }),
        }) as unknown as ExecutionContext;

      if (SUPABASE_ANON_KEY) {
        const anonClient = createClient(SUPABASE_URL, SUPABASE_ANON_KEY, {
          auth: { persistSession: false },
        });
        const signIn = await anonClient.auth.signInWithPassword({
          email: testEmail,
          password: 'TempClosureTest!2026',
        });
        expect(signIn.error).toBeNull();
        oldAccessToken = signIn.data.session?.access_token ?? null;
        expect(oldAccessToken).toBeTruthy();
        await expect(guard.canActivate(makeCtx(oldAccessToken!))).resolves.toBe(true);
      }

      const closeRes = await service.closeEmployeeAccount(md03, ephemeralUserId, {
        reason: 'Real Supabase Auth non-destructive closure test',
      });
      expect(closeRes.closed).toBe(true);
      expect(closeRes.emailReleasedForReuse).toBe(true);

      // Verify old JWT / session access is denied after closure
      if (oldAccessToken) {
        await expect(guard.canActivate(makeCtx(oldAccessToken))).rejects.toThrow();
        const anonClient = createClient(SUPABASE_URL, SUPABASE_ANON_KEY!, {
          auth: { persistSession: false },
        });
        const relogin = await anonClient.auth.signInWithPassword({
          email: testEmail,
          password: 'TempClosureTest!2026',
        });
        expect(relogin.error).toBeTruthy();
      }

      const profCheck = await client.query(`SELECT account_status, email FROM public.profiles WHERE id = $1`, [
        ephemeralUserId,
      ]);
      expect(profCheck.rows).toHaveLength(1);
      expect(profCheck.rows[0].account_status).toBe('suspended');
      expect(profCheck.rows[0].email).toBe(`closed+${ephemeralUserId}@archived.stitchflow.local`);

      const authCheck = await supabaseAdmin.auth.admin.getUserById(ephemeralUserId);
      expect(authCheck.error).toBeNull();
      expect(authCheck.data.user?.email).toBe(`closed+${ephemeralUserId}@archived.stitchflow.local`);
      expect(authCheck.data.user?.banned_until).toBeTruthy();

      const eligAfter = await service.checkReRegistrationEligibility(md03, {
        employeeId: 'EMP-BLR-REUSE-REAL',
        email: testEmail,
        factoryId: FAC_BLR_2,
      });
      expect(eligAfter.eligible).toBe(true);
    } finally {
      await client.query('ROLLBACK').catch(() => {});
      await supabaseAdmin.auth.admin.deleteUser(ephemeralUserId).catch(() => {});
    }
  }, 30000);

  it('rejects closure with ServiceUnavailableException if Redis cache invalidation fails', async () => {
    await client.query('BEGIN');
    try {
      const syntheticId = 'eeeeeeee-eeee-4eee-8eee-eeeeeeeeee97';
      await client.query(
        `INSERT INTO auth.users (id, email, aud, role) VALUES ($1, 'blr.redisfail@stitchflow.test', 'authenticated', 'authenticated') ON CONFLICT (id) DO NOTHING`,
        [syntheticId],
      );
      await client.query(
        `INSERT INTO public.profiles (id, organization_id, employee_id, name, email, role_code, account_status)
         VALUES ($1, $2, 'EMP-BLR-RF1', 'Redis Fail Test', 'blr.redisfail@stitchflow.test', 'operator', 'active')`,
        [syntheticId, ORG_ID],
      );
      await client.query(
        `INSERT INTO public.user_assignments (profile_id, factory_id, is_primary, is_active, is_md_owner)
         VALUES ($1, $2, TRUE, TRUE, FALSE)`,
        [syntheticId, FAC_BLR_2],
      );

      const fakeDb = {
        query: (sql: string, params?: unknown[]) => client.query(sql, params),
        withTransaction: async <T>(cb: (c: Client) => Promise<T>): Promise<T> => {
          await client.query('SAVEPOINT sp_tx_rf');
          try {
            const out = await cb(client);
            await client.query('RELEASE SAVEPOINT sp_tx_rf');
            return out;
          } catch (err) {
            await client.query('ROLLBACK TO SAVEPOINT sp_tx_rf');
            throw err;
          }
        },
        getSupabaseAdmin: () => ({
          auth: {
            admin: {
              updateUserById: jest.fn().mockResolvedValue({ data: { user: { id: syntheticId } }, error: null }),
            },
          },
        }),
      } as unknown as DatabaseService;

      const failingRedis = {
        invalidateUserAuthCache: jest.fn().mockRejectedValue(new Error('Redis ECONNREFUSED')),
        del: jest.fn().mockResolvedValue(undefined),
      } as unknown as RedisService;

      const service = new AccountRequestsService(fakeDb, failingRedis, new AuditService(fakeDb));
      const md03: AuthenticatedUser = {
        id: MD03_ID,
        organizationId: ORG_ID,
        assignedFactoryIds: [FAC_BLR_2],
        primaryFactoryId: FAC_BLR_2,
        role: 'md',
        accountStatus: 'active',
        employeeId: 'EMP-MD03',
        email: 'kiruthikbairavan12@gmail.com',
        name: 'kiruthik chidambaram',
        permissions: ['CAN_MANAGE_USERS'],
      };

      await expect(service.closeEmployeeAccount(md03, syntheticId, { reason: 'Redis fail check' })).rejects.toThrow(
        ServiceUnavailableException,
      );
    } finally {
      await client.query('ROLLBACK');
    }
  }, 30000);

  it('releaseUnlinkedEnrollmentEmail does not modify enrollment rows with mismatched factory or email', async () => {
    await client.query('BEGIN');
    try {
      await client.query(
        `INSERT INTO public.employee_enrollment (organization_id, factory_id, employee_id, email, intended_role, is_active)
         VALUES ($1, $2, 'EMP-BLR-MISMATCH', 'different.email@stitchflow.test', 'operator', TRUE)`,
        [ORG_ID, FAC_BLR_2],
      );
      await client.query(
        `INSERT INTO public.account_creation_requests (
           organization_id, factory_id, employee_id, full_name, email,
           requested_role, resolved_role, portfolio_md_id, status, enrollment_verified
         ) VALUES ($1, $2, 'EMP-BLR-MISMATCH', 'Mismatch Test', 'req.email@stitchflow.test', 'operator', 'operator', $3, 'PENDING_APPROVAL', TRUE)`,
        [ORG_ID, FAC_BLR_2, MD03_ID],
      );
      const reqRow = await client.query(
        `SELECT id FROM public.account_creation_requests WHERE organization_id = $1 AND employee_id = 'EMP-BLR-MISMATCH'`,
        [ORG_ID],
      );

      const fakeDb = {
        query: (sql: string, params?: unknown[]) => client.query(sql, params),
        withTransaction: async <T>(cb: (c: Client) => Promise<T>): Promise<T> => {
          await client.query('SAVEPOINT sp_tx_mm');
          try {
            const out = await cb(client);
            await client.query('RELEASE SAVEPOINT sp_tx_mm');
            return out;
          } catch (err) {
            await client.query('ROLLBACK TO SAVEPOINT sp_tx_mm');
            throw err;
          }
        },
      } as unknown as DatabaseService;

      const redis = { invalidateUserAuthCache: jest.fn(), del: jest.fn() } as unknown as RedisService;
      const service = new AccountRequestsService(fakeDb, redis, new AuditService(fakeDb));
      const md03: AuthenticatedUser = {
        id: MD03_ID,
        organizationId: ORG_ID,
        assignedFactoryIds: [FAC_BLR_2],
        primaryFactoryId: FAC_BLR_2,
        role: 'md',
        accountStatus: 'active',
        employeeId: 'EMP-MD03',
        email: 'kiruthikbairavan12@gmail.com',
        name: 'kiruthik chidambaram',
        permissions: ['CAN_MANAGE_USERS'],
      };

      await service.cancelRequest(md03, reqRow.rows[0].id, { reason: 'Mismatch guard test' });
      const enrollAfter = await client.query(
        `SELECT email, is_active FROM public.employee_enrollment WHERE organization_id = $1 AND employee_id = 'EMP-BLR-MISMATCH'`,
        [ORG_ID],
      );
      expect(enrollAfter.rows[0].email).toBe('different.email@stitchflow.test');
      expect(enrollAfter.rows[0].is_active).toBe(true);
    } finally {
      await client.query('ROLLBACK');
    }
  }, 30000);
});
