import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  HttpException,
  HttpStatus,
  Injectable,
  Logger,
  NotFoundException,
  Optional,
  ServiceUnavailableException,
} from '@nestjs/common';
import * as crypto from 'crypto';
import { PoolClient } from 'pg';
import { AuthenticatedUser, RoleCode } from '../../common/types/auth-user.type';
import { loadEnv } from '../../config/env.config';
import { DatabaseService } from '../../database/database.service';
import { AuditService } from '../audit/audit.service';
import { RegisterEmployeeDto } from '../auth/auth.dto';
import { verifyEnrollmentInvite } from '../auth/enrollment-invite';
import { NotificationOutboxService } from '../notifications/notification-outbox.service';
import { RedisService } from '../redis/redis.service';
import {
  AccountRequestStatus,
  ApproveAccountRequestDto,
  AssignableNonMdRole,
  DirectInviteEmployeeDto,
  ListAccountRequestsQueryDto,
  RejectAccountRequestDto,
  RevokeAccountRequestDto,
} from './users.dto';

const MULTI_FACTORY_ROLES = new Set<RoleCode>(['factory-manager']);
const SUPERVISOR_APPROVABLE_ROLES = new Set<string>(['operator', 'packing-staff']);
const SUPERIOR_DESIGNATED_ROLES = new Set<string>(['qc-inspector', 'store-dispatch']);

interface ResolvedEnrollmentRow {
  organization_id: string;
  factory_id: string;
  organization_code: string;
  factory_code: string;
  factory_name: string;
  employee_id: string;
  email: string;
  intended_role: RoleCode | null;
  reporting_supervisor_id: string | null;
  unit_id: string | null;
  department_id: string | null;
  line_id: string | null;
  workstation_id: string | null;
}

export interface AccountRequestRecord {
  id: string;
  organization_id: string;
  factory_id: string;
  employee_id: string;
  full_name: string;
  email: string;
  phone: string | null;
  designation: string | null;
  requested_role: string | null;
  resolved_role: AssignableNonMdRole | null;
  approved_role: AssignableNonMdRole | null;
  unit_id: string | null;
  department_id: string | null;
  line_id: string | null;
  workstation_id: string | null;
  portfolio_md_id: string | null;
  assigned_approver_id: string | null;
  approver_role_tier: string | null;
  enrollment_verified?: boolean;
  status: AccountRequestStatus;
  status_lookup_hash: string | null;
  supabase_user_id: string | null;
  provisioned_profile_id: string | null;
  provisioning_attempts: number;
  last_provisioning_error: string | null;
  setup_email_sent_at: string | null;
  setup_email_attempts: number;
  setup_email_last_error: string | null;
  approved_by: string | null;
  approved_at: string | null;
  rejected_by: string | null;
  rejected_at: string | null;
  rejection_reason: string | null;
  resubmission_allowed: boolean;
  activated_at: string | null;
  created_at: string;
  updated_at: string;
  factory_code?: string;
  factory_name?: string;
  organization_code?: string;
}

type ApproverTier = 'md' | 'factory-manager' | 'supervisor' | 'qc-superior' | 'dept-superior' | 'unresolved';

interface ResolvedSuperiorResult {
  assignedApproverId: string | null;
  approverRoleTier: ApproverTier;
  eligibleApproverIds: string[];
}

function sha256Hex(raw: string): string {
  return crypto.createHash('sha256').update(raw, 'utf8').digest('hex');
}

function generateTempAuthPassword(): string {
  return `Sf!${crypto.randomBytes(24).toString('base64url')}9aA`;
}

function extractInviteToken(raw: string): string {
  const trimmed = raw.trim();
  if (trimmed.includes('invite=')) {
    const match = trimmed.match(/[?&]invite=([^&\s]+)/);
    if (match?.[1]) {
      try {
        return decodeURIComponent(match[1]).trim();
      } catch {
        return match[1].trim();
      }
    }
  }
  return trimmed;
}

@Injectable()
export class AccountRequestsService {
  private readonly logger = new Logger(AccountRequestsService.name);

  constructor(
    private readonly db: DatabaseService,
    private readonly redis: RedisService,
    private readonly audit: AuditService,
    @Optional() private readonly outbox?: NotificationOutboxService,
  ) {}

  async submitRegistrationRequest(dto: RegisterEmployeeDto) {
    const employeeId = dto.employeeId.trim().toUpperCase();
    const email = dto.email.trim().toLowerCase();
    const fullName = dto.name.trim();

    // Never persist or log dto.password (accepted solely for backward mobile compatibility)
    const allowed = await this.redis.checkRateLimit(`sf:rl:reg:${email}`, 5, 300);
    if (!allowed) {
      throw new HttpException(
        { errorCode: 'ERR_RATE_LIMITED', message: 'Too many registration attempts.' },
        HttpStatus.TOO_MANY_REQUESTS,
      );
    }

    try {
      // Idempotency replay guard if caller provides idempotencyKey
      if (dto.idempotencyKey) {
        const existingIdemp = await this.db.query<AccountRequestRecord>(
          `SELECT * FROM public.account_creation_requests WHERE idempotency_key = $1`,
          [dto.idempotencyKey],
        );
        const prev = existingIdemp.rows[0];
        if (prev) {
          if (prev.employee_id !== employeeId || prev.email !== email) {
            throw new ConflictException({
              errorCode: 'ERR_IDEMPOTENCY_CONFLICT',
              message: 'Idempotency key was already used for a different registration request',
            });
          }
          return {
            id: prev.id,
            requestId: prev.id,
            employeeId: prev.employee_id,
            accountStatus: prev.status === 'ACTIVE' ? 'active' : prev.status === 'REJECTED' ? 'rejected' : 'pending',
            requestStatus: prev.status,
            verificationEmailSent: Boolean(prev.setup_email_sent_at),
            verificationWarning: null,
            requiresApproval: true,
            idempotentReplay: true,
            message: 'Registration request submitted and awaiting superior approval.',
          };
        }
      }

      // 1. Validate optional enrollmentToken upfront (never ignore invalid or expired tokens)
      let tokenOrgId: string | undefined;
      let tokenFactoryId: string | undefined;
      let tokenHash: string | null = null;
      if (dto.enrollmentToken) {
        const extracted = extractInviteToken(dto.enrollmentToken);
        const invite = verifyEnrollmentInvite(extracted);
        if (
          !invite ||
          invite.employeeId !== employeeId ||
          invite.email !== email ||
          (dto.organizationId && dto.organizationId !== invite.orgId) ||
          (dto.factoryId && dto.factoryId !== invite.factoryId) ||
          (dto.organizationCode && dto.organizationCode.trim().toUpperCase() !== invite.orgCode) ||
          (dto.factoryCode && dto.factoryCode.trim().toUpperCase() !== invite.factoryCode)
        ) {
          throw new ForbiddenException({
            errorCode: 'ERR_ENROLLMENT_REQUIRED',
            message: 'Employee enrollment could not be verified',
          });
        }
        if (invite.jti && typeof this.redis.getJson === 'function') {
          const revoked = await this.redis.getJson<{ revokedAt?: string }>(`sf:invite:revoked:${invite.jti}`);
          if (revoked) {
            throw new ForbiddenException({
              errorCode: 'ERR_INVITE_REVOKED',
              message: 'This employee invitation has been revoked by an administrator.',
            });
          }
        }
        tokenOrgId = invite.orgId;
        tokenFactoryId = invite.factoryId;
        tokenHash = sha256Hex(extracted);
      }

      // 2. Search active trusted employee enrollment roster by normalized (employeeId, email)
      const rosterRes = await this.db.query<ResolvedEnrollmentRow>(
        `SELECT e.organization_id,
                e.factory_id,
                o.code AS organization_code,
                f.code AS factory_code,
                f.name AS factory_name,
                e.employee_id,
                e.email,
                e.intended_role,
                e.reporting_supervisor_id,
                e.unit_id,
                e.department_id,
                e.line_id,
                e.workstation_id
         FROM public.employee_enrollment e
         JOIN public.factories f
           ON f.id = e.factory_id
          AND f.organization_id = e.organization_id
          AND f.is_active = TRUE
         JOIN public.organizations o
           ON o.id = e.organization_id
          AND o.is_active = TRUE
         WHERE UPPER(btrim(e.employee_id)) = $1
           AND LOWER(btrim(e.email)) = $2
           AND e.is_active = TRUE`,
        [employeeId, email],
      );

      const expectedOrgId = tokenOrgId ?? dto.organizationId ?? undefined;
      const expectedFactoryId = tokenFactoryId ?? dto.factoryId ?? undefined;
      const expectedOrgCode = dto.organizationCode ? dto.organizationCode.trim().toUpperCase() : undefined;
      const expectedFactoryCode = dto.factoryCode ? dto.factoryCode.trim().toUpperCase() : undefined;

      let enrollmentVerified = true;
      let enrollment: ResolvedEnrollmentRow;

      if (rosterRes.rows.length === 0) {
        if (dto.enrollmentToken || (!expectedOrgId && !expectedOrgCode) || (!expectedFactoryId && !expectedFactoryCode)) {
          throw new ForbiddenException({
            errorCode: 'ERR_ENROLLMENT_REQUIRED',
            message: 'Employee enrollment could not be verified',
          });
        }

        const facLookup = await this.db.query<{
          organization_id: string;
          factory_id: string;
          organization_code: string;
          factory_code: string;
          factory_name: string;
        }>(
          `SELECT o.id AS organization_id,
                  f.id AS factory_id,
                  o.code AS organization_code,
                  f.code AS factory_code,
                  f.name AS factory_name
           FROM public.factories f
           JOIN public.organizations o ON o.id = f.organization_id AND o.is_active = TRUE
           WHERE f.is_active = TRUE
             AND ($1::uuid IS NULL OR o.id = $1)
             AND ($2::uuid IS NULL OR f.id = $2)
             AND ($3::text IS NULL OR UPPER(btrim(o.code)) = $3)
             AND ($4::text IS NULL OR UPPER(btrim(f.code)) = $4)`,
          [expectedOrgId ?? null, expectedFactoryId ?? null, expectedOrgCode ?? null, expectedFactoryCode ?? null],
        );

        if (facLookup.rows.length !== 1) {
          throw new ForbiddenException({
            errorCode: 'ERR_ENROLLMENT_REQUIRED',
            message: 'Employee enrollment could not be verified',
          });
        }

        const fac = facLookup.rows[0];
        enrollmentVerified = false;
        enrollment = {
          organization_id: fac.organization_id,
          factory_id: fac.factory_id,
          organization_code: fac.organization_code,
          factory_code: fac.factory_code,
          factory_name: fac.factory_name,
          employee_id: employeeId,
          email,
          intended_role: null,
          reporting_supervisor_id: null,
          unit_id: null,
          department_id: null,
          line_id: null,
          workstation_id: null,
        };
      } else {
        const matchingEnrollments = rosterRes.rows.filter((row) => {
          if (expectedOrgId && row.organization_id !== expectedOrgId) return false;
          if (expectedFactoryId && row.factory_id !== expectedFactoryId) return false;
          if (expectedOrgCode && (row.organization_code ?? '').trim().toUpperCase() !== expectedOrgCode) return false;
          if (expectedFactoryCode && (row.factory_code ?? '').trim().toUpperCase() !== expectedFactoryCode) return false;
          return true;
        });

        if (matchingEnrollments.length !== 1) {
          // Covers both conflicting supplied scope (0 matches) and ambiguous multiple enrollments (>1 matches)
          throw new ForbiddenException({
            errorCode: 'ERR_ENROLLMENT_REQUIRED',
            message: 'Employee enrollment could not be verified',
          });
        }

        enrollment = matchingEnrollments[0];
      }
      if (enrollment.intended_role === 'md') {
        throw new ForbiddenException({
          errorCode: 'ERR_PRIVILEGE_ESCALATION_DENIED',
          message: 'Managing Director accounts must be provisioned through trusted platform governance',
        });
      }

      // 3. Validate exclusive MD portfolio owner on resolved factory
      const mdOwnerRes = await this.db.query<{ profile_id: string }>(
        `SELECT ua.profile_id
         FROM public.user_assignments ua
         JOIN public.profiles p ON p.id = ua.profile_id
         WHERE ua.factory_id = $1
           AND ua.is_active = TRUE
           AND ua.is_md_owner = TRUE
           AND p.organization_id = $2
           AND p.role_code = 'md'
           AND p.account_status = 'active'`,
        [enrollment.factory_id, enrollment.organization_id],
      );
      if (mdOwnerRes.rows.length > 1) {
        throw new ConflictException({
          errorCode: 'ERR_MD_OWNERSHIP_CONFLICT',
          message: 'Factory ownership integrity check failed',
        });
      }
      const portfolioMdId = mdOwnerRes.rows[0]?.profile_id ?? null;

      // 4. Validate optional hierarchy placement (unit, department, line, workstation) within resolved factory
      const unitId = dto.unitId ?? enrollment.unit_id ?? null;
      const departmentId = dto.departmentId ?? enrollment.department_id ?? null;
      const lineId = dto.lineId ?? enrollment.line_id ?? null;
      const workstationId = dto.workstationId ?? enrollment.workstation_id ?? null;

      await this.validateHierarchyScope(this.db, enrollment.factory_id, {
        unitId,
        departmentId,
        lineId,
        workstationId,
      });

      // 5. Prevent duplicate profiles and duplicate active/pending requests
      const existingProfile = await this.db.query<{ id: string }>(
        `SELECT id FROM public.profiles
         WHERE (organization_id = $1 AND UPPER(btrim(employee_id)) = $2)
            OR LOWER(btrim(email)) = $3`,
        [enrollment.organization_id, employeeId, email],
      );
      if (existingProfile.rows.length > 0) {
        throw new ConflictException({
          errorCode: 'ERR_DUPLICATE_EMPLOYEE_ID',
          message: 'An employee with this ID or email is already registered',
        });
      }

      const existingReq = await this.db.query<{ status: AccountRequestStatus; resubmission_allowed: boolean }>(
        `SELECT status, resubmission_allowed
         FROM public.account_creation_requests
         WHERE (organization_id = $1 AND UPPER(btrim(employee_id)) = $2)
            OR LOWER(btrim(email)) = $3
         ORDER BY created_at DESC
         LIMIT 1`,
        [enrollment.organization_id, employeeId, email],
      );
      const latestReq = existingReq.rows[0];
      if (latestReq) {
        if (latestReq.status !== 'REJECTED' && latestReq.status !== 'EXPIRED') {
          throw new ConflictException({
            errorCode: 'ERR_DUPLICATE_PENDING_REQUEST',
            message: 'An account creation request is already open or processed for this employee',
          });
        }
        if (latestReq.status === 'REJECTED' && !latestReq.resubmission_allowed) {
          throw new ForbiddenException({
            errorCode: 'ERR_RESUBMISSION_NOT_ALLOWED',
            message: 'Further registration requests for this employee require management intervention',
          });
        }
      }

      // 6. Derive trusted role (never trust client requestedRole for authority) & resolve superior
      const resolvedRole = (enrollment.intended_role ?? null) as AssignableNonMdRole | null;
      const superior = await this.resolveSuperiorAssignment(
        enrollment.organization_id,
        enrollment.factory_id,
        resolvedRole,
        enrollment.reporting_supervisor_id,
        lineId,
        departmentId,
        portfolioMdId,
      );

      const statusLookupToken = crypto.randomBytes(24).toString('base64url');
      const statusLookupHash = sha256Hex(statusLookupToken);

      const created = await this.db.withTransaction(async (client) => {
        await client.query(`SELECT id FROM public.factories WHERE id = $1 FOR UPDATE`, [enrollment.factory_id]);

        const insertRes = await client.query<{ id: string; created_at: string }>(
          `INSERT INTO public.account_creation_requests (
             organization_id, factory_id, employee_id, full_name, email, phone, designation,
             requested_role, resolved_role, unit_id, department_id, line_id, workstation_id,
             portfolio_md_id, assigned_approver_id, approver_role_tier,
             enrollment_verified, enrollment_token_hash, status, status_lookup_hash, idempotency_key
           ) VALUES (
             $1, $2, $3, $4, $5, $6, $7,
             $8, $9, $10, $11, $12, $13,
             $14, $15, $16,
             $20, $17, 'PENDING_APPROVAL', $18, $19
           )
           RETURNING id, created_at`,
          [
            enrollment.organization_id,
            enrollment.factory_id,
            enrollment.employee_id,
            fullName,
            enrollment.email,
            dto.phone?.trim() || null,
            dto.designation?.trim() || null,
            dto.requestedRole ?? null,
            resolvedRole,
            unitId,
            departmentId,
            lineId,
            workstationId,
            portfolioMdId,
            superior.assignedApproverId,
            superior.approverRoleTier,
            tokenHash,
            statusLookupHash,
            dto.idempotencyKey ?? null,
            enrollmentVerified,
          ],
        );
        const reqId = insertRes.rows[0].id;

        await this.audit.record(
          {
            organizationId: enrollment.organization_id,
            factoryId: enrollment.factory_id,
            unitId,
            actorId: null,
            actorEmployeeId: enrollment.employee_id,
            actorName: fullName,
            actorRole: resolvedRole ?? dto.requestedRole ?? 'applicant',
            action: 'ACCOUNT_CREATION_REQUESTED',
            entityType: 'account_creation_request',
            entityId: reqId,
            newValues: {
              requestStatus: 'PENDING_APPROVAL',
              employeeId: enrollment.employee_id,
              factoryId: enrollment.factory_id,
              resolvedRole,
              requestedRole: dto.requestedRole ?? null,
              approverRoleTier: superior.approverRoleTier,
              assignedApproverId: superior.assignedApproverId,
            },
            result: 'success',
          },
          client,
        );

        if (this.outbox && superior.eligibleApproverIds.length > 0) {
          await this.outbox.enqueueInTransaction(client, {
            organizationId: enrollment.organization_id,
            factoryId: enrollment.factory_id,
            eventType: 'ACCOUNT_CREATION_REQUESTED',
            actorUserId: null,
            entityType: 'account_creation_request',
            entityId: reqId,
            productionLineId: lineId,
            idempotencyKey: `ACCOUNT_CREATION_REQUESTED:${reqId}`,
            payload: {
              requestId: reqId,
              employeeId: enrollment.employee_id,
              applicantName: fullName,
              factoryId: enrollment.factory_id,
              factoryCode: enrollment.factory_code,
              factoryName: enrollment.factory_name,
              resolvedRole,
              requestedRole: dto.requestedRole ?? null,
              assignedApproverId: superior.assignedApproverId,
              eligibleApproverIds: superior.eligibleApproverIds,
              approverRoleTier: superior.approverRoleTier,
            },
          });
        }

        return insertRes.rows[0];
      });

      this.outbox?.scheduleDrain();

      return {
        id: created.id,
        requestId: created.id,
        employeeId: enrollment.employee_id,
        accountStatus: 'pending',
        requestStatus: 'PENDING_APPROVAL',
        resolvedRole,
        requiresApproval: true,
        verificationEmailSent: false,
        verificationWarning: null,
        statusToken: statusLookupToken,
        message: 'Registration request submitted and awaiting superior approval. Password setup instructions will be emailed once approved.',
      };
    } catch (err) {
      this.mapPgSchemaOrConflictError(err);
      throw err;
    }
  }

  async lookupRequestStatusByToken(requestId: string, statusToken: string) {
    try {
      const providedHash = sha256Hex(statusToken.trim());
      const res = await this.db.query<AccountRequestRecord>(
        `SELECT r.id, r.employee_id, r.status, r.approved_role, r.resolved_role,
                r.rejection_reason, r.resubmission_allowed, r.created_at, r.approved_at,
                r.rejected_at, r.activated_at, r.setup_email_sent_at, r.status_lookup_hash,
                f.code AS factory_code, f.name AS factory_name
         FROM public.account_creation_requests r
         JOIN public.factories f ON f.id = r.factory_id
         WHERE r.id = $1`,
        [requestId],
      );
      const row = res.rows[0];
      if (!row || !row.status_lookup_hash) {
        throw new NotFoundException({ errorCode: 'ERR_REQUEST_NOT_FOUND', message: 'Registration request not found' });
      }
      const a = Buffer.from(row.status_lookup_hash, 'utf8');
      const b = Buffer.from(providedHash, 'utf8');
      if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) {
        throw new NotFoundException({ errorCode: 'ERR_REQUEST_NOT_FOUND', message: 'Registration request not found' });
      }
      return {
        requestId: row.id,
        employeeId: row.employee_id,
        factoryCode: row.factory_code,
        factoryName: row.factory_name,
        status: row.status,
        role: row.approved_role ?? row.resolved_role,
        setupEmailSent: Boolean(row.setup_email_sent_at),
        rejectionReason: row.status === 'REJECTED' ? row.rejection_reason : null,
        resubmissionAllowed: row.status === 'REJECTED' ? row.resubmission_allowed : null,
        createdAt: row.created_at,
        approvedAt: row.approved_at,
        rejectedAt: row.rejected_at,
        activatedAt: row.activated_at,
      };
    } catch (err) {
      this.mapPgSchemaOrConflictError(err);
      throw err;
    }
  }

  async listRequests(actor: AuthenticatedUser, query: ListAccountRequestsQueryDto) {
    if (!['md', 'factory-manager'].includes(actor.role)) {
      throw new ForbiddenException({
        errorCode: 'ERR_INSUFFICIENT_PERMISSION',
        message: 'Only Managing Director or Factory Manager can view account creation requests',
      });
    }
    if (query.factoryId && !actor.assignedFactoryIds.includes(query.factoryId)) {
      throw new ForbiddenException({
        errorCode: 'ERR_FORBIDDEN_CROSS_FACTORY',
        message: 'Requested factory is outside your authorized scope',
      });
    }
    const page = query.page ?? 1;
    const limit = query.limit ?? 25;
    const offset = (page - 1) * limit;
    const searchPattern = query.search ? `%${query.search.trim().toLowerCase()}%` : null;

    try {
      const scope = this.buildActorSqlFilter(actor);
      const params = [
        actor.organizationId,
        actor.assignedFactoryIds,
        actor.id,
        query.factoryId ?? null,
        query.status ?? null,
        query.role ?? null,
        searchPattern,
      ];

      const countRes = await this.db.query<{ total: number }>(
        `SELECT COUNT(*)::int AS total
         FROM public.account_creation_requests r
         WHERE ${scope}
           AND ($4::uuid IS NULL OR r.factory_id = $4)
           AND ($5::text IS NULL OR r.status = $5)
           AND ($6::text IS NULL OR COALESCE(r.approved_role, r.resolved_role) = $6)
           AND ($7::text IS NULL OR LOWER(r.employee_id) LIKE $7 OR LOWER(r.full_name) LIKE $7 OR LOWER(r.email) LIKE $7)`,
        params,
      );
      const total = countRes.rows[0]?.total ?? 0;

      const listRes = await this.db.query<AccountRequestRecord>(
        `SELECT r.id, r.organization_id, r.factory_id, r.employee_id, r.full_name, r.email,
                r.phone, r.designation, r.requested_role, r.resolved_role, r.approved_role,
                r.unit_id, r.department_id, r.line_id, r.workstation_id,
                r.portfolio_md_id, r.assigned_approver_id, r.approver_role_tier,
                r.status, r.provisioning_attempts, r.last_provisioning_error,
                r.setup_email_sent_at, r.setup_email_attempts, r.setup_email_last_error,
                r.approved_by, r.approved_at, r.rejected_by, r.rejected_at, r.rejection_reason,
                r.resubmission_allowed, r.activated_at, r.created_at, r.updated_at,
                f.code AS factory_code, f.name AS factory_name, o.code AS organization_code
         FROM public.account_creation_requests r
         JOIN public.factories f ON f.id = r.factory_id
         JOIN public.organizations o ON o.id = r.organization_id
         WHERE ${scope}
           AND ($4::uuid IS NULL OR r.factory_id = $4)
           AND ($5::text IS NULL OR r.status = $5)
           AND ($6::text IS NULL OR COALESCE(r.approved_role, r.resolved_role) = $6)
           AND ($7::text IS NULL OR LOWER(r.employee_id) LIKE $7 OR LOWER(r.full_name) LIKE $7 OR LOWER(r.email) LIKE $7)
         ORDER BY CASE r.status
           WHEN 'PENDING_APPROVAL' THEN 0
           WHEN 'PROVISIONING_FAILED' THEN 1
           WHEN 'AWAITING_VERIFICATION' THEN 2
           ELSE 3
         END, r.created_at DESC
         LIMIT $8 OFFSET $9`,
        [...params, limit, offset],
      );

      return {
        items: listRes.rows.map((row) => this.serializeRequest(row)),
        total,
        page,
        limit,
        totalPages: Math.max(1, Math.ceil(total / limit)),
      };
    } catch (err) {
      this.mapPgSchemaOrConflictError(err);
      throw err;
    }
  }

  async getPendingCount(actor: AuthenticatedUser, factoryId?: string) {
    if (!['md', 'factory-manager'].includes(actor.role)) {
      throw new ForbiddenException({
        errorCode: 'ERR_INSUFFICIENT_PERMISSION',
        message: 'Only Managing Director or Factory Manager can view account creation requests',
      });
    }
    if (factoryId && !actor.assignedFactoryIds.includes(factoryId)) {
      throw new ForbiddenException({
        errorCode: 'ERR_FORBIDDEN_CROSS_FACTORY',
        message: 'Requested factory is outside your authorized scope',
      });
    }
    try {
      const scope = this.buildActorSqlFilter(actor);
      const res = await this.db.query<{
        pending_count: number;
        provisioning_failed_count: number;
        awaiting_verification_count: number;
      }>(
        `SELECT
           COUNT(*) FILTER (WHERE r.status = 'PENDING_APPROVAL')::int AS pending_count,
           COUNT(*) FILTER (WHERE r.status = 'PROVISIONING_FAILED')::int AS provisioning_failed_count,
           COUNT(*) FILTER (WHERE r.status = 'AWAITING_VERIFICATION')::int AS awaiting_verification_count
         FROM public.account_creation_requests r
         WHERE ${scope}
           AND ($4::uuid IS NULL OR r.factory_id = $4)`,
        [actor.organizationId, actor.assignedFactoryIds, actor.id, factoryId ?? null],
      );
      const row = res.rows[0] ?? {
        pending_count: 0,
        provisioning_failed_count: 0,
        awaiting_verification_count: 0,
      };
      return {
        pendingCount: row.pending_count,
        provisioningFailedCount: row.provisioning_failed_count,
        awaitingVerificationCount: row.awaiting_verification_count,
      };
    } catch (err) {
      this.mapPgSchemaOrConflictError(err);
      throw err;
    }
  }

  async getRequestDetails(actor: AuthenticatedUser, requestId: string) {
    try {
      const req = await this.loadScopedRequestOrThrow(actor, requestId);
      return this.serializeRequest(req);
    } catch (err) {
      this.mapPgSchemaOrConflictError(err);
      throw err;
    }
  }

  async getRequestStatusForActor(actor: AuthenticatedUser, requestId: string) {
    const req = await this.getRequestDetails(actor, requestId);
    return {
      requestId: req.id,
      employeeId: req.employeeId,
      status: req.status,
      approvedRole: req.approvedRole,
      resolvedRole: req.resolvedRole,
      setupEmailSent: req.setupEmailSent,
      provisioningAttempts: req.provisioningAttempts,
      lastProvisioningError: req.lastProvisioningError,
      rejectionReason: req.rejectionReason,
      approvedAt: req.approvedAt,
      rejectedAt: req.rejectedAt,
      activatedAt: req.activatedAt,
    };
  }

  async getRequestAuditHistory(actor: AuthenticatedUser, requestId: string) {
    const req = await this.loadScopedRequestOrThrow(actor, requestId);
    const { rows } = await this.db.query<{
      id: string;
      action: string;
      actor_name: string | null;
      actor_role: string | null;
      actor_employee_id: string | null;
      reason: string | null;
      result: string | null;
      previous_values: Record<string, unknown> | null;
      new_values: Record<string, unknown> | null;
      created_at: string;
    }>(
      `SELECT id, action, actor_name, actor_role, actor_employee_id, reason, result,
              previous_values, new_values, created_at::text
       FROM public.audit_logs
       WHERE organization_id = $1
         AND (entity_id = $2 OR ($3::text IS NOT NULL AND entity_id = $3))
       ORDER BY created_at DESC
       LIMIT 50`,
      [actor.organizationId, req.id, req.provisioned_profile_id ?? null],
    );
    return {
      requestId: req.id,
      items: rows.map((r) => ({
        id: r.id,
        action: r.action,
        actorName: r.actor_name,
        actorRole: r.actor_role,
        actorEmployeeId: r.actor_employee_id,
        reason: r.reason,
        result: r.result,
        previousValues: r.previous_values,
        newValues: r.new_values,
        createdAt: r.created_at,
      })),
    };
  }

  private async releaseUnlinkedEnrollmentEmail(
    client: PoolClient,
    req: Pick<
      AccountRequestRecord,
      'id' | 'organization_id' | 'factory_id' | 'employee_id' | 'email' | 'provisioned_profile_id'
    >,
  ): Promise<void> {
    if (req.provisioned_profile_id) {
      return;
    }
    const archivedEmail = `closed+${req.id}@archived.stitchflow.local`;
    await client.query(
      `UPDATE public.employee_enrollment ee
       SET is_active = FALSE,
           email = $3
       WHERE ee.organization_id = $1
         AND UPPER(btrim(ee.employee_id)) = $2
         AND ee.factory_id = $4
         AND LOWER(btrim(ee.email)) = $5
         AND NOT EXISTS (
           SELECT 1
           FROM public.profiles p
           WHERE p.organization_id = $1
             AND UPPER(btrim(p.employee_id)) = $2
         )`,
      [
        req.organization_id,
        req.employee_id.trim().toUpperCase(),
        archivedEmail,
        req.factory_id,
        req.email.trim().toLowerCase(),
      ],
    );
  }

  private async evaluateIdentityConflict(
    queryRunner: { query: (text: string, values?: any[]) => Promise<{ rows: any[] }> },
    actor: AuthenticatedUser,
    input: {
      employeeId?: string | null;
      email?: string | null;
      factoryId?: string | null;
      enforceFactoryOwnership?: boolean;
    },
  ): Promise<
    | { conflict: false; factoryRow: { id: string; portfolio_md_id: string | null } | null }
    | {
        conflict: true;
        httpStatus: 'forbidden' | 'conflict';
        errorCode: string;
        conflictingScope: 'cross_portfolio' | 'same_portfolio';
        conflictField: 'employeeId' | 'email' | 'factoryId';
        existingProfileId?: string;
        existingRequestId?: string;
        existingStatus?: string;
        suggestedAction?: string;
        message: string;
      }
  > {
    const employeeId = input.employeeId?.trim().toUpperCase() || null;
    const email = input.email?.trim().toLowerCase() || null;
    let factoryRow: { id: string; portfolio_md_id: string | null } | null = null;

    if (input.enforceFactoryOwnership && input.factoryId) {
      const facRes = await queryRunner.query(
        `SELECT f.id, md_ua.profile_id AS portfolio_md_id
         FROM public.factories f
         JOIN public.user_assignments actor_ua
           ON actor_ua.profile_id = $3 AND actor_ua.factory_id = f.id AND actor_ua.is_active = TRUE
         LEFT JOIN public.user_assignments md_ua
           ON md_ua.factory_id = f.id AND md_ua.is_active = TRUE AND md_ua.is_md_owner = TRUE
         WHERE f.id = $1 AND f.organization_id = $2 AND f.is_active = TRUE
           AND ($4::text <> 'md' OR actor_ua.is_md_owner = TRUE)`,
        [input.factoryId, actor.organizationId, actor.id, actor.role],
      );
      factoryRow = facRes.rows[0] ?? null;
      if (!factoryRow) {
        return {
          conflict: true,
          httpStatus: 'forbidden',
          errorCode: 'ERR_FORBIDDEN_CROSS_FACTORY',
          conflictingScope: 'cross_portfolio',
          conflictField: 'factoryId',
          message: 'Factory is outside your authorized scope',
        };
      }
    }

    const existingProfile = await queryRunner.query(
      `SELECT p.id, p.organization_id, p.employee_id, p.email, p.account_status,
              ARRAY_AGG(ua.factory_id) FILTER (WHERE ua.is_active = TRUE) AS active_factories
       FROM public.profiles p
       LEFT JOIN public.user_assignments ua ON ua.profile_id = p.id AND ua.is_active = TRUE
       WHERE (
         ($2::text IS NOT NULL AND p.organization_id = $1 AND UPPER(btrim(p.employee_id)) = $2)
         OR ($3::text IS NOT NULL AND LOWER(btrim(p.email)) = $3)
       )
       GROUP BY p.id, p.organization_id, p.employee_id, p.email, p.account_status
       LIMIT 1`,
      [actor.organizationId, employeeId, email],
    );
    if (existingProfile.rows.length > 0) {
      const prof = existingProfile.rows[0];
      const profFactories: string[] = Array.isArray(prof.active_factories) ? prof.active_factories : [];
      const samePortfolio =
        (!prof.organization_id || prof.organization_id === actor.organizationId) &&
        profFactories.length > 0 &&
        profFactories.every((fid: string) => actor.assignedFactoryIds.includes(fid));
      const empMatch = employeeId !== null && prof.employee_id.trim().toUpperCase() === employeeId;
      const emailMatch = email !== null && prof.email.trim().toLowerCase() === email;
      const conflictField: 'employeeId' | 'email' = empMatch ? 'employeeId' : emailMatch ? 'email' : 'employeeId';

      if (!samePortfolio) {
        return {
          conflict: true,
          httpStatus: 'conflict',
          errorCode: 'ERR_CROSS_PORTFOLIO_CONFLICT',
          conflictingScope: 'cross_portfolio',
          conflictField,
          message:
            'This email is associated with an existing account or registration request. Contact the authorized administrator before registering again.',
        };
      }

      if (prof.account_status === 'suspended') {
        return {
          conflict: true,
          httpStatus: 'conflict',
          errorCode: 'ERR_ACCOUNT_SUSPENDED',
          conflictingScope: 'same_portfolio',
          conflictField,
          existingProfileId: prof.id,
          existingStatus: prof.account_status,
          suggestedAction: 'REACTIVATE_OR_CLOSE',
          message: 'This employee account is currently suspended. Reactivate or close it before re-registering.',
        };
      }
      if (prof.account_status === 'pending') {
        return {
          conflict: true,
          httpStatus: 'conflict',
          errorCode: 'ERR_ACCOUNT_AWAITING_VERIFICATION',
          conflictingScope: 'same_portfolio',
          conflictField,
          existingProfileId: prof.id,
          existingStatus: prof.account_status,
          suggestedAction: 'RESEND_OR_REVOKE',
          message: 'This employee account is awaiting email verification and setup.',
        };
      }

      return {
        conflict: true,
        httpStatus: 'conflict',
        errorCode: empMatch ? 'ERR_DUPLICATE_EMPLOYEE_ID' : 'ERR_DUPLICATE_EMAIL',
        conflictingScope: 'same_portfolio',
        conflictField,
        existingProfileId: prof.id,
        existingStatus: prof.account_status,
        suggestedAction: 'VIEW_USER',
        message: empMatch
          ? 'An active employee account with this Employee ID already exists'
          : 'An active employee account with this email address already exists',
      };
    }

    const existingReq = await queryRunner.query(
      `SELECT r.id, r.status, r.factory_id, r.portfolio_md_id, r.employee_id, r.email
       FROM public.account_creation_requests r
       LEFT JOIN public.profiles p ON p.id = r.provisioned_profile_id
       WHERE (
         ($2::text IS NOT NULL AND r.organization_id = $1 AND UPPER(btrim(r.employee_id)) = $2)
         OR ($3::text IS NOT NULL AND LOWER(btrim(r.email)) = $3)
       )
         AND r.status IN ('PENDING_APPROVAL', 'APPROVED_PROVISIONING', 'AWAITING_VERIFICATION', 'PROVISIONING_FAILED', 'ACTIVE')
         AND NOT (
           r.status IN ('AWAITING_VERIFICATION', 'ACTIVE')
           AND p.id IS NOT NULL
           AND COALESCE(p.email, '') LIKE 'closed+%@archived.stitchflow.local'
         )
       ORDER BY r.created_at DESC
       LIMIT 1`,
      [actor.organizationId, employeeId, email],
    );
    if (existingReq.rows.length > 0) {
      const reqRow = existingReq.rows[0];
      const samePortfolio =
        actor.assignedFactoryIds.includes(reqRow.factory_id) &&
        (actor.role !== 'md' || !reqRow.portfolio_md_id || reqRow.portfolio_md_id === actor.id);
      const empMatch = employeeId !== null && reqRow.employee_id.trim().toUpperCase() === employeeId;
      const conflictField: 'employeeId' | 'email' = empMatch ? 'employeeId' : 'email';

      if (!samePortfolio) {
        return {
          conflict: true,
          httpStatus: 'conflict',
          errorCode: 'ERR_CROSS_PORTFOLIO_CONFLICT',
          conflictingScope: 'cross_portfolio',
          conflictField,
          message:
            'This email is associated with an existing account or registration request. Contact the authorized administrator before registering again.',
        };
      }

      const errCode =
        reqRow.status === 'AWAITING_VERIFICATION'
          ? 'ERR_ACCOUNT_AWAITING_VERIFICATION'
          : reqRow.status === 'PROVISIONING_FAILED'
            ? 'ERR_ACCOUNT_PROVISIONING_FAILED'
            : reqRow.status === 'ACTIVE'
              ? 'ERR_ACCOUNT_REQUIRES_CLOSURE'
              : 'ERR_DUPLICATE_REQUEST';
      const suggestedAction =
        reqRow.status === 'AWAITING_VERIFICATION'
          ? 'RESEND_OR_REVOKE'
          : reqRow.status === 'PROVISIONING_FAILED'
            ? 'RETRY_OR_CANCEL'
            : reqRow.status === 'ACTIVE'
              ? 'RECONCILE_OR_CLOSE'
              : 'REVIEW_OR_CANCEL';

      return {
        conflict: true,
        httpStatus: 'conflict',
        errorCode: errCode,
        conflictingScope: 'same_portfolio',
        conflictField,
        existingRequestId: reqRow.id,
        existingStatus: reqRow.status,
        suggestedAction,
        message: `An existing request (${reqRow.status}) already exists in your scope`,
      };
    }

    const existingEnroll = await queryRunner.query(
      `SELECT employee_id, email, factory_id, is_active
       FROM public.employee_enrollment
       WHERE organization_id = $1
         AND (
           ($2::text IS NOT NULL AND UPPER(btrim(employee_id)) = $2)
           OR ($3::text IS NOT NULL AND LOWER(btrim(email)) = $3)
         )
       LIMIT 1`,
      [actor.organizationId, employeeId, email],
    );
    if (existingEnroll.rows.length > 0 && existingEnroll.rows[0].employee_id && existingEnroll.rows[0].email) {
      const enroll = existingEnroll.rows[0];
      const empMatch = employeeId !== null && enroll.employee_id.trim().toUpperCase() === employeeId;
      const emailMatch = email !== null && enroll.email.trim().toLowerCase() === email;
      const samePortfolio = actor.assignedFactoryIds.includes(enroll.factory_id);

      if (enroll.is_active && !samePortfolio) {
        return {
          conflict: true,
          httpStatus: 'forbidden',
          errorCode: 'ERR_FORBIDDEN_CROSS_FACTORY',
          conflictingScope: 'cross_portfolio',
          conflictField: empMatch ? 'employeeId' : 'email',
          message: 'Employee ID is enrolled in another factory portfolio',
        };
      }

      if (emailMatch && !empMatch) {
        return {
          conflict: true,
          httpStatus: 'conflict',
          errorCode: samePortfolio ? 'ERR_DUPLICATE_EMAIL' : 'ERR_CROSS_PORTFOLIO_CONFLICT',
          conflictingScope: samePortfolio ? 'same_portfolio' : 'cross_portfolio',
          conflictField: 'email',
          suggestedAction: 'RECONCILE_OR_CLOSE',
          message: samePortfolio
            ? 'This email is currently reserved by another employee enrollment record in your scope.'
            : 'This email is associated with an existing account or registration request. Contact the authorized administrator before registering again.',
        };
      }
    }

    if (email) {
      const existingAuth = await queryRunner.query(
        `SELECT id, email
         FROM auth.users
         WHERE LOWER(btrim(email)) = $1
         LIMIT 1`,
        [email],
      );
      if (existingAuth.rows.length > 0 && existingAuth.rows[0]?.email?.trim().toLowerCase() === email) {
        return {
          conflict: true,
          httpStatus: 'conflict',
          errorCode: 'ERR_AUTH_IDENTITY_EXISTS',
          conflictingScope: 'cross_portfolio',
          conflictField: 'email',
          suggestedAction: 'RECONCILE_OR_CLOSE',
          message: 'This email already has an authentication identity that must be closed before reuse.',
        };
      }
    }

    return { conflict: false, factoryRow };
  }

  async inviteEmployeeDirectly(actor: AuthenticatedUser, dto: DirectInviteEmployeeDto) {
    if (!['md', 'factory-manager'].includes(actor.role)) {
      throw new ForbiddenException({
        errorCode: 'ERR_FORBIDDEN_ROLE',
        message: 'Only Managing Director or Factory Manager can send direct invitations',
      });
    }
    if (actor.role === 'factory-manager' && dto.role === 'factory-manager') {
      throw new ForbiddenException({
        errorCode: 'ERR_ROLE_ESCALATION',
        message: 'Factory Manager cannot invite another Factory Manager',
      });
    }
    if (!actor.assignedFactoryIds.includes(dto.factoryId)) {
      throw new ForbiddenException({
        errorCode: 'ERR_FORBIDDEN_CROSS_FACTORY',
        message: 'Factory is outside your authorized scope',
      });
    }

    const employeeId = dto.employeeId.trim().toUpperCase();
    const email = dto.email.trim().toLowerCase();
    const fullName = dto.fullName.trim();

    const createdReqId = await this.db.withTransaction(async (client) => {
      const conflictCheck = await this.evaluateIdentityConflict(client, actor, {
        employeeId,
        email,
        factoryId: dto.factoryId,
        enforceFactoryOwnership: true,
      });
      if (conflictCheck.conflict) {
        const payload = {
          errorCode: conflictCheck.errorCode,
          conflictField: conflictCheck.conflictField,
          existingProfileId: conflictCheck.existingProfileId,
          existingRequestId: conflictCheck.existingRequestId,
          existingStatus: conflictCheck.existingStatus,
          suggestedAction: conflictCheck.suggestedAction,
          message: conflictCheck.message,
        };
        if (conflictCheck.httpStatus === 'forbidden') {
          throw new ForbiddenException(payload);
        }
        throw new ConflictException(payload);
      }
      const factoryRow = conflictCheck.factoryRow!;

      await client.query(
        `INSERT INTO public.employee_enrollment (
           organization_id, factory_id, employee_id, email, intended_role, is_active
         ) VALUES ($1, $2, $3, $4, $5, TRUE)
         ON CONFLICT (organization_id, employee_id)
         DO UPDATE SET
           factory_id = EXCLUDED.factory_id,
           email = EXCLUDED.email,
           intended_role = EXCLUDED.intended_role,
           is_active = TRUE`,
        [actor.organizationId, dto.factoryId, employeeId, email, dto.role],
      );

      const insReq = await client.query<{ id: string }>(
        `INSERT INTO public.account_creation_requests (
           organization_id, factory_id, employee_id, full_name, email, phone, designation,
           requested_role, resolved_role, portfolio_md_id, assigned_approver_id, approver_role_tier,
           enrollment_verified, status
         ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, TRUE, 'PENDING_APPROVAL')
         RETURNING id`,
        [
          actor.organizationId,
          dto.factoryId,
          employeeId,
          fullName,
          email,
          dto.phone ?? null,
          dto.designation ?? null,
          dto.role === 'factory-manager' ? null : dto.role,
          dto.role,
          factoryRow.portfolio_md_id,
          actor.id,
          actor.role === 'md' ? 'md' : 'factory-manager',
        ],
      );

      await this.audit.record(
        {
          organizationId: actor.organizationId,
          factoryId: dto.factoryId,
          actorId: actor.id,
          actorEmployeeId: actor.employeeId,
          actorName: actor.name,
          actorRole: actor.role,
          action: 'DIRECT_EMPLOYEE_INVITATION_CREATED',
          entityType: 'account_creation_request',
          entityId: insReq.rows[0].id,
          newValues: { employeeId, email, role: dto.role, factoryId: dto.factoryId },
          result: 'success',
        },
        client,
      );

      return insReq.rows[0].id;
    });

    return this.executeProvisioning(
      actor,
      createdReqId,
      {
        role: dto.role,
        factoryId: dto.factoryId,
        factoryIds: dto.factoryIds,
      },
      false,
    );
  }

  async revokeRequest(actor: AuthenticatedUser, requestId: string, dto: RevokeAccountRequestDto) {
    const reason = dto.reason?.trim() || 'Invitation revoked by administrator';
    const revoked = await this.db.withTransaction(async (client) => {
      const res = await client.query<AccountRequestRecord>(
        `SELECT * FROM public.account_creation_requests WHERE id = $1 FOR UPDATE`,
        [requestId],
      );
      const req = res.rows[0];
      if (!req || req.organization_id !== actor.organizationId) {
        throw new NotFoundException({ errorCode: 'ERR_REQUEST_NOT_FOUND', message: 'Registration request not found' });
      }
      await this.assertActorCanDecideRequest(client, actor, req, req.approved_role ?? req.resolved_role ?? undefined, false);

      if (!['PENDING_APPROVAL', 'AWAITING_VERIFICATION', 'PROVISIONING_FAILED'].includes(req.status)) {
        throw new ConflictException({
          errorCode: 'ERR_INVALID_STATE_TRANSITION',
          message: `Cannot revoke request in ${req.status} state`,
        });
      }

      const upd = await client.query<AccountRequestRecord>(
        `UPDATE public.account_creation_requests
         SET status = 'EXPIRED',
             rejection_reason = $2,
             rejected_by = $3,
             rejected_at = NOW(),
             updated_at = NOW()
         WHERE id = $1
         RETURNING *`,
        [requestId, reason, actor.id],
      );

      await this.releaseUnlinkedEnrollmentEmail(client, req);

      if (req.provisioned_profile_id) {
        const archivedEmail = `closed+${req.provisioned_profile_id}@archived.stitchflow.local`;
        await client.query(
          `UPDATE public.profiles
           SET account_status = 'suspended',
               email = $2,
               updated_by = $3,
               updated_at = NOW()
           WHERE id = $1 AND account_status = 'pending'`,
          [req.provisioned_profile_id, archivedEmail, actor.id],
        );
        await client.query(
          `UPDATE public.employee_enrollment
           SET is_active = FALSE,
               email = $3
           WHERE organization_id = $1 AND UPPER(btrim(employee_id)) = $2`,
          [req.organization_id, req.employee_id.trim().toUpperCase(), archivedEmail],
        );
      } else {
        await this.releaseUnlinkedEnrollmentEmail(client, req);
      }

      await this.audit.record(
        {
          organizationId: actor.organizationId,
          factoryId: req.factory_id,
          actorId: actor.id,
          actorEmployeeId: actor.employeeId,
          actorName: actor.name,
          actorRole: actor.role,
          action: 'ACCOUNT_REQUEST_REVOKED',
          entityType: 'account_creation_request',
          entityId: req.id,
          previousValues: { status: req.status },
          newValues: { status: 'EXPIRED', reason },
          reason,
          result: 'success',
        },
        client,
      );

      return {
        record: upd.rows[0],
        supabaseUserId: req.supabase_user_id,
        provisionedProfileId: req.provisioned_profile_id,
      };
    });

    if (revoked.supabaseUserId) {
      if (typeof this.redis.del === 'function') {
        await this.redis.del(`sf:auth:purpose_grant:${revoked.supabaseUserId}`);
      }
      const admin = this.db.getSupabaseAdmin();
      const archivedAuthEmail = `closed+${revoked.provisionedProfileId ?? revoked.supabaseUserId}@archived.stitchflow.local`;
      const authRes = await admin.auth.admin.updateUserById?.(revoked.supabaseUserId, {
        email: archivedAuthEmail,
        email_confirm: true,
        ban_duration: '876000h',
        user_metadata: { accountClosed: true, closedAt: new Date().toISOString() },
      });
      if (authRes?.error) {
        throw new ServiceUnavailableException({
          errorCode: 'ERR_ACCOUNT_CLOSURE_AUTH_FAILED',
          message: `Invitation revoked in database, but auth identity closure failed: ${authRes.error.message}`,
          retryable: true,
        });
      }
    }

    return this.serializeRequest(revoked.record);
  }

  async cancelRequest(actor: AuthenticatedUser, requestId: string, dto: RevokeAccountRequestDto) {
    const reason = dto.reason?.trim() || 'Pending request cancelled by administrator';
    const cancelled = await this.db.withTransaction(async (client) => {
      const res = await client.query<AccountRequestRecord>(
        `SELECT * FROM public.account_creation_requests WHERE id = $1 FOR UPDATE`,
        [requestId],
      );
      const req = res.rows[0];
      if (!req || req.organization_id !== actor.organizationId) {
        throw new NotFoundException({ errorCode: 'ERR_REQUEST_NOT_FOUND', message: 'Registration request not found' });
      }
      await this.assertActorCanDecideRequest(client, actor, req, req.approved_role ?? req.resolved_role ?? undefined, false);

      if (req.status !== 'PENDING_APPROVAL' && req.status !== 'PROVISIONING_FAILED') {
        throw new ConflictException({
          errorCode: 'ERR_INVALID_STATE_TRANSITION',
          message: `Only pending or failed requests can be cancelled (current: ${req.status})`,
        });
      }

      const upd = await client.query<AccountRequestRecord>(
        `UPDATE public.account_creation_requests
         SET status = 'EXPIRED',
             rejection_reason = $2,
             rejected_by = $3,
             rejected_at = NOW(),
             updated_at = NOW()
         WHERE id = $1
         RETURNING *`,
        [requestId, reason, actor.id],
      );

      await this.releaseUnlinkedEnrollmentEmail(client, req);

      await this.audit.record(
        {
          organizationId: actor.organizationId,
          factoryId: req.factory_id,
          actorId: actor.id,
          actorEmployeeId: actor.employeeId,
          actorName: actor.name,
          actorRole: actor.role,
          action: 'ACCOUNT_REQUEST_CANCELLED',
          entityType: 'account_creation_request',
          entityId: req.id,
          previousValues: { status: req.status },
          newValues: { status: 'EXPIRED', reason },
          reason,
          result: 'success',
        },
        client,
      );

      return upd.rows[0];
    });

    return this.serializeRequest(cancelled);
  }

  async checkReRegistrationEligibility(
    actor: AuthenticatedUser,
    query: { employeeId?: string; email?: string; factoryId?: string },
  ) {
    if (actor.role !== 'md' && actor.role !== 'factory-manager') {
      throw new ForbiddenException({
        errorCode: 'ERR_INSUFFICIENT_PERMISSION',
        message: 'Only Managing Director or Factory Manager can check registration eligibility',
      });
    }
    const employeeId = query.employeeId?.trim().toUpperCase() || null;
    const email = query.email?.trim().toLowerCase() || null;
    if (!employeeId && !email) {
      throw new BadRequestException({
        errorCode: 'ERR_VALIDATION',
        message: 'Provide employeeId or email to check eligibility',
      });
    }

    const result = await this.evaluateIdentityConflict(this.db, actor, {
      employeeId,
      email,
      factoryId: query.factoryId,
      enforceFactoryOwnership: Boolean(query.factoryId),
    });

    if (result.conflict) {
      return {
        eligible: false,
        conflictingScope: result.conflictingScope,
        errorCode: result.errorCode,
        ...(result.existingProfileId ? { existingProfileId: result.existingProfileId } : {}),
        ...(result.existingRequestId ? { existingRequestId: result.existingRequestId } : {}),
        ...(result.existingStatus ? { existingStatus: result.existingStatus } : {}),
        ...(result.suggestedAction ? { suggestedAction: result.suggestedAction } : {}),
        message: result.message,
      };
    }

    return {
      eligible: true,
      conflictingScope: 'none',
      errorCode: null,
      message: 'Eligible for invitation or registration',
    };
  }

  async closeEmployeeAccount(actor: AuthenticatedUser, targetProfileId: string, dto: { reason?: string }) {
    if (actor.role !== 'md' && actor.role !== 'factory-manager') {
      throw new ForbiddenException({
        errorCode: 'ERR_INSUFFICIENT_PERMISSION',
        message: 'Only Managing Director or Factory Manager can close employee accounts',
      });
    }
    if (actor.id === targetProfileId) {
      throw new ForbiddenException({
        errorCode: 'ERR_SELF_APPROVAL_DENIED',
        message: 'Administrators cannot close their own account',
      });
    }
    const reason = dto.reason?.trim() || 'Authorized account closure for email reuse';

    const closed = await this.db.withTransaction(async (client) => {
      const profRes = await client.query<{
        id: string;
        organization_id: string;
        employee_id: string;
        email: string;
        role_code: RoleCode;
        account_status: string;
      }>(
        `SELECT id, organization_id, employee_id, email, role_code, account_status
         FROM public.profiles WHERE id = $1 FOR UPDATE`,
        [targetProfileId],
      );
      const target = profRes.rows[0];
      if (!target || target.organization_id !== actor.organizationId) {
        throw new NotFoundException({ errorCode: 'ERR_USER_NOT_FOUND', message: 'Employee account not found' });
      }
      if (target.role_code === 'md') {
        throw new ForbiddenException({
          errorCode: 'ERR_PRIVILEGE_ESCALATION_DENIED',
          message: 'Managing Director accounts must be managed via platform governance',
        });
      }
      if (target.role_code === 'factory-manager' && actor.role !== 'md') {
        throw new ForbiddenException({
          errorCode: 'ERR_PRIVILEGE_ESCALATION_DENIED',
          message: 'Only Managing Director can close Factory Manager accounts',
        });
      }

      const assignRes = await client.query<{ factory_id: string; is_active: boolean }>(
        `SELECT factory_id, is_active FROM public.user_assignments WHERE profile_id = $1`,
        [targetProfileId],
      );
      const targetFactoryIds = assignRes.rows.map((r) => r.factory_id);
      if (targetFactoryIds.some((fid) => !actor.assignedFactoryIds.includes(fid))) {
        throw new ForbiddenException({
          errorCode: 'ERR_FORBIDDEN_CROSS_FACTORY',
          message: 'Cannot close an employee belonging to another factory portfolio',
        });
      }

      const archivedEmail = `closed+${targetProfileId}@archived.stitchflow.local`;
      await client.query(
        `UPDATE public.profiles
         SET account_status = 'suspended',
             email = $2,
             updated_by = $3,
             updated_at = NOW()
         WHERE id = $1`,
        [targetProfileId, archivedEmail, actor.id],
      );

      await client.query(
        `UPDATE public.user_assignments SET is_active = FALSE, updated_at = NOW() WHERE profile_id = $1`,
        [targetProfileId],
      );
      await client.query(
        `UPDATE public.employee_enrollment
         SET is_active = FALSE,
             email = $3
         WHERE organization_id = $1 AND UPPER(btrim(employee_id)) = $2`,
        [actor.organizationId, target.employee_id.trim().toUpperCase(), archivedEmail],
      );

      let pendingSchemaClosure = false;
      await client.query('SAVEPOINT sp_close_acr');
      try {
        await client.query(
          `UPDATE public.account_creation_requests
           SET status = 'CLOSED',
               rejection_reason = $2,
               rejected_by = $3,
               rejected_at = NOW(),
               updated_at = NOW()
           WHERE provisioned_profile_id = $1
             AND status IN ('PENDING_APPROVAL', 'APPROVED_PROVISIONING', 'AWAITING_VERIFICATION', 'PROVISIONING_FAILED', 'ACTIVE')`,
          [targetProfileId, reason, actor.id],
        );
        await client.query('RELEASE SAVEPOINT sp_close_acr');
      } catch {
        await client.query('ROLLBACK TO SAVEPOINT sp_close_acr');
        await client.query('RELEASE SAVEPOINT sp_close_acr');
        await client.query(
          `UPDATE public.account_creation_requests
           SET status = 'EXPIRED',
               rejection_reason = $2,
               rejected_by = $3,
               rejected_at = NOW(),
               updated_at = NOW()
           WHERE provisioned_profile_id = $1
             AND status IN ('PENDING_APPROVAL', 'PROVISIONING_FAILED')`,
          [targetProfileId, reason, actor.id],
        );
        const remRes = await client.query<{ count: string }>(
          `SELECT COUNT(*)::text AS count
           FROM public.account_creation_requests
           WHERE provisioned_profile_id = $1
             AND status IN ('APPROVED_PROVISIONING', 'AWAITING_VERIFICATION', 'ACTIVE')`,
          [targetProfileId],
        );
        pendingSchemaClosure = Number(remRes.rows[0]?.count ?? '0') > 0;
      }

      await this.audit.record(
        {
          organizationId: actor.organizationId,
          factoryId: targetFactoryIds[0] ?? actor.primaryFactoryId,
          actorId: actor.id,
          actorEmployeeId: actor.employeeId,
          actorName: actor.name,
          actorRole: actor.role,
          action: 'ACCOUNT_CLOSED_FOR_REREGISTRATION',
          entityType: 'profile',
          entityId: targetProfileId,
          previousValues: { employeeId: target.employee_id, email: target.email, status: target.account_status },
          newValues: { status: 'suspended', archivedEmail, reason, pendingSchemaClosure },
          reason,
          result: 'success',
        },
        client,
      );

      return {
        id: targetProfileId,
        employeeId: target.employee_id,
        previousEmail: target.email,
        archivedEmail,
        pendingSchemaClosure,
      };
    });

    const admin = this.db.getSupabaseAdmin();
    if (typeof admin?.auth?.admin?.updateUserById !== 'function') {
      throw new ServiceUnavailableException({
        errorCode: 'ERR_ACCOUNT_CLOSURE_AUTH_FAILED',
        message: 'Supabase Auth admin client is unavailable; profile archived locally, retry closure to archive Auth identity.',
        retryable: true,
      });
    }

    const authUpdate = await admin.auth.admin.updateUserById(targetProfileId, {
      email: closed.archivedEmail,
      email_confirm: true,
      ban_duration: '876000h',
      user_metadata: {
        accountClosed: true,
        closedAt: new Date().toISOString(),
        closedBy: actor.id,
      },
    });
    if (authUpdate?.error) {
      throw new ServiceUnavailableException({
        errorCode: 'ERR_ACCOUNT_CLOSURE_AUTH_FAILED',
        message: `Profile archived locally, but auth identity closure failed: ${authUpdate.error.message}`,
        retryable: true,
      });
    }

    try {
      await this.redis.invalidateUserAuthCache(targetProfileId);
      if (typeof this.redis.del === 'function') {
        await this.redis.del(`sf:auth:purpose_grant:${targetProfileId}`);
      }
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      this.logger.error(`Auth cache invalidation failed during closeEmployeeAccount for ${targetProfileId}: ${msg}`);
      throw new ServiceUnavailableException({
        errorCode: 'ERR_ACCOUNT_CLOSURE_CACHE_FAILED',
        message: `Account archived, but auth cache invalidation failed: ${msg}. Retry closure before treating session revocation as complete.`,
        retryable: true,
      });
    }

    return {
      closed: true,
      id: closed.id,
      employeeId: closed.employeeId,
      archivedEmail: closed.archivedEmail,
      cacheInvalidated: true,
      pendingSchemaClosure: closed.pendingSchemaClosure,
      emailReleasedForReuse: !closed.pendingSchemaClosure,
    };
  }

  async getConsistencyAudit(actor: AuthenticatedUser) {
    if (actor.role !== 'md' && actor.role !== 'factory-manager') {
      throw new ForbiddenException({
        errorCode: 'ERR_INSUFFICIENT_PERMISSION',
        message: 'Only Managing Director or Factory Manager can run consistency audits',
      });
    }

    const [inactiveAssign, orphanReq] = await Promise.all([
      this.db.query<{ count: string }>(
        `SELECT COUNT(*)::text AS count
         FROM public.user_assignments ua
         JOIN public.profiles p ON p.id = ua.profile_id
         WHERE p.organization_id = $1
           AND ua.factory_id = ANY($2::uuid[])
           AND ua.is_active = TRUE
           AND p.account_status <> 'active'`,
        [actor.organizationId, actor.assignedFactoryIds],
      ),
      this.db.query<{ count: string }>(
        `SELECT COUNT(*)::text AS count
         FROM public.account_creation_requests r
         WHERE r.organization_id = $1
           AND r.factory_id = ANY($2::uuid[])
           AND r.status IN ('PENDING_APPROVAL', 'PROVISIONING_FAILED')
           AND r.created_at < NOW() - INTERVAL '30 days'`,
        [actor.organizationId, actor.assignedFactoryIds],
      ),
    ]);

    return {
      dryRun: true,
      scopedFactoriesCount: actor.assignedFactoryIds.length,
      activeAssignmentsOnInactiveProfiles: Number(inactiveAssign.rows[0]?.count ?? 0),
      stalePendingOrFailedRequests: Number(orphanReq.rows[0]?.count ?? 0),
    };
  }

  async approveRequest(actor: AuthenticatedUser, requestId: string, dto: ApproveAccountRequestDto) {
    return this.executeProvisioning(actor, requestId, dto, false);
  }

  async retryProvisioning(actor: AuthenticatedUser, requestId: string) {
    return this.executeProvisioning(actor, requestId, {}, true);
  }

  async rejectRequest(actor: AuthenticatedUser, requestId: string, dto: RejectAccountRequestDto) {
    const reason = dto.reason.trim();
    const resubmissionAllowed = dto.resubmissionAllowed ?? true;

    try {
      const updated = await this.db.withTransaction(async (client) => {
        const res = await client.query<AccountRequestRecord>(
          `SELECT * FROM public.account_creation_requests WHERE id = $1 FOR UPDATE`,
          [requestId],
        );
        const req = res.rows[0];
        if (!req || req.organization_id !== actor.organizationId) {
          throw new NotFoundException({ errorCode: 'ERR_REQUEST_NOT_FOUND', message: 'Registration request not found' });
        }

        await this.assertActorCanDecideRequest(client, actor, req, req.approved_role ?? req.resolved_role ?? undefined, false);

        if (req.status !== 'PENDING_APPROVAL' && req.status !== 'PROVISIONING_FAILED') {
          throw new ConflictException({
            errorCode: 'ERR_REQUEST_NOT_PENDING',
            message: `Cannot reject request in ${req.status} state`,
          });
        }
        if (req.provisioned_profile_id || req.supabase_user_id) {
          throw new ConflictException({
            errorCode: 'ERR_IDENTITY_ALREADY_PROVISIONED',
            message: 'Provisioned accounts must be suspended rather than rejected',
          });
        }

        await client.query(
          `UPDATE public.account_creation_requests
           SET status = 'REJECTED',
               rejected_by = $2,
               rejected_at = NOW(),
               rejection_reason = $3,
               resubmission_allowed = $4
           WHERE id = $1`,
          [requestId, actor.id, reason, resubmissionAllowed],
        );

        await this.releaseUnlinkedEnrollmentEmail(client, req);

        await this.audit.record(
          {
            organizationId: req.organization_id,
            factoryId: req.factory_id,
            unitId: req.unit_id,
            actorId: actor.id,
            actorEmployeeId: actor.employeeId,
            actorName: actor.name,
            actorRole: actor.role,
            action: 'ACCOUNT_CREATION_REJECTED',
            entityType: 'account_creation_request',
            entityId: requestId,
            previousValues: { status: req.status },
            newValues: {
              status: 'REJECTED',
              employeeId: req.employee_id,
              resubmissionAllowed,
            },
            reason,
            result: 'success',
          },
          client,
        );

        if (this.outbox) {
          const oversightIds = Array.from(
            new Set(
              [req.assigned_approver_id, req.portfolio_md_id].filter(
                (v): v is string => Boolean(v && v !== actor.id),
              ),
            ),
          );
          await this.outbox.enqueueInTransaction(client, {
            organizationId: req.organization_id,
            factoryId: req.factory_id,
            eventType: 'ACCOUNT_CREATION_REJECTED',
            actorUserId: actor.id,
            entityType: 'account_creation_request',
            entityId: requestId,
            productionLineId: req.line_id,
            idempotencyKey: `ACCOUNT_CREATION_REJECTED:${requestId}`,
            payload: {
              requestId,
              employeeId: req.employee_id,
              applicantName: req.full_name,
              rejectionReason: reason,
              oversightUserIds: oversightIds,
            },
          });
        }

        return req;
      });

      this.outbox?.scheduleDrain();

      return {
        requestId,
        employeeId: updated.employee_id,
        status: 'REJECTED',
        rejectionReason: reason,
        resubmissionAllowed,
      };
    } catch (err) {
      this.mapPgSchemaOrConflictError(err);
      throw err;
    }
  }

  async resendSetupInstructions(actor: AuthenticatedUser, requestId: string) {
    try {
      const req = await this.loadScopedRequestOrThrow(actor, requestId);
      if (req.status !== 'AWAITING_VERIFICATION' || !req.supabase_user_id) {
        throw new ConflictException({
          errorCode: 'ERR_SETUP_RESEND_NOT_ELIGIBLE',
          message: 'Setup instructions can only be resent for approved accounts awaiting verification',
        });
      }

      const cooldownOk = await this.redis.checkRateLimit(`sf:rl:setup_resend:${requestId}`, 1, 60);
      if (!cooldownOk) {
        throw new HttpException(
          { errorCode: 'ERR_RATE_LIMITED', message: 'Please wait 60 seconds before resending setup instructions' },
          HttpStatus.TOO_MANY_REQUESTS,
        );
      }

      const admin = this.db.getSupabaseAdmin();
      const { data: userLookup, error: lookupError } = await admin.auth.admin.getUserById(req.supabase_user_id);
      if (lookupError || !userLookup?.user) {
        throw new HttpException(
          { errorCode: 'ERR_AUTH_IDENTITY_MISSING', message: 'Unable to locate Supabase Auth user for setup email' },
          HttpStatus.SERVICE_UNAVAILABLE,
        );
      }
      if (userLookup.user.email_confirmed_at) {
        throw new ConflictException({
          errorCode: 'ERR_EMAIL_ALREADY_CONFIRMED',
          message: 'Employee email is already verified; user can sign in or use password recovery',
        });
      }

      const delivery = await this.sendSetupEmailAfterProvisioning(req.supabase_user_id, req.email, {
        employeeId: req.employee_id,
        name: req.full_name,
        organizationId: req.organization_id,
        factoryId: req.factory_id,
        role: req.approved_role ?? req.resolved_role ?? 'operator',
      });

      await this.db.withTransaction(async (client) => {
        await client.query(
          `UPDATE public.account_creation_requests
           SET setup_email_attempts = setup_email_attempts + 1,
               setup_email_sent_at = CASE WHEN $2 THEN NOW() ELSE setup_email_sent_at END,
               setup_email_last_error = $3
           WHERE id = $1`,
          [requestId, delivery.sent, delivery.errorMessage],
        );
        await this.audit.record(
          {
            organizationId: req.organization_id,
            factoryId: req.factory_id,
            actorId: actor.id,
            actorEmployeeId: actor.employeeId,
            actorName: actor.name,
            actorRole: actor.role,
            action: 'ACCOUNT_SETUP_INSTRUCTIONS_RESENT',
            entityType: 'account_creation_request',
            entityId: requestId,
            newValues: { sent: delivery.sent },
            result: delivery.sent ? 'success' : 'failed',
          },
          client,
        );
      });

      if (!delivery.sent) {
        throw new HttpException(
          {
            errorCode: 'ERR_SETUP_EMAIL_FAILED',
            message: delivery.errorMessage || 'Unable to deliver setup email right now',
          },
          HttpStatus.SERVICE_UNAVAILABLE,
        );
      }

      return {
        requestId,
        employeeId: req.employee_id,
        sent: true,
        message: 'Approved account verification and password setup instructions sent.',
      };
    } catch (err) {
      this.mapPgSchemaOrConflictError(err);
      throw err;
    }
  }

  private async executeProvisioning(
    actor: AuthenticatedUser,
    requestId: string,
    dto: ApproveAccountRequestDto,
    isRetry: boolean,
  ) {
    if (dto.role === 'md') {
      throw new ForbiddenException({
        errorCode: 'ERR_PRIVILEGE_ESCALATION_DENIED',
        message: 'Managing Director accounts must be provisioned via platform governance',
      });
    }

    try {
      // Phase A — TX 1: Acquire canonical locks, validate enrollment/scope/hierarchy, enter APPROVED_PROVISIONING
      const tx1 = await this.db.withTransaction(async (client) => {
        const preReqRes = await client.query<AccountRequestRecord>(
          `SELECT * FROM public.account_creation_requests WHERE id = $1 FOR UPDATE`,
          [requestId],
        );
        const preReq = preReqRes.rows[0];
        if (!preReq || preReq.organization_id !== actor.organizationId) {
          throw new NotFoundException({ errorCode: 'ERR_REQUEST_NOT_FOUND', message: 'Registration request not found' });
        }

        const requestedFactoryIds = Array.from(
          new Set([
            ...(dto.factoryIds ?? []),
            ...(dto.factoryId ? [dto.factoryId] : []),
            ...((!dto.factoryIds?.length && !dto.factoryId) ? [preReq.factory_id] : []),
          ]),
        ).sort();

        // Canonical deterministic lock order: lock ALL factories sorted by UUID BEFORE profiles / assignments
        await client.query(
          `SELECT id FROM public.factories WHERE organization_id = $1 AND id = ANY($2::uuid[]) ORDER BY id FOR UPDATE`,
          [preReq.organization_id, Array.from(new Set([...requestedFactoryIds, preReq.factory_id])).sort()],
        );

        const reqRes = await client.query<AccountRequestRecord>(
          `SELECT * FROM public.account_creation_requests WHERE id = $1 FOR UPDATE`,
          [requestId],
        );
        const req = reqRes.rows[0];

        if (!isRetry && req.status !== 'PENDING_APPROVAL') {
          throw new ConflictException({
            errorCode: 'ERR_REQUEST_NOT_PENDING',
            message: `Registration request is already in ${req.status} state`,
          });
        }
        if (isRetry && req.status !== 'PROVISIONING_FAILED') {
          throw new ConflictException({
            errorCode: 'ERR_RETRY_NOT_ELIGIBLE',
            message: `Only PROVISIONING_FAILED requests can be retried (current: ${req.status})`,
          });
        }

        const finalRole = (dto.role ?? req.approved_role ?? req.resolved_role) as RoleCode | undefined;
        if (!finalRole) {
          throw new BadRequestException({
            errorCode: 'ERR_TARGET_ROLE_REQUIRED',
            message: 'An authorized target role must be selected before approval',
          });
        }

        await this.assertActorCanDecideRequest(client, actor, req, finalRole, true);

        if (requestedFactoryIds.some((fid) => !actor.assignedFactoryIds.includes(fid))) {
          throw new ForbiddenException({
            errorCode: 'ERR_FORBIDDEN_CROSS_FACTORY',
            message: 'Cannot assign factories outside your authorized scope',
          });
        }
        if (requestedFactoryIds.length > 1 && !MULTI_FACTORY_ROLES.has(finalRole)) {
          throw new ForbiddenException({
            errorCode: 'ERR_ROLE_MULTI_FACTORY_DENIED',
            message: `Role ${finalRole} permits assignment to a single factory only`,
          });
        }
        if (!requestedFactoryIds.includes(req.factory_id) && finalRole !== 'factory-manager') {
          throw new ForbiddenException({
            errorCode: 'ERR_FORBIDDEN_CROSS_FACTORY',
            message: 'Approved employee must belong to their enrolled factory',
          });
        }

        const primaryFactoryId = dto.factoryId ?? (requestedFactoryIds.includes(req.factory_id) ? req.factory_id : requestedFactoryIds[0]);

        // Revalidate active enrollment & org & factory under lock
        const enrollRes = await client.query<{ employee_id: string }>(
          `SELECT e.employee_id
           FROM public.employee_enrollment e
           JOIN public.factories f ON f.id = e.factory_id AND f.organization_id = e.organization_id AND f.is_active = TRUE
           JOIN public.organizations o ON o.id = e.organization_id AND o.is_active = TRUE
           WHERE e.organization_id = $1
             AND UPPER(btrim(e.employee_id)) = $2
             AND e.factory_id = $3
             AND LOWER(btrim(e.email)) = $4
             AND e.is_active = TRUE
           FOR SHARE OF e, f, o`,
          [req.organization_id, req.employee_id.toUpperCase(), req.factory_id, req.email.toLowerCase()],
        );
        if (!enrollRes.rows.length) {
          if (req.enrollment_verified === false) {
            await client.query(
              `INSERT INTO public.employee_enrollment (
                 organization_id, factory_id, employee_id, email, intended_role, is_active
               ) VALUES ($1, $2, $3, $4, $5, TRUE)
               ON CONFLICT (organization_id, employee_id)
               DO UPDATE SET
                 factory_id = EXCLUDED.factory_id,
                 email = EXCLUDED.email,
                 intended_role = EXCLUDED.intended_role,
                 is_active = TRUE`,
              [req.organization_id, req.factory_id, req.employee_id.toUpperCase(), req.email.toLowerCase(), finalRole],
            );
            await client.query(
              `UPDATE public.account_creation_requests SET enrollment_verified = TRUE WHERE id = $1`,
              [req.id],
            );
          } else {
            throw new ForbiddenException({
              errorCode: 'ERR_ENROLLMENT_REQUIRED',
              message: 'Employee enrollment is no longer active or valid',
            });
          }
        }

        // Validate MD ownership portfolio consistency across all requested factories
        if (requestedFactoryIds.length > 0) {
          const validFacs = await client.query<{ id: string }>(
            `SELECT f.id FROM public.factories f
             JOIN public.user_assignments actor_ua
               ON actor_ua.profile_id = $3 AND actor_ua.factory_id = f.id AND actor_ua.is_active = TRUE
             WHERE f.id = ANY($1::uuid[]) AND f.organization_id = $2 AND f.is_active = TRUE`,
            [requestedFactoryIds, req.organization_id, actor.id],
          );
          if (validFacs.rowCount !== requestedFactoryIds.length) {
            throw new ForbiddenException({
              errorCode: 'ERR_FORBIDDEN_CROSS_FACTORY',
              message: 'One or more target factories are invalid or unauthorized',
            });
          }

          if (req.portfolio_md_id && requestedFactoryIds.length > 1) {
            const crossPortfolio = await client.query<{ cnt: number }>(
              `SELECT COUNT(*)::int AS cnt
               FROM unnest($1::uuid[]) AS fid
               LEFT JOIN public.user_assignments ua_owner
                 ON ua_owner.factory_id = fid AND ua_owner.is_active = TRUE AND ua_owner.is_md_owner = TRUE
               WHERE ua_owner.profile_id IS DISTINCT FROM $2`,
              [requestedFactoryIds, req.portfolio_md_id],
            );
            if ((crossPortfolio.rows[0]?.cnt ?? 0) > 0) {
              throw new ForbiddenException({
                errorCode: 'ERR_CROSS_PORTFOLIO_DENIED',
                message: 'Multi-factory assignment cannot cross MD ownership portfolios',
              });
            }
          }
        }

        const unitId = dto.unitId ?? req.unit_id ?? null;
        const departmentId = dto.departmentId ?? req.department_id ?? null;
        const lineId = dto.lineId ?? req.line_id ?? null;
        const workstationId = dto.workstationId ?? req.workstation_id ?? null;
        await this.validateHierarchyScope(client, primaryFactoryId, {
          unitId,
          departmentId,
          lineId,
          workstationId,
        });

        await client.query(
          `UPDATE public.account_creation_requests
           SET status = 'APPROVED_PROVISIONING',
               approved_role = $2,
               approved_by = $3,
               approved_at = COALESCE(approved_at, NOW()),
               unit_id = $4,
               department_id = $5,
               line_id = $6,
               workstation_id = $7,
               provisioning_attempts = provisioning_attempts + 1,
               provisioning_started_at = NOW(),
               last_provisioning_error = NULL
           WHERE id = $1`,
          [requestId, finalRole, actor.id, unitId, departmentId, lineId, workstationId],
        );

        return {
          req,
          finalRole: finalRole as AssignableNonMdRole,
          requestedFactoryIds,
          primaryFactoryId,
          unitId,
          departmentId,
          lineId,
          workstationId,
        };
      });

      // Phase B — Create (or reuse on partial retry) exactly ONE Supabase Auth user
      const admin = this.db.getSupabaseAdmin();
      const env = loadEnv();
      let supabaseUserId = tx1.req.supabase_user_id;
      let setupEmailSent = false;
      let setupEmailError: string | null = null;
      let authCreatedThisRun = false;

      if (supabaseUserId) {
        const { data: existingAuth, error: getErr } = await admin.auth.admin.getUserById(supabaseUserId);
        if (getErr || !existingAuth?.user) {
          supabaseUserId = null;
        }
      }

      if (!supabaseUserId) {
        const metadata = {
          employeeId: tx1.req.employee_id,
          name: tx1.req.full_name,
          organizationId: tx1.req.organization_id,
          factoryId: tx1.primaryFactoryId,
          role: tx1.finalRole,
        };

        const inviteRes = await admin.auth.admin.inviteUserByEmail(tx1.req.email, {
          redirectTo: env.emailRedirectUrl,
          data: metadata,
        });

        if (!inviteRes.error && inviteRes.data?.user) {
          supabaseUserId = inviteRes.data.user.id;
          setupEmailSent = true;
          authCreatedThisRun = true;
        } else {
          // Neutralize orphan unlinked Auth identities created via direct Supabase /signup before falling back
          const inviteErrMsg = inviteRes.error?.message || '';
          if (/already.*(registered|exists)/i.test(inviteErrMsg)) {
            await this.purgeUnlinkedOrphanAuthUser(tx1.req.email);
            const retryInvite = await admin.auth.admin.inviteUserByEmail(tx1.req.email, {
              redirectTo: env.emailRedirectUrl,
              data: metadata,
            });
            if (!retryInvite.error && retryInvite.data?.user) {
              supabaseUserId = retryInvite.data.user.id;
              setupEmailSent = true;
              authCreatedThisRun = true;
            }
          }

          if (!supabaseUserId) {
            // Fallback to createUser (email_confirm: false, CSPRNG temp secret) if invite SMTP/rate-limit failed
            const createdRes = await admin.auth.admin.createUser({
              email: tx1.req.email,
              password: generateTempAuthPassword(),
              email_confirm: false,
              user_metadata: metadata,
            });
            if (createdRes.error || !createdRes.data?.user) {
              const errMsg = inviteRes.error?.message || createdRes.error?.message || 'Supabase Auth provisioning failed';
              await this.markProvisioningFailed(tx1.req, actor, null, errMsg);
              throw new HttpException(
                {
                  errorCode: 'ERR_PROVISIONING_FAILED',
                  message: 'Unable to create authentication identity; request marked for safe retry',
                  requestId,
                },
                HttpStatus.SERVICE_UNAVAILABLE,
              );
            }
            supabaseUserId = createdRes.data.user.id;
            authCreatedThisRun = true;
            setupEmailSent = false;
            setupEmailError = inviteRes.error?.message || 'Setup email delivery pending retry';
          }
        }
      }

      if (setupEmailSent && supabaseUserId && typeof this.redis.setJson === 'function') {
        const issuedAtSec = Math.floor(Date.now() / 1000);
        await this.redis.setJson(
          `sf:auth:purpose_grant:${supabaseUserId}`,
          {
            jti: crypto.randomUUID(),
            purpose: 'invite',
            issuedAtSec,
            expiresAtSec: issuedAtSec + 86400,
          },
          86400,
        );
      }

      // Phase C — Commit Application Profile + Assignments + AWAITING_VERIFICATION in TX 2
      try {
        await this.db.withTransaction(async (client) => {
          await client.query(
            `SELECT id FROM public.factories WHERE id = ANY($1::uuid[]) ORDER BY id FOR UPDATE`,
            [tx1.requestedFactoryIds],
          );
          await client.query(`SELECT id FROM public.account_creation_requests WHERE id = $1 FOR UPDATE`, [requestId]);

          await client.query(
            `INSERT INTO public.profiles (
               id, organization_id, employee_id, name, email, phone, designation,
               role_code, account_status, approved_by, approved_at, created_by
             ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, 'pending', $9, NOW(), $9)
             ON CONFLICT (id) DO NOTHING`,
            [
              supabaseUserId,
              tx1.req.organization_id,
              tx1.req.employee_id,
              tx1.req.full_name,
              tx1.req.email,
              tx1.req.phone,
              tx1.req.designation,
              tx1.finalRole,
              actor.id,
            ],
          );

          await client.query(
            `INSERT INTO public.user_assignments (
               profile_id, factory_id, unit_id, department_id, line_id, workstation_id, is_primary, is_active
             )
             SELECT $1,
                    fid,
                    CASE WHEN fid = $2::uuid THEN $4::uuid ELSE NULL END,
                    CASE WHEN fid = $2::uuid THEN $5::uuid ELSE NULL END,
                    CASE WHEN fid = $2::uuid THEN $6::uuid ELSE NULL END,
                    CASE WHEN fid = $2::uuid THEN $7::uuid ELSE NULL END,
                    (fid = $2::uuid),
                    TRUE
             FROM unnest($3::uuid[]) AS fid
             WHERE NOT EXISTS (
               SELECT 1 FROM public.user_assignments cur
               WHERE cur.profile_id = $1 AND cur.factory_id = fid AND cur.is_active = TRUE
             )`,
            [
              supabaseUserId,
              tx1.primaryFactoryId,
              tx1.requestedFactoryIds,
              tx1.unitId,
              tx1.departmentId,
              tx1.lineId,
              tx1.workstationId,
            ],
          );

          await client.query(
            `UPDATE public.account_creation_requests
             SET status = 'AWAITING_VERIFICATION',
                 supabase_user_id = $2,
                 provisioned_profile_id = $2,
                 setup_email_attempts = setup_email_attempts + CASE WHEN $3 THEN 1 ELSE 0 END,
                 setup_email_sent_at = CASE WHEN $3 THEN NOW() ELSE setup_email_sent_at END,
                 setup_email_last_error = $4,
                 last_provisioning_error = NULL
             WHERE id = $1`,
            [requestId, supabaseUserId, setupEmailSent, setupEmailError],
          );

          await this.audit.record(
            {
              organizationId: tx1.req.organization_id,
              factoryId: tx1.primaryFactoryId,
              unitId: tx1.unitId,
              actorId: actor.id,
              actorEmployeeId: actor.employeeId,
              actorName: actor.name,
              actorRole: actor.role,
              action: 'ACCOUNT_CREATION_APPROVED',
              entityType: 'account_creation_request',
              entityId: requestId,
              previousValues: { status: tx1.req.status },
              newValues: {
                status: 'AWAITING_VERIFICATION',
                provisionedProfileId: supabaseUserId,
                employeeId: tx1.req.employee_id,
                approvedRole: tx1.finalRole,
                factoryIds: tx1.requestedFactoryIds,
                setupEmailSent,
              },
              reason: dto.reason ?? null,
              result: 'success',
            },
            client,
          );

          if (this.outbox) {
            await this.outbox.enqueueInTransaction(client, {
              organizationId: tx1.req.organization_id,
              factoryId: tx1.primaryFactoryId,
              eventType: 'ACCOUNT_CREATION_APPROVED',
              actorUserId: actor.id,
              entityType: 'account_creation_request',
              entityId: requestId,
              productionLineId: tx1.lineId,
              idempotencyKey: `ACCOUNT_CREATION_APPROVED:${requestId}`,
              payload: {
                requestId,
                provisionedProfileId: supabaseUserId,
                employeeId: tx1.req.employee_id,
                applicantName: tx1.req.full_name,
                approvedRole: tx1.finalRole,
                setupEmailSent,
              },
            });
          }
        });
      } catch (dbErr) {
        // Compensate if TX 2 failed before committing public.profiles
        let retainedAuthId: string | null = supabaseUserId;
        let hasProfile = false;
        try {
          const check = await this.db.query<{ id: string }>(`SELECT id FROM public.profiles WHERE id = $1`, [supabaseUserId]);
          hasProfile = check.rows.length > 0;
          if (!hasProfile && authCreatedThisRun && supabaseUserId) {
            const delRes = await admin.auth.admin.deleteUser(supabaseUserId);
            if (!delRes.error) {
              retainedAuthId = null;
            } else {
              this.logger.error(`Compensating Auth cleanup failed for request ${requestId}; preserving supabase_user_id for idempotent retry`);
            }
          }
        } catch {
          this.logger.error(`Failed to reconcile provisioning compensation for request ${requestId}`);
        }

        if (hasProfile) {
          throw dbErr;
        }
        const errMsg = dbErr instanceof Error ? dbErr.message : 'Database provisioning transaction failed';
        await this.markProvisioningFailed(tx1.req, actor, retainedAuthId, errMsg);
        if ((dbErr as { code?: string }).code === '23505') {
          throw new ConflictException({
            errorCode: 'ERR_DUPLICATE_EMPLOYEE_ID',
            message: 'Employee account already exists',
          });
        }
        throw dbErr;
      }

      if (supabaseUserId) {
        await this.redis.invalidateUserAuthCache(supabaseUserId);
      }
      this.outbox?.scheduleDrain();

      return {
        requestId,
        employeeId: tx1.req.employee_id,
        profileId: supabaseUserId,
        status: 'AWAITING_VERIFICATION' as AccountRequestStatus,
        accountStatus: 'pending',
        approvedRole: tx1.finalRole,
        factoryIds: tx1.requestedFactoryIds,
        primaryFactoryId: tx1.primaryFactoryId,
        setupEmailSent,
        setupEmailWarning: setupEmailSent
          ? null
          : 'Account approved and provisioned, but email setup delivery was delayed. Use Resend Setup Instructions.',
      };
    } catch (err) {
      this.mapPgSchemaOrConflictError(err);
      throw err;
    }
  }

  private async purgeUnlinkedOrphanAuthUser(email: string): Promise<void> {
    try {
      const existingProfile = await this.db.query<{ id: string }>(
        `SELECT id FROM public.profiles WHERE LOWER(btrim(email)) = $1 LIMIT 1`,
        [email],
      );
      if (existingProfile.rows.length > 0) return;

      const orphanAuth = await this.db.query<{ id: string }>(
        `SELECT id FROM auth.users WHERE LOWER(btrim(email)) = $1 LIMIT 1`,
        [email],
      );
      const orphanId = orphanAuth.rows[0]?.id;
      if (!orphanId) return;

      // Double-check profile absence by id before deleting orphan Auth identity
      const profileById = await this.db.query<{ id: string }>(`SELECT id FROM public.profiles WHERE id = $1`, [orphanId]);
      if (profileById.rows.length === 0) {
        await this.db.getSupabaseAdmin().auth.admin.deleteUser(orphanId);
        this.logger.warn(`Purged unlinked pre-approval Auth orphan before provisioning (${email})`);
      }
    } catch {
      // Non-fatal: continue normal provisioning error handling if lookup isn't permitted
    }
  }

  private async markProvisioningFailed(
    req: AccountRequestRecord,
    actor: AuthenticatedUser,
    retainedSupabaseUserId: string | null,
    errorMessage: string,
  ) {
    try {
      await this.db.withTransaction(async (client) => {
        await client.query(
          `UPDATE public.account_creation_requests
           SET status = 'PROVISIONING_FAILED',
               supabase_user_id = COALESCE($2, supabase_user_id),
               last_provisioning_error = $3
           WHERE id = $1`,
          [req.id, retainedSupabaseUserId, errorMessage.slice(0, 500)],
        );
        await this.audit.record(
          {
            organizationId: req.organization_id,
            factoryId: req.factory_id,
            actorId: actor.id,
            actorEmployeeId: actor.employeeId,
            actorName: actor.name,
            actorRole: actor.role,
            action: 'ACCOUNT_PROVISIONING_FAILED',
            entityType: 'account_creation_request',
            entityId: req.id,
            newValues: { status: 'PROVISIONING_FAILED', employeeId: req.employee_id },
            reason: errorMessage.slice(0, 300),
            result: 'failed',
          },
          client,
        );
        if (this.outbox) {
          const targets = Array.from(
            new Set([actor.id, req.portfolio_md_id, req.assigned_approver_id].filter((v): v is string => Boolean(v))),
          );
          await this.outbox.enqueueInTransaction(client, {
            organizationId: req.organization_id,
            factoryId: req.factory_id,
            eventType: 'ACCOUNT_PROVISIONING_FAILED',
            actorUserId: null,
            entityType: 'account_creation_request',
            entityId: req.id,
            idempotencyKey: `ACCOUNT_PROVISIONING_FAILED:${req.id}:a${req.provisioning_attempts + 1}`,
            payload: {
              requestId: req.id,
              employeeId: req.employee_id,
              eligibleApproverIds: targets,
            },
          });
        }
      });
      this.outbox?.scheduleDrain();
    } catch (persistErr) {
      this.logger.error(`Unable to persist PROVISIONING_FAILED state for ${req.id}: ${persistErr instanceof Error ? persistErr.message : String(persistErr)}`);
    }
  }

  private async sendSetupEmailAfterProvisioning(
    userId: string,
    email: string,
    metadata: Record<string, unknown>,
  ): Promise<{ sent: boolean; errorMessage: string | null }> {
    const env = loadEnv();
    const grantKey = `sf:auth:purpose_grant:${userId}`;
    const issuedAtSec = Math.floor(Date.now() / 1000);
    if (typeof this.redis.setJson === 'function') {
      await this.redis.setJson(
        grantKey,
        {
          jti: crypto.randomUUID(),
          purpose: 'invite',
          issuedAtSec,
          expiresAtSec: issuedAtSec + 86400,
        },
        86400,
      );
    }
    try {
      const inviteRes = await this.db.getSupabaseAdmin().auth.admin.inviteUserByEmail(email, {
        redirectTo: env.emailRedirectUrl,
        data: metadata,
      });
      if (!inviteRes.error) {
        return { sent: true, errorMessage: null };
      }
      // If user already exists in Auth (email unconfirmed), use recovery/signup link cleanly for approved account
      const recoverRes = await this.db.getSupabasePublic().auth.resetPasswordForEmail(email, {
        redirectTo: env.passwordResetRedirectUrl,
      });
      if (!recoverRes.error) {
        return { sent: true, errorMessage: null };
      }
      if (typeof this.redis.del === 'function') {
        await this.redis.del(grantKey);
      }
      return { sent: false, errorMessage: recoverRes.error.message || inviteRes.error.message };
    } catch (err) {
      if (typeof this.redis.del === 'function') {
        await this.redis.del(grantKey);
      }
      return { sent: false, errorMessage: err instanceof Error ? err.message : 'Email delivery error' };
    }
  }

  private async resolveSuperiorAssignment(
    organizationId: string,
    factoryId: string,
    resolvedRole: AssignableNonMdRole | null,
    reportingSupervisorId: string | null,
    lineId: string | null,
    departmentId: string | null,
    portfolioMdId: string | null,
  ): Promise<ResolvedSuperiorResult> {
    if (resolvedRole === 'factory-manager') {
      return {
        assignedApproverId: portfolioMdId,
        approverRoleTier: portfolioMdId ? 'md' : 'unresolved',
        eligibleApproverIds: portfolioMdId ? [portfolioMdId] : [],
      };
    }

    const fms = await this.findActiveUsersInFactory(organizationId, factoryId, ['factory-manager']);

    if (resolvedRole === 'supervisor') {
      if (fms.length > 0) {
        return {
          assignedApproverId: fms.length === 1 ? fms[0] : null,
          approverRoleTier: 'factory-manager',
          eligibleApproverIds: fms,
        };
      }
      if (portfolioMdId) {
        return {
          assignedApproverId: portfolioMdId,
          approverRoleTier: 'md',
          eligibleApproverIds: [portfolioMdId],
        };
      }
      return { assignedApproverId: null, approverRoleTier: 'unresolved', eligibleApproverIds: [] };
    }

    if (resolvedRole && SUPERIOR_DESIGNATED_ROLES.has(resolvedRole)) {
      const explicitSuperior = reportingSupervisorId
        ? await this.verifyActiveSuperior(organizationId, factoryId, reportingSupervisorId)
        : null;
      if (explicitSuperior) {
        return {
          assignedApproverId: explicitSuperior,
          approverRoleTier: resolvedRole === 'qc-inspector' ? 'qc-superior' : 'dept-superior',
          eligibleApproverIds: Array.from(new Set([explicitSuperior, ...fms])),
        };
      }
      if (departmentId && resolvedRole === 'store-dispatch') {
        const deptFms = await this.findActiveUsersInFactory(organizationId, factoryId, ['factory-manager'], null, departmentId);
        if (deptFms.length > 0) {
          return {
            assignedApproverId: deptFms.length === 1 ? deptFms[0] : null,
            approverRoleTier: 'factory-manager',
            eligibleApproverIds: deptFms,
          };
        }
      }
      if (fms.length > 0) {
        return {
          assignedApproverId: fms.length === 1 ? fms[0] : null,
          approverRoleTier: 'factory-manager',
          eligibleApproverIds: fms,
        };
      }
      if (portfolioMdId) {
        return {
          assignedApproverId: portfolioMdId,
          approverRoleTier: 'md',
          eligibleApproverIds: [portfolioMdId],
        };
      }
      return { assignedApproverId: null, approverRoleTier: 'unresolved', eligibleApproverIds: [] };
    }

    // All non-MD employee requests route exclusively to active Factory Managers (or portfolio MD fallback)
    if (fms.length > 0) {
      return {
        assignedApproverId: fms.length === 1 ? fms[0] : null,
        approverRoleTier: 'factory-manager',
        eligibleApproverIds: fms,
      };
    }
    if (portfolioMdId) {
      return {
        assignedApproverId: portfolioMdId,
        approverRoleTier: 'md',
        eligibleApproverIds: [portfolioMdId],
      };
    }
    return { assignedApproverId: null, approverRoleTier: 'unresolved', eligibleApproverIds: [] };
  }

  private async findActiveUsersInFactory(
    organizationId: string,
    factoryId: string,
    roles: string[],
    lineId?: string | null,
    departmentId?: string | null,
  ): Promise<string[]> {
    const res = await this.db.query<{ id: string }>(
      `SELECT DISTINCT p.id
       FROM public.profiles p
       JOIN public.user_assignments ua
         ON ua.profile_id = p.id
        AND ua.factory_id = $2
        AND ua.is_active = TRUE
       WHERE p.organization_id = $1
         AND p.account_status = 'active'
         AND p.role_code = ANY($3::text[])
         AND (p.role_code <> 'md' OR ua.is_md_owner = TRUE)
         AND ($4::uuid IS NULL OR ua.line_id IS NULL OR ua.line_id = $4)
         AND ($5::uuid IS NULL OR ua.department_id IS NULL OR ua.department_id = $5)
       ORDER BY p.id`,
      [organizationId, factoryId, roles, lineId ?? null, departmentId ?? null],
    );
    return res.rows.map((r) => r.id);
  }

  private async verifyActiveSuperior(
    organizationId: string,
    factoryId: string,
    profileId: string,
  ): Promise<string | null> {
    const res = await this.db.query<{ id: string }>(
      `SELECT p.id
       FROM public.profiles p
       JOIN public.user_assignments ua
         ON ua.profile_id = p.id AND ua.factory_id = $2 AND ua.is_active = TRUE
       WHERE p.id = $3 AND p.organization_id = $1 AND p.account_status = 'active'
         AND p.role_code IN ('md', 'factory-manager', 'supervisor')
         AND (p.role_code <> 'md' OR ua.is_md_owner = TRUE)
       LIMIT 1`,
      [organizationId, factoryId, profileId],
    );
    return res.rows[0]?.id ?? null;
  }

  private async validateHierarchyScope(
    runner: { query: DatabaseService['query'] },
    factoryId: string,
    hierarchy: {
      unitId: string | null;
      departmentId: string | null;
      lineId: string | null;
      workstationId: string | null;
    },
  ) {
    if (hierarchy.unitId) {
      const u = await runner.query<{ id: string }>(
        `SELECT id FROM public.units WHERE id = $1 AND factory_id = $2 AND is_active = TRUE`,
        [hierarchy.unitId, factoryId],
      );
      if (!u.rows.length) {
        throw new BadRequestException({ errorCode: 'ERR_INVALID_HIERARCHY_SCOPE', message: 'Selected unit does not belong to factory' });
      }
    }
    if (hierarchy.departmentId) {
      const d = await runner.query<{ id: string }>(
        `SELECT d.id FROM public.departments d
         JOIN public.units u ON u.id = d.unit_id AND u.is_active = TRUE
         WHERE d.id = $1 AND u.factory_id = $2 AND d.is_active = TRUE
           AND ($3::uuid IS NULL OR d.unit_id = $3)`,
        [hierarchy.departmentId, factoryId, hierarchy.unitId],
      );
      if (!d.rows.length) {
        throw new BadRequestException({ errorCode: 'ERR_INVALID_HIERARCHY_SCOPE', message: 'Selected department does not belong to factory/unit' });
      }
    }
    if (hierarchy.lineId) {
      const pl = await runner.query<{ id: string }>(
        `SELECT pl.id FROM public.production_lines pl
         JOIN public.departments d ON d.id = pl.department_id AND d.is_active = TRUE
         JOIN public.units u ON u.id = d.unit_id AND u.is_active = TRUE
         WHERE pl.id = $1 AND pl.factory_id = $2 AND pl.is_active = TRUE`,
        [hierarchy.lineId, factoryId],
      );
      if (!pl.rows.length) {
        throw new BadRequestException({ errorCode: 'ERR_INVALID_HIERARCHY_SCOPE', message: 'Selected production line does not belong to factory' });
      }
    }
    if (hierarchy.workstationId) {
      const w = await runner.query<{ id: string }>(
        `SELECT w.id FROM public.workstations w
         JOIN public.production_lines pl ON pl.id = w.line_id AND pl.is_active = TRUE
         WHERE w.id = $1 AND pl.factory_id = $2 AND w.is_active = TRUE
           AND ($3::uuid IS NULL OR w.line_id = $3)`,
        [hierarchy.workstationId, factoryId, hierarchy.lineId],
      );
      if (!w.rows.length) {
        throw new BadRequestException({ errorCode: 'ERR_INVALID_HIERARCHY_SCOPE', message: 'Selected workstation does not belong to factory/line' });
      }
    }
  }

  private async loadScopedRequestOrThrow(actor: AuthenticatedUser, requestId: string): Promise<AccountRequestRecord> {
    if (!['md', 'factory-manager'].includes(actor.role)) {
      throw new ForbiddenException({
        errorCode: 'ERR_INSUFFICIENT_PERMISSION',
        message: 'Only Managing Director or Factory Manager can access account creation requests',
      });
    }
    const scope = this.buildActorSqlFilter(actor);
    const res = await this.db.query<AccountRequestRecord>(
      `SELECT r.*, f.code AS factory_code, f.name AS factory_name, o.code AS organization_code
       FROM public.account_creation_requests r
       JOIN public.factories f ON f.id = r.factory_id
       JOIN public.organizations o ON o.id = r.organization_id
       WHERE r.id = $4 AND ${scope}`,
      [actor.organizationId, actor.assignedFactoryIds, actor.id, requestId],
    );
    const row = res.rows[0];
    if (!row) {
      throw new NotFoundException({ errorCode: 'ERR_REQUEST_NOT_FOUND', message: 'Registration request not found' });
    }
    return row;
  }

  private async assertActorCanDecideRequest(
    client: PoolClient,
    actor: AuthenticatedUser,
    req: AccountRequestRecord,
    targetRole: RoleCode | undefined,
    isApproval: boolean,
  ) {
    if (
      actor.id === req.provisioned_profile_id ||
      actor.employeeId.trim().toUpperCase() === req.employee_id.trim().toUpperCase() ||
      actor.email.trim().toLowerCase() === req.email.trim().toLowerCase()
    ) {
      throw new ForbiddenException({
        errorCode: 'ERR_SELF_APPROVAL_DENIED',
        message: 'Employees cannot approve or reject their own account creation request',
      });
    }

    if (!actor.assignedFactoryIds.includes(req.factory_id)) {
      throw new ForbiddenException({
        errorCode: 'ERR_FORBIDDEN_CROSS_FACTORY',
        message: 'Request belongs to a factory outside your authorized scope',
      });
    }

    if (actor.role !== 'md' && actor.role !== 'factory-manager') {
      throw new ForbiddenException({
        errorCode: 'ERR_INSUFFICIENT_PERMISSION',
        message: 'Only Managing Director or Factory Manager can decide account creation requests',
      });
    }

    const liveAssign = await client.query<{ is_md_owner: boolean; line_id: string | null; role_code: RoleCode }>(
      `SELECT ua.is_md_owner, ua.line_id, p.role_code
       FROM public.profiles p
       JOIN public.user_assignments ua ON ua.profile_id = p.id AND ua.factory_id = $2 AND ua.is_active = TRUE
       WHERE p.id = $1 AND p.organization_id = $3 AND p.account_status = 'active'`,
      [actor.id, req.factory_id, actor.organizationId],
    );
    if (!liveAssign.rows.length) {
      throw new ForbiddenException({
        errorCode: 'ERR_FORBIDDEN_CROSS_FACTORY',
        message: 'Actor holds no active assignment in target factory',
      });
    }

    const actorRole = liveAssign.rows[0].role_code;
    if (actorRole === 'md') {
      if (!liveAssign.rows.some((r) => r.is_md_owner)) {
        throw new ForbiddenException({
          errorCode: 'ERR_FORBIDDEN_CROSS_FACTORY',
          message: 'MD must hold exclusive ownership of target factory',
        });
      }
      if (req.portfolio_md_id && req.portfolio_md_id !== actor.id) {
        throw new ForbiddenException({
          errorCode: 'ERR_FORBIDDEN_CROSS_FACTORY',
          message: 'MD cannot manage another MD portfolio registration request',
        });
      }
    }

    if (targetRole === 'md') {
      throw new ForbiddenException({
        errorCode: 'ERR_PRIVILEGE_ESCALATION_DENIED',
        message: 'Peer Managing Director accounts must be provisioned via platform governance',
      });
    }

    if (targetRole === 'factory-manager') {
      if (actorRole !== 'md') {
        throw new ForbiddenException({
          errorCode: 'ERR_PRIVILEGE_ESCALATION_DENIED',
          message: 'Only the assigned Managing Director can approve or reject Factory Manager accounts',
        });
      }
      return;
    }

    if (actorRole === 'md' || actorRole === 'factory-manager') {
      return;
    }

    throw new ForbiddenException({
      errorCode: 'ERR_INSUFFICIENT_PERMISSION',
      message: 'Only Managing Director or Factory Manager can decide account creation requests',
    });
  }

  private buildActorSqlFilter(actor: AuthenticatedUser): string {
    const base = `
      r.organization_id = $1
      AND r.factory_id = ANY($2::uuid[])
      AND EXISTS (
        SELECT 1
        FROM public.user_assignments actor_ua
        JOIN public.profiles actor_p
          ON actor_p.id = actor_ua.profile_id
         AND actor_p.organization_id = $1
         AND actor_p.account_status = 'active'
        WHERE actor_ua.profile_id = $3
          AND actor_ua.factory_id = r.factory_id
          AND actor_ua.is_active = TRUE
          AND (actor_p.role_code <> 'md' OR actor_ua.is_md_owner = TRUE)
      )`;

    if (actor.role === 'md') {
      return `${base} AND (r.portfolio_md_id IS NULL OR r.portfolio_md_id = $3)`;
    }
    if (actor.role === 'factory-manager') {
      return `${base} AND COALESCE(r.approved_role, r.resolved_role, '') <> 'factory-manager'`;
    }
    return '1 = 0';
  }

  private serializeRequest(row: AccountRequestRecord) {
    return {
      id: row.id,
      organizationId: row.organization_id,
      organizationCode: row.organization_code ?? null,
      factoryId: row.factory_id,
      factoryCode: row.factory_code ?? null,
      factoryName: row.factory_name ?? null,
      employeeId: row.employee_id,
      fullName: row.full_name,
      email: row.email,
      phone: row.phone,
      designation: row.designation,
      requestedRole: row.requested_role,
      resolvedRole: row.resolved_role,
      approvedRole: row.approved_role,
      unitId: row.unit_id,
      departmentId: row.department_id,
      lineId: row.line_id,
      workstationId: row.workstation_id,
      portfolioMdId: row.portfolio_md_id,
      assignedApproverId: row.assigned_approver_id,
      approverRoleTier: row.approver_role_tier,
      status: row.status,
      provisioningAttempts: row.provisioning_attempts,
      lastProvisioningError: row.last_provisioning_error,
      setupEmailSent: Boolean(row.setup_email_sent_at),
      setupEmailSentAt: row.setup_email_sent_at,
      setupEmailAttempts: row.setup_email_attempts,
      setupEmailLastError: row.setup_email_last_error,
      approvedBy: row.approved_by,
      approvedAt: row.approved_at,
      rejectedBy: row.rejected_by,
      rejectedAt: row.rejected_at,
      rejectionReason: row.rejection_reason,
      resubmissionAllowed: row.resubmission_allowed,
      activatedAt: row.activated_at,
      createdAt: row.created_at,
      updatedAt: row.updated_at,
    };
  }

  private mapPgSchemaOrConflictError(err: unknown): never | void {
    const code = (err as { code?: string })?.code;
    if (code === '42P01' || code === '42703') {
      throw new ServiceUnavailableException({
        errorCode: 'ERR_APPROVAL_MIGRATION_REQUIRED',
        message: 'Approval-first account request schema migration 202612030028 is required before this operation.',
      });
    }
    if (code === '23505') {
      throw new ConflictException({
        errorCode: 'ERR_DUPLICATE_EMPLOYEE_ID',
        message: 'An employee account or open registration request already exists for this employee ID or email',
      });
    }
  }
}
