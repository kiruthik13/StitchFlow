import * as fs from 'fs';
import * as path from 'path';
import { ForbiddenException, ConflictException } from '@nestjs/common';
import { Client } from 'pg';
import { AccountRequestsService } from '../src/modules/users/account-requests.service';
import { AuditService } from '../src/modules/audit/audit.service';
import { DatabaseService } from '../src/database/database.service';
import { RedisService } from '../src/modules/redis/redis.service';
import { AuthenticatedUser } from '../src/common/types/auth-user.type';

function resolveDatabaseUrl(): string | null {
  if (process.env.DATABASE_URL) return process.env.DATABASE_URL;
  const envPath = path.resolve(__dirname, '../.env');
  if (!fs.existsSync(envPath)) return null;
  const line = fs
    .readFileSync(envPath, 'utf8')
    .split(/\r?\n/)
    .find((l) => l.startsWith('DATABASE_URL='));
  if (!line) return null;
  return line.slice(13).trim().replace(/^["']|["']$/g, '');
}

const DB_URL = resolveDatabaseUrl();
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
      await client.query(
        `INSERT INTO auth.users (id, email, aud, role) VALUES ($1, 'blr.test1@stitchflow.test', 'authenticated', 'authenticated') ON CONFLICT (id) DO NOTHING`,
        [syntheticAuthId],
      );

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
              inviteUserByEmail: jest.fn().mockResolvedValue({
                data: { user: { id: 'eeeeeeee-eeee-4eee-8eee-eeeeeeeeee99' } },
                error: null,
              }),
              deleteUser: jest.fn().mockResolvedValue({ data: {}, error: null }),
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

      // 6. Close account preserves profile + audit history, invalidates cache, and releases email for reuse
      const closeRes = await service.closeEmployeeAccount(md03, syntheticAuthId, { reason: 'Left factory' });
      expect(closeRes.closed).toBe(true);
      expect(closeRes.emailReleasedForReuse).toBe(true);
      expect(redis.invalidateUserAuthCache).toHaveBeenCalledWith(syntheticAuthId);

      const eligAfterClose = await service.checkReRegistrationEligibility(md03, {
        employeeId: 'EMP-BLR-REHIRED',
        email: 'blr.test1@stitchflow.test',
        factoryId: FAC_BLR_2,
      });
      expect(eligAfterClose.eligible).toBe(true);

      // 7. MD03 cannot close MD01's employee or run consistency audit outside scope
      const md01OpId = '448a9225-8a06-4c5f-a0b5-fb66cffe077c';
      await expect(service.closeEmployeeAccount(md03, md01OpId, { reason: 'Cross MD' })).rejects.toThrow(ForbiddenException);

      const auditSummary = await service.getConsistencyAudit(md03);
      expect(auditSummary.dryRun).toBe(true);
      expect(auditSummary.scopedFactoriesCount).toBe(1);
    } finally {
      await client.query('ROLLBACK');
    }
  });
});
