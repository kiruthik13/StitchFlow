import {
  ConflictException,
  ForbiddenException,
  Injectable,
  NotFoundException,
  ServiceUnavailableException,
} from '@nestjs/common';
import { DatabaseService } from '../../database/database.service';
import { RedisService } from '../redis/redis.service';
import { AuditService } from '../audit/audit.service';
import { AuthenticatedUser, RoleCode } from '../../common/types/auth-user.type';
import { buildEnrollmentInviteUrl, signEnrollmentInvite, verifyEnrollmentInvite } from '../auth/enrollment-invite';
import { ApproveEmployeeDto, ProvisionRosterDto, RevokeEnrollmentInviteDto, UpdateAccountStatusDto, UpdateRosterStatusDto, UpdateUserFactoriesDto } from './users.dto';

const MULTI_FACTORY_EMPLOYEE_ROLES = new Set<RoleCode>(['factory-manager']);

@Injectable()
export class UsersService {
  // Peer MDs are completely isolated; users/roster are strictly bounded to the actor's
  // active DB portfolio (both passed assignedFactoryIds and live public.user_assignments).
  private readonly managedProfileScope = `
    p.organization_id = $1
    AND p.role_code <> 'md'
    AND ($2::boolean OR p.role_code <> 'factory-manager')
    AND EXISTS (
      SELECT 1
      FROM public.user_assignments ua
      JOIN public.user_assignments actor_ua
        ON actor_ua.profile_id = $4
       AND actor_ua.factory_id = ua.factory_id
       AND actor_ua.is_active = TRUE
      JOIN public.profiles actor_p
        ON actor_p.id = actor_ua.profile_id
       AND actor_p.organization_id = $1
       AND actor_p.account_status = 'active'
      WHERE ua.profile_id = p.id
        AND ua.is_active = TRUE
        AND ua.factory_id = ANY($3::uuid[])
    )
    AND NOT EXISTS (
      SELECT 1 FROM public.user_assignments ua
      WHERE ua.profile_id = p.id AND ua.is_active AND ua.factory_id <> ALL($3::uuid[])
    )`;

  constructor(
    private readonly db: DatabaseService,
    private readonly redis: RedisService,
    private readonly audit: AuditService,
  ) {}

  async listRoster(actor: AuthenticatedUser, factoryId?: string) {
    if (factoryId && !actor.assignedFactoryIds.includes(factoryId)) {
      throw new ForbiddenException({
        errorCode: 'ERR_FORBIDDEN_CROSS_FACTORY',
        message: 'Access denied for requested factory scope',
      });
    }
    const res = await this.db.query<{
      employeeId: string;
      email: string;
      factoryId: string;
      factoryCode: string;
      factoryName: string;
      organizationCode: string;
      organizationName: string;
      isActive: boolean;
      profileId: string | null;
      registeredName: string | null;
      roleCode: string | null;
      accountStatus: string | null;
      registrationStatus: string;
    }>(
      `SELECT ee.employee_id AS "employeeId", ee.email, ee.factory_id AS "factoryId",
              f.code AS "factoryCode", f.name AS "factoryName",
              o.code AS "organizationCode", o.name AS "organizationName",
              ee.is_active AS "isActive",
              p.id AS "profileId", p.name AS "registeredName", p.role_code AS "roleCode",
              p.account_status AS "accountStatus",
              CASE
                WHEN p.id IS NULL THEN 'not_registered'
                ELSE p.account_status
              END AS "registrationStatus"
       FROM public.employee_enrollment ee
       JOIN public.factories f ON f.id = ee.factory_id AND f.organization_id = ee.organization_id
       JOIN public.organizations o ON o.id = ee.organization_id
       JOIN public.user_assignments actor_ua
         ON actor_ua.profile_id = $4
        AND actor_ua.factory_id = ee.factory_id
        AND actor_ua.is_active = TRUE
       LEFT JOIN public.profiles p
         ON p.organization_id = ee.organization_id
        AND UPPER(btrim(p.employee_id)) = UPPER(btrim(ee.employee_id))
       WHERE ee.organization_id = $1
         AND ee.factory_id = ANY($2::uuid[])
         AND ($3::uuid IS NULL OR ee.factory_id = $3)
       ORDER BY ee.employee_id ASC LIMIT 200`,
      [actor.organizationId, actor.assignedFactoryIds, factoryId ?? null, actor.id],
    );
    return res.rows.map((row) => {
      const inviteToken =
        row.isActive && !row.profileId && row.organizationCode && row.factoryCode
          ? signEnrollmentInvite({
              orgId: actor.organizationId,
              factoryId: row.factoryId,
              orgCode: row.organizationCode,
              factoryCode: row.factoryCode,
              factoryName: row.factoryName,
              employeeId: row.employeeId,
              email: row.email,
            })
          : null;
      return {
        ...row,
        inviteToken,
        inviteUrl: buildEnrollmentInviteUrl(inviteToken),
      };
    });
  }

  async provisionRoster(actor: AuthenticatedUser, dto: ProvisionRosterDto) {
    if (!actor.assignedFactoryIds.includes(dto.factoryId)) {
      throw new ForbiddenException({
        errorCode: 'ERR_FORBIDDEN_CROSS_FACTORY',
        message: 'Factory is outside your authorized scope',
      });
    }
    const employeeId = dto.employeeId.trim().toUpperCase();
    const email = dto.email.trim().toLowerCase();

    return this.db.withTransaction(async client => {
      const factory = await client.query<{
        organizationCode?: string;
        factoryCode?: string;
        factoryName?: string;
      }>(
        `SELECT o.code AS "organizationCode", f.code AS "factoryCode", f.name AS "factoryName"
         FROM public.factories f
         JOIN public.organizations o ON o.id = f.organization_id AND o.is_active
         JOIN public.user_assignments actor_ua
           ON actor_ua.profile_id = $4
          AND actor_ua.factory_id = f.id
          AND actor_ua.is_active = TRUE
         JOIN public.profiles actor_p
           ON actor_p.id = actor_ua.profile_id
          AND actor_p.organization_id = f.organization_id
          AND actor_p.account_status = 'active'
         WHERE f.id = $1 AND f.organization_id = $2 AND f.is_active
           AND f.id = ANY($3::uuid[])`,
        [dto.factoryId, actor.organizationId, actor.assignedFactoryIds, actor.id],
      );
      if (!factory.rowCount) {
        throw new ForbiddenException({
          errorCode: 'ERR_FORBIDDEN_CROSS_FACTORY',
          message: 'Factory is outside your authorized scope',
        });
      }
      const factoryMeta = factory.rows?.[0];

      const duplicate = await client.query(
        `SELECT 1 FROM public.employee_enrollment
         WHERE organization_id = $1
           AND (UPPER(btrim(employee_id)) = $2 OR LOWER(btrim(email)) = $3)`,
        [actor.organizationId, employeeId, email],
      );
      if (duplicate?.rows?.length) {
        throw new ConflictException('Employee ID or email is already enrolled in this organization');
      }

      try {
        const hasExtendedRosterFields = Boolean(
          dto.intendedRole ||
          dto.reportingSupervisorId ||
          dto.unitId ||
          dto.departmentId ||
          dto.lineId ||
          dto.workstationId,
        );
        const { rows: [row] } = hasExtendedRosterFields
          ? await client.query(
              `INSERT INTO public.employee_enrollment (
                 organization_id, employee_id, factory_id, email, is_active,
                 intended_role, reporting_supervisor_id, unit_id, department_id, line_id, workstation_id
               )
               VALUES ($1, $2, $3, $4, true, $5, $6, $7, $8, $9, $10)
               RETURNING employee_id AS "employeeId", email, factory_id AS "factoryId", is_active AS "isActive",
                         intended_role AS "intendedRole", reporting_supervisor_id AS "reportingSupervisorId"`,
              [
                actor.organizationId,
                employeeId,
                dto.factoryId,
                email,
                dto.intendedRole ?? null,
                dto.reportingSupervisorId ?? null,
                dto.unitId ?? null,
                dto.departmentId ?? null,
                dto.lineId ?? null,
                dto.workstationId ?? null,
              ],
            )
          : await client.query(
              `INSERT INTO public.employee_enrollment (organization_id, employee_id, factory_id, email, is_active)
               VALUES ($1, $2, $3, $4, true)
               RETURNING employee_id AS "employeeId", email, factory_id AS "factoryId", is_active AS "isActive"`,
              [actor.organizationId, employeeId, dto.factoryId, email],
            );
        await this.audit.record({
          organizationId: actor.organizationId,
          factoryId: dto.factoryId,
          actorId: actor.id,
          actorEmployeeId: actor.employeeId,
          actorName: actor.name,
          actorRole: actor.role,
          action: 'EMPLOYEE_ROSTER_PROVISIONED',
          entityType: 'employee_enrollment',
          entityId: employeeId,
          newValues: row,
          result: 'success',
        }, client);
        const inviteToken =
          factoryMeta?.organizationCode && factoryMeta?.factoryCode
            ? signEnrollmentInvite({
                orgId: actor.organizationId,
                factoryId: dto.factoryId,
                orgCode: factoryMeta.organizationCode,
                factoryCode: factoryMeta.factoryCode,
                factoryName: factoryMeta.factoryName,
                employeeId: row.employeeId,
                email: row.email,
              })
            : null;
        return {
          ...row,
          ...(factoryMeta?.organizationCode ? { organizationCode: factoryMeta.organizationCode } : {}),
          ...(factoryMeta?.factoryCode ? { factoryCode: factoryMeta.factoryCode } : {}),
          ...(factoryMeta?.factoryName ? { factoryName: factoryMeta.factoryName } : {}),
          inviteToken,
          inviteUrl: buildEnrollmentInviteUrl(inviteToken),
        };
      } catch (e: unknown) {
        const pgCode = (e as { code?: string }).code;
        if (pgCode === '42703' || pgCode === '42P01') {
          throw new ServiceUnavailableException({
            errorCode: 'ERR_APPROVAL_MIGRATION_REQUIRED',
            message: 'Extended roster attributes require database migration 202612030028.',
          });
        }
        if (pgCode === '23505') {
          throw new ConflictException('Employee ID or email is already enrolled in this organization');
        }
        throw e;
      }
    });
  }

  async updateRosterStatus(actor: AuthenticatedUser, employeeId: string, dto: UpdateRosterStatusDto) {
    const normalizedId = employeeId.trim().toUpperCase();
    return this.db.withTransaction(async client => {
      const existing = await client.query<{ employee_id: string; factory_id: string; is_active: boolean; email: string }>(
        `SELECT ee.employee_id, ee.factory_id, ee.is_active, ee.email
         FROM public.employee_enrollment ee
         JOIN public.user_assignments actor_ua
           ON actor_ua.profile_id = $4
          AND actor_ua.factory_id = ee.factory_id
          AND actor_ua.is_active = TRUE
         JOIN public.profiles actor_p
           ON actor_p.id = actor_ua.profile_id
          AND actor_p.organization_id = ee.organization_id
          AND actor_p.account_status = 'active'
         WHERE ee.organization_id = $1 AND UPPER(btrim(ee.employee_id)) = $2
           AND ee.factory_id = ANY($3::uuid[])
         FOR UPDATE OF ee`,
        [actor.organizationId, normalizedId, actor.assignedFactoryIds, actor.id],
      );
      const prev = existing.rows[0];
      if (!prev) throw new NotFoundException('Roster entry not found');
      const { rows: [row] } = await client.query(
        `UPDATE public.employee_enrollment
         SET is_active = $1
         WHERE organization_id = $2 AND employee_id = $3
         RETURNING employee_id AS "employeeId", email, factory_id AS "factoryId", is_active AS "isActive"`,
        [dto.isActive, actor.organizationId, prev.employee_id],
      );
      await this.audit.record({
        organizationId: actor.organizationId,
        factoryId: prev.factory_id,
        actorId: actor.id,
        actorEmployeeId: actor.employeeId,
        actorName: actor.name,
        actorRole: actor.role,
        action: 'EMPLOYEE_ROSTER_STATUS_UPDATED',
        entityType: 'employee_enrollment',
        entityId: prev.employee_id,
        previousValues: { isActive: prev.is_active },
        newValues: { isActive: dto.isActive },
        result: 'success',
      }, client);
      return row;
    });
  }

  async listUsers(actor: AuthenticatedUser) {
    const res = await this.db.query<{
      id: string;
      employee_id: string;
      name: string;
      email: string;
      phone: string | null;
      designation: string | null;
      role_code: string;
      account_status: string;
      created_at: string;
      updated_at: string;
      approved_at: string | null;
      factory_id: string | null;
      factory_name: string | null;
      line_name: string | null;
      requested_role: string | null;
    }>(
      `SELECT p.id, p.employee_id, p.name, p.email, p.phone, p.designation, p.role_code, p.account_status,
              p.created_at, p.updated_at, p.approved_at,
              ua.factory_id, f.name AS factory_name, pl.name AS line_name,
              COALESCE((
                SELECT array_agg(DISTINCT uaa.factory_id ORDER BY uaa.factory_id)
                FROM public.user_assignments uaa
                WHERE uaa.profile_id = p.id AND uaa.is_active = TRUE
              ), ARRAY[]::uuid[]) AS factory_ids,
              COALESCE((
                SELECT array_agg(DISTINCT fa.name ORDER BY fa.name)
                FROM public.user_assignments uaa
                JOIN public.factories fa ON fa.id = uaa.factory_id
                WHERE uaa.profile_id = p.id AND uaa.is_active = TRUE
              ), ARRAY[]::text[]) AS factory_names,
              reg.new_values->>'requestedRole' AS requested_role
       FROM public.profiles p
       LEFT JOIN public.user_assignments ua ON ua.profile_id = p.id AND ua.is_primary = TRUE AND ua.is_active = TRUE
       LEFT JOIN public.factories f ON f.id = ua.factory_id
       LEFT JOIN public.production_lines pl ON pl.id = ua.line_id
       LEFT JOIN LATERAL (
         SELECT a.new_values FROM public.audit_logs a
         WHERE a.action = 'AUTH_REGISTER_PENDING' AND a.entity_id = p.id::text
         ORDER BY a.created_at DESC LIMIT 1
       ) reg ON TRUE
       WHERE ${this.managedProfileScope}
       ORDER BY
         CASE WHEN p.account_status = 'pending' THEN 0 WHEN p.account_status = 'active' THEN 1 ELSE 2 END,
         p.created_at DESC`,
      this.scopeParams(actor),
    );

    const rows = res.rows;
    const pendingRows = rows.filter((r) => r.account_status === 'pending');
    if (pendingRows.length === 0) {
      return rows;
    }

    const emailConfirmedById = new Map<string, boolean>();
    try {
      const admin = this.db.getSupabaseAdmin();
      await Promise.all(
        pendingRows.map(async (row) => {
          try {
            const { data, error } = await admin.auth.admin.getUserById(row.id);
            if (!error && data?.user) {
              emailConfirmedById.set(row.id, Boolean(data.user.email_confirmed_at));
            }
          } catch {
            // Non-fatal: omit verification flag if Supabase Auth admin lookup fails
          }
        }),
      );
    } catch {
      // Non-fatal: Supabase admin client may be unconfigured in unit tests
    }

    return rows.map((row) => ({
      ...row,
      ...(emailConfirmedById.has(row.id) ? { email_confirmed: emailConfirmedById.get(row.id) } : {}),
    }));
  }

  async approveEmployee(actor: AuthenticatedUser, targetId: string, dto: ApproveEmployeeDto) {
    this.rejectSelfManagement(actor, targetId);
    // Ordinary MD and FM accounts may never promote users into peer MD accounts.
    if (dto.role === 'md') {
      throw new ForbiddenException({
        errorCode: 'ERR_PRIVILEGE_ESCALATION_DENIED',
        message: 'Peer Managing Director accounts must be provisioned via platform governance',
      });
    }
    if (dto.role === 'factory-manager' && actor.role !== 'md') {
      throw new ForbiddenException({
        errorCode: 'ERR_PRIVILEGE_ESCALATION_DENIED',
        message: 'Only Managing Director can assign Factory Manager roles',
      });
    }

    const requestedFactoryIds = Array.from(
      new Set([
        ...(dto.factoryIds ?? []),
        ...(dto.factoryId ? [dto.factoryId] : []),
      ]),
    ).sort();
    if (dto.lineId && requestedFactoryIds.length === 0) {
      throw new ForbiddenException('A factory is required when assigning a line');
    }
    if (requestedFactoryIds.some((fid) => !actor.assignedFactoryIds.includes(fid))) {
      throw new ForbiddenException({
        errorCode: 'ERR_FORBIDDEN_CROSS_FACTORY',
        message: 'Cannot assign factories outside your authorized scope',
      });
    }

    const nextRole = await this.db.withTransaction(async client => {
      // Deterministic lock order: lock ALL affected existing + requested factories BEFORE locking profile
      await this.lockTargetScopeFactories(client, actor.organizationId, requestedFactoryIds, targetId);

      const existing = await client.query<{ role_code: RoleCode; account_status: string; email: string }>(
        `SELECT p.role_code, p.account_status, p.email FROM public.profiles p
         WHERE ${this.managedProfileScope} AND p.id = $5 FOR UPDATE OF p`,
        [...this.scopeParams(actor), targetId],
      );
      const previous = existing.rows[0];
      if (!previous) throw new NotFoundException('Employee not found');
      if (previous.role_code === 'md') {
        throw new ForbiddenException({
          errorCode: 'ERR_PRIVILEGE_ESCALATION_DENIED',
          message: 'Peer Managing Director accounts cannot be modified here',
        });
      }
      if (previous.account_status !== 'pending') throw new ConflictException('Employee is no longer pending');
      if (dto.decision === 'active') await this.requireVerifiedEmail(targetId, previous.email);
      const role = (dto.role ?? previous.role_code) as RoleCode;

      if (requestedFactoryIds.length > 1 && !MULTI_FACTORY_EMPLOYEE_ROLES.has(role)) {
        throw new ForbiddenException({
          errorCode: 'ERR_ROLE_MULTI_FACTORY_DENIED',
          message: `Role ${role} permits assignment to a single factory only`,
        });
      }

      const primaryFactoryId = dto.factoryId ?? requestedFactoryIds[0];
      if (requestedFactoryIds.length > 0 && primaryFactoryId) {
        const factory = await client.query<{ id: string }>(
          `SELECT f.id FROM public.factories f
           JOIN public.user_assignments actor_ua
             ON actor_ua.profile_id = $6
            AND actor_ua.factory_id = f.id
            AND actor_ua.is_active = TRUE
           JOIN public.profiles actor_p
             ON actor_p.id = actor_ua.profile_id
            AND actor_p.organization_id = f.organization_id
            AND actor_p.account_status = 'active'
           WHERE f.id = ANY($1::uuid[]) AND f.organization_id = $2 AND f.is_active
             AND f.id = ANY($3::uuid[])
             AND ($4::uuid IS NULL OR f.id <> $5::uuid OR EXISTS (
               SELECT 1 FROM public.production_lines pl
               JOIN public.departments d ON d.id = pl.department_id AND d.is_active
               JOIN public.units u ON u.id = d.unit_id AND u.factory_id = f.id AND u.is_active
               WHERE pl.id = $4 AND pl.factory_id = f.id AND pl.is_active
             ))`,
          [requestedFactoryIds, actor.organizationId, actor.assignedFactoryIds, dto.lineId ?? null, primaryFactoryId, actor.id],
        );
        if (factory.rowCount !== requestedFactoryIds.length) {
          throw new ForbiddenException('Invalid factory or line assignment');
        }
      }
      await client.query(
        `UPDATE public.profiles
         SET account_status = $1, role_code = $2, approved_by = $3, approved_at = NOW(),
             updated_by = $3, updated_at = NOW()
         WHERE id = $4`,
        [dto.decision, role, actor.id, targetId],
      );

      if (requestedFactoryIds.length > 0 && primaryFactoryId) {
        await client.query(
          `UPDATE public.user_assignments
           SET is_active = FALSE, is_primary = FALSE, updated_at = NOW()
           WHERE profile_id = $1 AND is_active = TRUE AND factory_id <> ALL($2::uuid[])`,
          [targetId, requestedFactoryIds],
        );
        await client.query(
          `UPDATE public.user_assignments
           SET is_primary = FALSE, line_id = NULL, unit_id = NULL, department_id = NULL, workstation_id = NULL, updated_at = NOW()
           WHERE profile_id = $1 AND is_active = TRUE AND factory_id <> $2`,
          [targetId, primaryFactoryId],
        );
        await client.query(
          `UPDATE public.user_assignments
           SET factory_id = $1,
               line_id = COALESCE($2::uuid, CASE WHEN factory_id = $1 THEN line_id ELSE NULL END),
               updated_at = NOW(),
               unit_id = CASE
                 WHEN $2::uuid IS NOT NULL THEN (SELECT d.unit_id FROM public.production_lines pl JOIN public.departments d ON d.id = pl.department_id WHERE pl.id = $2)
                 WHEN factory_id = $1 THEN unit_id
                 ELSE NULL
               END,
               department_id = CASE
                 WHEN $2::uuid IS NOT NULL THEN (SELECT pl.department_id FROM public.production_lines pl WHERE pl.id = $2)
                 WHEN factory_id = $1 THEN department_id
                 ELSE NULL
               END,
               workstation_id = CASE
                 WHEN $2::uuid IS NOT NULL OR factory_id <> $1 THEN NULL
                 ELSE workstation_id
               END
           WHERE profile_id = $3 AND is_primary = TRUE AND is_active`,
          [primaryFactoryId, dto.lineId ?? null, targetId],
        );
        await client.query(
          `INSERT INTO public.user_assignments (profile_id, factory_id, is_primary, is_active)
           SELECT $1, fid, (fid = $2::uuid), TRUE
           FROM unnest($3::uuid[]) AS fid
           WHERE NOT EXISTS (
             SELECT 1 FROM public.user_assignments cur
             WHERE cur.profile_id = $1 AND cur.factory_id = fid AND cur.is_active = TRUE
           )`,
          [targetId, primaryFactoryId, requestedFactoryIds],
        );
      }
      await this.audit.record({
        organizationId: actor.organizationId,
        factoryId: primaryFactoryId ?? actor.primaryFactoryId,
        actorId: actor.id,
        actorEmployeeId: actor.employeeId,
        actorName: actor.name,
        actorRole: actor.role,
        action: 'USER_APPROVAL_DECISION',
        entityType: 'profile',
        entityId: targetId,
        previousValues: { accountStatus: previous.account_status, role: previous.role_code },
        newValues: { accountStatus: dto.decision, role, ...(requestedFactoryIds.length > 0 ? { factoryIds: requestedFactoryIds } : {}) },
        reason: dto.reason ?? null,
        result: 'success',
      }, client);
      return role;
    });

    await this.redis.invalidateUserAuthCache(targetId);
    return { id: targetId, accountStatus: dto.decision, role: nextRole };
  }

  async updateStatus(actor: AuthenticatedUser, targetId: string, dto: UpdateAccountStatusDto) {
    this.rejectSelfManagement(actor, targetId);
    await this.db.withTransaction(async client => {
      const existing = await client.query<{ account_status: string }>(
        `SELECT p.account_status FROM public.profiles p
         WHERE ${this.managedProfileScope} AND p.id = $5 FOR UPDATE OF p`,
        [...this.scopeParams(actor), targetId],
      );
      const previousStatus = existing.rows[0]?.account_status;
      if (!previousStatus) throw new NotFoundException('Employee not found');
      if (previousStatus !== 'active' && previousStatus !== 'suspended') {
        throw new ConflictException('Pending and rejected accounts require the approval workflow');
      }
      if (dto.status === previousStatus) return;
      if (dto.status === 'active') await this.requireVerifiedEmail(targetId);

      await client.query(
        `UPDATE public.profiles SET account_status = $1, updated_by = $2, updated_at = NOW() WHERE id = $3`,
        [dto.status, actor.id, targetId],
      );
      await this.audit.record({
        organizationId: actor.organizationId,
        factoryId: actor.primaryFactoryId,
        actorId: actor.id,
        actorEmployeeId: actor.employeeId,
        actorName: actor.name,
        actorRole: actor.role,
        action: 'USER_STATUS_CHANGE',
        entityType: 'profile',
        entityId: targetId,
        previousValues: { accountStatus: previousStatus },
        newValues: { accountStatus: dto.status },
        reason: dto.reason ?? null,
        result: 'success',
      }, client);
    });

    await this.redis.invalidateUserAuthCache(targetId);
    return { id: targetId, accountStatus: dto.status };
  }

  async updateUserFactories(actor: AuthenticatedUser, targetId: string, dto: UpdateUserFactoriesDto) {
    if (actor.role !== 'md') {
      throw new ForbiddenException({
        errorCode: 'ERR_PRIVILEGE_ESCALATION_DENIED',
        message: 'Only Managing Director can manage multi-factory assignments',
      });
    }
    this.rejectSelfManagement(actor, targetId);

    const uniqueFactoryIds = Array.from(new Set(dto.factoryIds)).sort();
    if (uniqueFactoryIds.some((fid) => !actor.assignedFactoryIds.includes(fid))) {
      throw new ForbiddenException({
        errorCode: 'ERR_FORBIDDEN_CROSS_FACTORY',
        message: 'Cannot assign factories outside your authorized scope',
      });
    }
    const primaryFactoryId = dto.primaryFactoryId && uniqueFactoryIds.includes(dto.primaryFactoryId)
      ? dto.primaryFactoryId
      : uniqueFactoryIds[0];

    await this.db.withTransaction(async (client) => {
      // Deterministic lock order: lock ALL affected existing + requested factories BEFORE locking profile
      await this.lockTargetScopeFactories(client, actor.organizationId, uniqueFactoryIds, targetId);

      const targetRes = await client.query<{ role_code: RoleCode; account_status: string }>(
        `SELECT p.role_code, p.account_status
         FROM public.profiles p
         WHERE ${this.managedProfileScope} AND p.id = $5
         FOR UPDATE OF p`,
        [...this.scopeParams(actor), targetId],
      );
      const target = targetRes.rows[0];
      if (!target) {
        throw new NotFoundException('Employee not found');
      }
      if (target.role_code === 'md') {
        throw new ForbiddenException({
          errorCode: 'ERR_PRIVILEGE_ESCALATION_DENIED',
          message: 'Peer Managing Director factory ownership cannot be altered here',
        });
      }
      if (uniqueFactoryIds.length > 1 && !MULTI_FACTORY_EMPLOYEE_ROLES.has(target.role_code)) {
        throw new ForbiddenException({
          errorCode: 'ERR_ROLE_MULTI_FACTORY_DENIED',
          message: `Role ${target.role_code} permits assignment to a single factory only`,
        });
      }

      const validFacs = await client.query<{ id: string }>(
        `SELECT f.id FROM public.factories f
         JOIN public.user_assignments actor_ua
           ON actor_ua.profile_id = $3
          AND actor_ua.factory_id = f.id
          AND actor_ua.is_active = TRUE
         JOIN public.profiles actor_p
           ON actor_p.id = actor_ua.profile_id
          AND actor_p.organization_id = f.organization_id
          AND actor_p.account_status = 'active'
         WHERE f.id = ANY($1::uuid[]) AND f.organization_id = $2 AND f.is_active = TRUE`,
        [uniqueFactoryIds, actor.organizationId, actor.id],
      );
      if (validFacs.rowCount !== uniqueFactoryIds.length) {
        throw new ForbiddenException('Invalid factory assignment');
      }

      await client.query(
        `UPDATE public.user_assignments
         SET is_active = FALSE, is_primary = FALSE, line_id = NULL, unit_id = NULL, department_id = NULL, workstation_id = NULL, updated_at = NOW()
         WHERE profile_id = $1 AND is_active = TRUE AND factory_id <> ALL($2::uuid[])`,
        [targetId, uniqueFactoryIds],
      );
      await client.query(
        `UPDATE public.user_assignments
         SET is_primary = (factory_id = $2::uuid), updated_at = NOW()
         WHERE profile_id = $1 AND is_active = TRUE`,
        [targetId, primaryFactoryId],
      );
      await client.query(
        `INSERT INTO public.user_assignments (profile_id, factory_id, is_primary, is_active)
         SELECT $1, fid, (fid = $2::uuid), TRUE
         FROM unnest($3::uuid[]) AS fid
         WHERE NOT EXISTS (
           SELECT 1 FROM public.user_assignments cur
           WHERE cur.profile_id = $1 AND cur.factory_id = fid AND cur.is_active = TRUE
         )`,
        [targetId, primaryFactoryId, uniqueFactoryIds],
      );

      await this.audit.record(
        {
          organizationId: actor.organizationId,
          factoryId: primaryFactoryId,
          actorId: actor.id,
          actorEmployeeId: actor.employeeId,
          actorName: actor.name,
          actorRole: actor.role,
          action: 'USER_FACTORIES_UPDATED',
          entityType: 'profile',
          entityId: targetId,
          newValues: { factoryIds: uniqueFactoryIds, primaryFactoryId },
          result: 'success',
        },
        client,
      );
    });

    await this.redis.invalidateUserAuthCache(targetId);
    return { id: targetId, factoryIds: uniqueFactoryIds, primaryFactoryId };
  }

  private async lockTargetScopeFactories(
    client: { query: DatabaseService['query'] },
    organizationId: string,
    requestedFactoryIds: string[],
    targetProfileId: string,
  ) {
    await client.query(
      `SELECT f.id
       FROM public.factories f
       WHERE f.organization_id = $1
         AND (
           f.id = ANY($2::uuid[])
           OR f.id IN (
             SELECT ua.factory_id FROM public.user_assignments ua
             WHERE ua.profile_id = $3 AND ua.is_active = TRUE
           )
         )
       ORDER BY f.id
       FOR UPDATE OF f`,
      [organizationId, requestedFactoryIds, targetProfileId],
    );
  }

  private async requireVerifiedEmail(id: string, expectedEmail?: string) {
    const { data, error } = await this.db.getSupabaseAdmin().auth.admin.getUserById(id);
    if (error || !data.user?.email_confirmed_at || (expectedEmail && data.user.email?.toLowerCase() !== expectedEmail.toLowerCase())) {
      throw new ForbiddenException({ errorCode: 'ERR_EMAIL_UNVERIFIED', message: 'Employee email must be verified before activation' });
    }
  }

  private scopeParams(actor: AuthenticatedUser): [string, boolean, string[], string] {
    return [actor.organizationId, actor.role === 'md', actor.assignedFactoryIds, actor.id];
  }

  private rejectSelfManagement(actor: AuthenticatedUser, targetId: string) {
    if (actor.id === targetId) {
      throw new ForbiddenException('Employees cannot change their own account status or role');
    }
  }

  async revokeEnrollmentInvite(actor: AuthenticatedUser, dto: RevokeEnrollmentInviteDto) {
    const raw = dto.inviteToken.includes('invite=')
      ? decodeURIComponent((dto.inviteToken.match(/[?&]invite=([^&\s]+)/)?.[1] ?? '').trim())
      : dto.inviteToken.trim();
    const payload = verifyEnrollmentInvite(raw);
    if (!payload) {
      throw new NotFoundException('Invitation token is invalid or already expired');
    }
    if (payload.orgId !== actor.organizationId || !actor.assignedFactoryIds.includes(payload.factoryId)) {
      throw new ForbiddenException({
        errorCode: 'ERR_FORBIDDEN_CROSS_FACTORY',
        message: 'Factory is outside your authorized scope',
      });
    }
    if (payload.jti && typeof this.redis.setJson === 'function') {
      const ttl = Math.max(60, payload.exp - Math.floor(Date.now() / 1000) + 86400);
      await this.redis.setJson(`sf:invite:revoked:${payload.jti}`, { revokedAt: new Date().toISOString(), actorId: actor.id }, ttl);
    }
    await this.audit.record({
      organizationId: actor.organizationId,
      factoryId: payload.factoryId,
      actorId: actor.id,
      actorEmployeeId: actor.employeeId,
      actorName: actor.name,
      actorRole: actor.role,
      action: 'ENROLLMENT_INVITE_REVOKED',
      entityType: 'employee_enrollment',
      entityId: payload.employeeId,
      newValues: { employeeId: payload.employeeId, jti: payload.jti ?? null },
      result: 'success',
    });
    return { revoked: true, employeeId: payload.employeeId, jti: payload.jti ?? null };
  }
}
