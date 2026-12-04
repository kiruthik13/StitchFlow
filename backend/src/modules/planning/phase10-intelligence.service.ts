import {
  BadRequestException,
  Body,
  ConflictException,
  Controller,
  ForbiddenException,
  Get,
  Inject,
  Injectable,
  NotFoundException,
  Optional,
  Param,
  ParseUUIDPipe,
  Patch,
  Post,
  Query,
  UseGuards,
} from '@nestjs/common';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import { IsDateString, IsIn, IsNumber, IsOptional, IsString, IsUUID, Matches, Max, MaxLength, Min } from 'class-validator';
import { CurrentUser, RequirePermissions } from '../../common/decorators/auth.decorators';
import { FactoryScopeGuard } from '../../common/guards/factory-scope.guard';
import { AuthenticatedUser } from '../../common/types/auth-user.type';
import { roundDecimal, sumCurrencyAmounts } from '../../common/utilities/production-math';
import { DatabaseService } from '../../database/database.service';
import { AuditService } from '../audit/audit.service';
import { factoryScope, jobReadScope, jobScopeParams } from '../jobs/jobs.service';

export interface LineCapacityInput {
  lineId: string;
  lineName: string;
  presentOperators: number;
  shiftMinutes: number;
  efficiencyPercent: number;
  samPerGarment: number;
  pendingPieces: number;
  reworkPieces: number;
  stoppedMachines: number;
}

export function computeLineBalance(input: LineCapacityInput) {
  const effectiveOperators = Math.max(0, input.presentOperators - input.stoppedMachines);
  const productiveMinutes = effectiveOperators * Math.max(0, input.shiftMinutes);
  const sam = input.samPerGarment > 0 ? input.samPerGarment : null;
  const effFactor = Math.min(Math.max(input.efficiencyPercent, 1), 150) / 100;

  const theoreticalCapacity = sam ? productiveMinutes / sam : 0;
  const effectiveCapacity = theoreticalCapacity * effFactor;
  const requiredStdMinutes = sam ? (Math.max(0, input.pendingPieces) + Math.max(0, input.reworkPieces)) * sam : 0;
  const availableEffectiveMinutes = productiveMinutes * effFactor;
  const loadPercent =
    availableEffectiveMinutes > 0
      ? Number(((requiredStdMinutes / availableEffectiveMinutes) * 100).toFixed(1))
      : requiredStdMinutes > 0
        ? 999
        : 0;

  return {
    lineId: input.lineId,
    lineName: input.lineName,
    effectiveOperators,
    stoppedMachines: input.stoppedMachines,
    productiveMinutes,
    theoreticalCapacity: Math.floor(theoreticalCapacity),
    effectiveCapacity: Math.floor(effectiveCapacity),
    requiredStdMinutes: Number(requiredStdMinutes.toFixed(1)),
    loadPercent,
    status: loadPercent > 100 ? ('overloaded' as const) : loadPercent < 70 ? ('spare_capacity' as const) : ('balanced' as const),
  };
}

export interface ReworkCostInput {
  reworkPieces: number;
  reworkMinutesPerPiece: number | null;
  hourlyLabourRate: number | null;
  materialCost?: number | null;
  machineCost?: number | null;
  inspectionCost?: number | null;
  overheadCost?: number | null;
}

export function calculateReworkCost(input: ReworkCostInput) {
  if (!Number.isFinite(input.reworkPieces) || input.reworkPieces < 0) {
    throw new BadRequestException('Rework pieces must be a non-negative finite number');
  }
  if (input.reworkPieces === 0) {
    return {
      reworkPieces: 0,
      labourHours: 0,
      labourCost: 0,
      totalCost: 0,
      dataQuality: 'actual' as const,
      labourOnly: false,
    };
  }
  if (
    input.reworkMinutesPerPiece === null ||
    !Number.isFinite(input.reworkMinutesPerPiece) ||
    input.reworkMinutesPerPiece <= 0 ||
    input.hourlyLabourRate === null ||
    !Number.isFinite(input.hourlyLabourRate) ||
    input.hourlyLabourRate <= 0
  ) {
    return {
      reworkPieces: input.reworkPieces,
      labourHours: null,
      labourCost: null,
      totalCost: null,
      dataQuality: 'unavailable' as const,
      labourOnly: false,
    };
  }
  const labourHours = roundDecimal((input.reworkPieces * input.reworkMinutesPerPiece) / 60, 2);
  const labourCost = roundDecimal((input.reworkPieces * input.reworkMinutesPerPiece * input.hourlyLabourRate) / 60, 2);
  const extras = [input.materialCost, input.machineCost, input.inspectionCost, input.overheadCost];
  const validExtras: number[] = [];
  for (const v of extras) {
    if (v !== undefined && v !== null) {
      if (!Number.isFinite(v) || v < 0) {
        throw new BadRequestException('Extra rework cost components must be non-negative finite numbers');
      }
      if (v > 0) validExtras.push(v);
    }
  }
  const hasAnyExtra = validExtras.length > 0;
  const totalCost = sumCurrencyAmounts([labourCost, ...validExtras], 2);
  return {
    reworkPieces: input.reworkPieces,
    labourHours,
    labourCost,
    totalCost,
    dataQuality: hasAnyExtra ? ('standard' as const) : ('incomplete' as const),
    labourOnly: !hasAnyExtra,
  };
}

export interface DefectMetricInput {
  inspectedUnits: number;
  firstPassAcceptedUnits: number;
  uniqueDefectivePieces: number;
  defectOccurrences: number;
}

export function computeDefectRates(input: DefectMetricInput) {
  const inspected = Math.max(0, input.inspectedUnits);
  if (inspected === 0) {
    return {
      inspectedUnits: 0,
      firstPassYieldPercent: null,
      dhu: null,
      defectivePiecePercent: null,
    };
  }
  return {
    inspectedUnits: inspected,
    firstPassYieldPercent: Number(((Math.max(0, input.firstPassAcceptedUnits) / inspected) * 100).toFixed(2)),
    dhu: Number(((Math.max(0, input.defectOccurrences) / inspected) * 100).toFixed(2)),
    defectivePiecePercent: Number(((Math.max(0, input.uniqueDefectivePieces) / inspected) * 100).toFixed(2)),
  };
}

export class LineBalanceSimInput {
  @IsUUID() factoryId!: string;
  @IsOptional() @Type(() => Number) @IsNumber() @Min(1) @Max(150) efficiencyOverride?: number;
  @IsOptional() @Type(() => Number) @IsNumber() @Min(0.1) @Max(500) samOverride?: number;
}

export class SkillQualificationInput {
  @IsUUID() factoryId!: string;
  @IsUUID() profileId!: string;
  @IsString() @Matches(/\S/) @MaxLength(80) operationCode!: string;
  @IsIn(['trainee', 'assisted', 'qualified', 'senior', 'master']) skillLevel!: string;
  @IsOptional() @IsDateString() effectiveFrom?: string;
  @IsOptional() @IsDateString() reviewAt?: string;
  @IsOptional() @IsUUID() rankId?: string;
  @IsOptional() @IsString() @MaxLength(300) notes?: string;
}

export class SkillQualificationUpdateInput {
  @IsOptional() @IsIn(['trainee', 'assisted', 'qualified', 'senior', 'master']) skillLevel?: string;
  @IsOptional() @IsIn(['active', 'expired', 'revoked', 'pending_review']) qualificationStatus?: string;
  @IsOptional() @IsDateString() reviewAt?: string;
  @IsOptional() @IsString() @MaxLength(300) reason?: string;
}

export class CostRateInput {
  @IsUUID() factoryId!: string;
  @Type(() => Number) @IsNumber({ maxDecimalPlaces: 4 }) @Min(0.01) hourlyLabourRate!: number;
  @IsString() @Matches(/^[A-Z]{3}$/) currency!: string;
  @Type(() => Number) @IsNumber({ maxDecimalPlaces: 2 }) @Min(0.1) @Max(1440) reworkMinutesDefault!: number;
  @IsDateString() effectiveFrom!: string;
  @IsOptional() @IsDateString() effectiveTo?: string;
}

@Injectable()
export class Phase10IntelligenceService {
  constructor(
    private readonly db: DatabaseService,
    @Optional() @Inject(AuditService) private readonly audit?: AuditService,
  ) { }

  async upsertSkillQualification(user: AuthenticatedUser, input: SkillQualificationInput) {
    if (!['md', 'factory-manager', 'supervisor'].includes(user.role)) {
      throw new ForbiddenException('Only MD, Factory Manager, or Supervisor can manage skill qualifications');
    }
    if (input.profileId === user.id) {
      throw new BadRequestException('Employees cannot verify their own skill qualification');
    }
    return this.db.withTransaction(async (client) => {
      const { rows: [scope] } = await client.query<{ id: string; org_id: string }>(
        `SELECT f.id, f.organization_id AS org_id FROM public.factories f WHERE ${factoryScope} AND f.id = $4`,
        [...jobScopeParams(user), input.factoryId],
      );
      if (!scope) throw new ForbiddenException('Factory is outside your authorized scope');

      const { rows: [member] } = await client.query<{ id: string }>(
        `SELECT p.id
         FROM public.profiles p
         JOIN public.user_assignments ua
           ON ua.profile_id = p.id
          AND ua.factory_id = $3
          AND ua.is_active = TRUE
         WHERE p.id = $1
           AND p.organization_id = $2
           AND p.account_status = 'active'
           AND p.role_code <> 'md'`,
        [input.profileId, user.organizationId, input.factoryId],
      );
      if (!member) throw new NotFoundException('Active employee assignment not found for target factory');

      const effectiveFrom = input.effectiveFrom ?? new Date().toISOString().slice(0, 10);
      const { rows: [existing] } = await client.query<{ id: string; skill_level: string; qualification_status: string }>(
        `SELECT id, skill_level, qualification_status
         FROM public.employee_skill_qualifications
         WHERE factory_id = $1 AND profile_id = $2 AND operation_code = $3 AND qualification_status = 'active'`,
        [input.factoryId, input.profileId, input.operationCode.trim()],
      );

      if (existing) {
        await client.query(
          `UPDATE public.employee_skill_qualifications
           SET qualification_status = 'expired', updated_at = NOW()
           WHERE id = $1`,
          [existing.id],
        );
      }

      const { rows: [created] } = await client.query(
        `INSERT INTO public.employee_skill_qualifications (
           organization_id, factory_id, profile_id, operation_code, skill_level,
           qualification_status, rank_id, verified_by, effective_from, review_at, notes
         ) VALUES ($1, $2, $3, $4, $5, 'active', $6, $7, $8::date, $9::date, $10)
         RETURNING id, factory_id AS "factoryId", profile_id AS "profileId", operation_code AS "operationCode",
                   skill_level AS "skillLevel", qualification_status AS "qualificationStatus",
                   effective_from::text AS "effectiveFrom", review_at::text AS "reviewAt", verified_by AS "verifiedBy"`,
        [
          scope.org_id,
          input.factoryId,
          input.profileId,
          input.operationCode.trim(),
          input.skillLevel,
          input.rankId ?? null,
          user.id,
          effectiveFrom,
          input.reviewAt ?? null,
          input.notes?.trim() ?? null,
        ],
      );

      await client.query(
        `INSERT INTO public.employee_skill_qualification_history (
           qualification_id, factory_id, previous_skill_level, new_skill_level, previous_status, new_status, changed_by, reason
         ) VALUES ($1, $2, $3, $4, $5, 'active', $6, $7)`,
        [
          created.id,
          input.factoryId,
          existing?.skill_level ?? null,
          input.skillLevel,
          existing?.qualification_status ?? null,
          user.id,
          input.notes?.trim() ?? 'Verified skill qualification',
        ],
      );

      if (this.audit) {
        await this.audit.record(
          {
            organizationId: user.organizationId,
            factoryId: input.factoryId,
            actorId: user.id,
            actorEmployeeId: user.employeeId,
            actorName: user.name,
            actorRole: user.role,
            action: 'SKILL_QUALIFICATION_VERIFIED',
            entityType: 'employee_skill_qualification',
            entityId: created.id,
            newValues: created,
          },
          client,
        );
      }
      return created;
    });
  }

  async updateSkillQualification(user: AuthenticatedUser, id: string, input: SkillQualificationUpdateInput) {
    if (!['md', 'factory-manager', 'supervisor'].includes(user.role)) {
      throw new ForbiddenException('Only MD, Factory Manager, or Supervisor can update skill qualifications');
    }
    return this.db.withTransaction(async (client) => {
      const { rows: [existing] } = await client.query<{
        id: string;
        factory_id: string;
        profile_id: string;
        skill_level: string;
        qualification_status: string;
      }>(
        `SELECT q.id, q.factory_id, q.profile_id, q.skill_level, q.qualification_status
         FROM public.employee_skill_qualifications q
         JOIN public.factories f ON f.id = q.factory_id
         WHERE ${factoryScope} AND q.id = $4 FOR UPDATE OF q`,
        [...jobScopeParams(user), id],
      );
      if (!existing) throw new NotFoundException('Skill qualification not found');
      if (existing.profile_id === user.id) {
        throw new BadRequestException('Employees cannot update their own skill verification');
      }

      const nextLevel = input.skillLevel ?? existing.skill_level;
      const nextStatus = input.qualificationStatus ?? existing.qualification_status;
      const { rows: [updated] } = await client.query(
        `UPDATE public.employee_skill_qualifications
         SET skill_level = $2,
             qualification_status = $3,
             review_at = COALESCE($4::date, review_at),
             updated_at = NOW()
         WHERE id = $1
         RETURNING id, factory_id AS "factoryId", profile_id AS "profileId", operation_code AS "operationCode",
                   skill_level AS "skillLevel", qualification_status AS "qualificationStatus",
                   effective_from::text AS "effectiveFrom", review_at::text AS "reviewAt"`,
        [id, nextLevel, nextStatus, input.reviewAt ?? null],
      );

      await client.query(
        `INSERT INTO public.employee_skill_qualification_history (
           qualification_id, factory_id, previous_skill_level, new_skill_level, previous_status, new_status, changed_by, reason
         ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8)`,
        [
          id,
          existing.factory_id,
          existing.skill_level,
          nextLevel,
          existing.qualification_status,
          nextStatus,
          user.id,
          input.reason?.trim() ?? null,
        ],
      );

      return updated;
    });
  }

  async getSkillHistory(user: AuthenticatedUser, qualificationId: string) {
    const { rows } = await this.db.query(
      `SELECT h.id, h.qualification_id AS "qualificationId",
              h.previous_skill_level AS "previousSkillLevel", h.new_skill_level AS "newSkillLevel",
              h.previous_status AS "previousStatus", h.new_status AS "newStatus",
              p.name AS "changedByName", h.reason, h.changed_at::text AS "changedAt"
       FROM public.employee_skill_qualification_history h
       JOIN public.factories f ON f.id = h.factory_id
       LEFT JOIN public.profiles p ON p.id = h.changed_by
       WHERE ${factoryScope} AND h.qualification_id = $4
       ORDER BY h.changed_at DESC`,
      [...jobScopeParams(user), qualificationId],
    );
    return rows;
  }

  async listCostRates(user: AuthenticatedUser, factoryId: string) {
    if (!['md', 'factory-manager', 'supervisor'].includes(user.role)) {
      throw new ForbiddenException('Cost rates are restricted to management and supervisors');
    }
    const { rows } = await this.db.query(
      `SELECT r.id, r.factory_id AS "factoryId", r.hourly_labour_rate::float8 AS "hourlyLabourRate",
              r.currency, r.rework_minutes_default::float8 AS "reworkMinutesDefault",
              r.effective_from::text AS "effectiveFrom", r.effective_to::text AS "effectiveTo",
              r.approved_at::text AS "approvedAt"
       FROM public.factory_cost_rates r
       JOIN public.factories f ON f.id = r.factory_id
       WHERE ${factoryScope} AND f.id = $4
       ORDER BY r.effective_from DESC`,
      [...jobScopeParams(user), factoryId],
    );
    return { factoryId, rates: rows };
  }

  async createCostRate(user: AuthenticatedUser, input: CostRateInput) {
    if (!['md', 'factory-manager'].includes(user.role)) {
      throw new ForbiddenException('Only MD or Factory Manager can approve factory cost rates');
    }
    return this.db.withTransaction(async (client) => {
      const { rows: [fac] } = await client.query<{ id: string }>(
        `SELECT f.id FROM public.factories f WHERE ${factoryScope} AND f.id = $4`,
        [...jobScopeParams(user), input.factoryId],
      );
      if (!fac) throw new ForbiddenException('Factory is outside your authorized scope');

      try {
        const { rows: [created] } = await client.query(
          `INSERT INTO public.factory_cost_rates (
             factory_id, hourly_labour_rate, currency, rework_minutes_default,
             effective_from, effective_to, approved_by
           ) VALUES ($1, $2, $3, $4, $5::date, $6::date, $7)
           RETURNING id, factory_id AS "factoryId", hourly_labour_rate::float8 AS "hourlyLabourRate",
                     currency, rework_minutes_default::float8 AS "reworkMinutesDefault",
                     effective_from::text AS "effectiveFrom", effective_to::text AS "effectiveTo",
                     approved_at::text AS "approvedAt"`,
          [
            input.factoryId,
            input.hourlyLabourRate,
            input.currency,
            input.reworkMinutesDefault,
            input.effectiveFrom,
            input.effectiveTo ?? null,
            user.id,
          ],
        );
        if (this.audit) {
          await this.audit.record(
            {
              organizationId: user.organizationId,
              factoryId: input.factoryId,
              actorId: user.id,
              actorEmployeeId: user.employeeId,
              actorName: user.name,
              actorRole: user.role,
              action: 'FACTORY_COST_RATE_CREATED',
              entityType: 'factory_cost_rate',
              entityId: created.id,
              newValues: created,
            },
            client,
          );
        }
        return created;
      } catch (err: any) {
        if (String(err?.message ?? '').includes('Overlapping effective cost rate period')) {
          throw new ConflictException('Effective period overlaps an existing factory cost rate');
        }
        throw err;
      }
    });
  }

  async getSkillMatrix(user: AuthenticatedUser, factoryId: string) {
    const { rows } = await this.db.query<{
      qualificationId: string | null;
      employeeId: string;
      profileId: string;
      name: string;
      role: string;
      lineName: string | null;
      departmentName: string | null;
      rankName: string | null;
      operation: string | null;
      skillLevel: string;
      qualificationStatus: string;
      effectiveFrom: string | null;
      reviewAt: string | null;
    }>(
      `SELECT esq.id AS "qualificationId",
              p.employee_id AS "employeeId", p.id AS "profileId", p.name, p.role_code AS role,
              l.name AS "lineName", d.name AS "departmentName",
              r.name AS "rankName",
              COALESCE(esq.operation_code, tm.operation_name) AS operation,
              COALESCE(esq.skill_level, 'unverified') AS "skillLevel",
              COALESCE(esq.qualification_status, 'unverified') AS "qualificationStatus",
              esq.effective_from::text AS "effectiveFrom",
              esq.review_at::text AS "reviewAt"
       FROM public.user_assignments ua
       JOIN public.profiles p ON p.id = ua.profile_id AND p.account_status = 'active'
       JOIN public.factories f ON f.id = ua.factory_id
       LEFT JOIN public.production_lines l ON l.id = ua.line_id
       LEFT JOIN public.departments d ON d.id = ua.department_id
       LEFT JOIN public.tailor_mappings tm ON tm.factory_id = f.id AND tm.employee_id = p.employee_id AND tm.is_active = true
       LEFT JOIN public.employee_skill_qualifications esq
         ON esq.factory_id = f.id AND esq.profile_id = p.id AND esq.qualification_status = 'active'
       LEFT JOIN public.ranks r ON r.id = esq.rank_id
       WHERE ${factoryScope} AND f.id = $4 AND ua.is_active = true
       ORDER BY p.name ASC, esq.operation_code ASC
       LIMIT 200`,
      [...jobScopeParams(user), factoryId],
    );
    return { factoryId, skills: rows, total: rows.length };
  }

  async getLineBalancing(user: AuthenticatedUser, factoryId: string, overrides?: { efficiencyOverride?: number; samOverride?: number }) {
    const { rows } = await this.db.query<{
      lineId: string;
      lineName: string;
      hasWorkforcePlan?: boolean;
      presentOperators: number | null;
      qualifiedOperators?: string;
      shiftMinutes: number | null;
      efficiencyPercent: number | null;
      samPerGarment: number | null;
      pendingPieces: string;
      reworkPieces: string;
      stoppedMachines: string;
    }>(
      `SELECT l.id AS "lineId", l.name AS "lineName",
              (wp.id IS NOT NULL) AS "hasWorkforcePlan",
              wp.present_operators::int AS "presentOperators",
              COALESCE((SELECT COUNT(DISTINCT esq.profile_id)
                        FROM public.employee_skill_qualifications esq
                        JOIN public.user_assignments ua2 ON ua2.profile_id = esq.profile_id AND ua2.factory_id = esq.factory_id
                        WHERE esq.factory_id = f.id AND ua2.line_id = l.id AND ua2.is_active = true
                          AND esq.qualification_status = 'active'
                          AND esq.skill_level IN ('qualified', 'senior', 'master')), 0)::text AS "qualifiedOperators",
              wp.shift_minutes::int AS "shiftMinutes",
              wp.efficiency_percent::float8 AS "efficiencyPercent",
              (SELECT AVG(sp.total_sam)::float8 FROM public.sam_plans sp WHERE sp.factory_id = f.id) AS "samPerGarment",
              COALESCE((SELECT SUM(brp.available) FROM public.bundle_route_progress brp
                        JOIN public.bundles b ON b.id = brp.bundle_id
                        JOIN public.job_route_steps jrs ON jrs.id = brp.step_id
                        WHERE jrs.line_id = l.id AND brp.completed_at IS NULL AND b.status = 'active'), 0)::text AS "pendingPieces",
              COALESCE((SELECT SUM(GREATEST(0, qb.rework - qb.reworked)) FROM public.bundle_quality_balances qb
                        JOIN public.bundles b ON b.id = qb.bundle_id
                        JOIN public.jobs j ON j.id = b.job_id WHERE j.line_id = l.id AND b.status = 'active'), 0)::text AS "reworkPieces",
              (
                (SELECT COUNT(DISTINCT pi.id) FROM public.production_issues pi
                 JOIN public.tailor_mappings tm ON tm.factory_id = pi.factory_id AND tm.machine_code = pi.machine_code AND tm.is_active = true
                 WHERE tm.line_id = l.id AND pi.status != 'resolved') +
                (SELECT COUNT(*) FROM public.machine_service_schedules ms
                 WHERE ms.factory_id = f.id AND ms.line_id = l.id AND ms.maintenance_status IN ('in_maintenance', 'out_of_service'))
              )::text AS "stoppedMachines"
       FROM public.production_lines l
       JOIN public.factories f ON f.id = l.factory_id
       LEFT JOIN public.workforce_plans wp ON wp.line_id = l.id AND wp.factory_id = f.id
       WHERE ${factoryScope} AND f.id = $4 AND l.is_active = true
       ORDER BY l.name ASC`,
      [...jobScopeParams(user), factoryId],
    );

    const lines = rows.map((r) => {
      const qualified = r.qualifiedOperators !== undefined ? Number(r.qualifiedOperators) : null;
      const present = r.presentOperators !== null && r.presentOperators !== undefined ? Number(r.presentOperators) : null;
      const shiftMinutes = r.shiftMinutes !== null && r.shiftMinutes !== undefined ? Number(r.shiftMinutes) : null;
      const efficiency = overrides?.efficiencyOverride ?? (r.efficiencyPercent !== null && r.efficiencyPercent !== undefined ? Number(r.efficiencyPercent) : null);
      const sam = overrides?.samOverride ?? (r.samPerGarment !== null && r.samPerGarment !== undefined ? Number(r.samPerGarment) : null);
      const stoppedMachines = Number(r.stoppedMachines ?? 0);
      const pendingPieces = Number(r.pendingPieces ?? 0);
      const reworkPieces = Number(r.reworkPieces ?? 0);

      if (present === null || shiftMinutes === null || efficiency === null || sam === null || sam <= 0) {
        return {
          lineId: r.lineId,
          lineName: r.lineName,
          effectiveOperators: present !== null ? Math.max(0, present - stoppedMachines) : 0,
          stoppedMachines,
          productiveMinutes: 0,
          theoreticalCapacity: null,
          effectiveCapacity: null,
          requiredStdMinutes: sam && sam > 0 ? Number(((pendingPieces + reworkPieces) * sam).toFixed(1)) : null,
          loadPercent: null,
          status: 'unavailable' as const,
          dataQuality: 'unavailable' as const,
          presentOperators: present,
          verifiedQualifiedOperators: qualified,
        };
      }

      const effectiveHeadcount = qualified !== null && qualified > 0 ? Math.min(present, qualified) : present;
      const balanced = computeLineBalance({
        lineId: r.lineId,
        lineName: r.lineName,
        presentOperators: effectiveHeadcount,
        shiftMinutes,
        efficiencyPercent: efficiency,
        samPerGarment: sam,
        pendingPieces,
        reworkPieces,
        stoppedMachines,
      });
      return {
        ...balanced,
        dataQuality: overrides ? ('estimated' as const) : ('actual' as const),
        presentOperators: present,
        verifiedQualifiedOperators: qualified,
      };
    });

    const overloaded = lines.filter((l) => l.status === 'overloaded');
    const spare = lines.filter((l) => l.status === 'spare_capacity');
    const recommendations = overloaded.map((o) => ({
      fromLineId: o.lineId,
      fromLineName: o.lineName,
      toLineId: spare[0]?.lineId ?? null,
      toLineName: spare[0]?.lineName ?? null,
      reason:
        spare.length > 0
          ? `${o.lineName} load ${o.loadPercent}% exceeds capacity; ${spare[0].lineName} has spare capacity (${spare[0].loadPercent}%).`
          : `${o.lineName} load ${o.loadPercent}% exceeds capacity; review qualified operator allocation or overtime.`,
      requiresApproval: true,
    }));

    return { factoryId, lines, recommendations, simulated: !!overrides };
  }

  async getReworkCost(
    user: AuthenticatedUser,
    factoryId: string,
    hourlyRate?: number,
    reworkMinutesPerPiece?: number,
  ) {
    if (!['md', 'factory-manager', 'supervisor'].includes(user.role)) {
      throw new ForbiddenException('Cost intelligence is restricted to management and supervisors');
    }
    const { rows } = await this.db.query<{
      jobId: string;
      jobCode: string;
      styleName: string | null;
      reworkPieces: string;
      effectiveHourlyRate?: string | null;
      effectiveReworkMinutes?: string | null;
      rateCurrency?: string | null;
    }>(
      `SELECT j.id AS "jobId", j.job_code AS "jobCode", s.name AS "styleName",
              COALESCE(
                NULLIF(SUM(ev_rw.total_rework), 0),
                SUM(qb.rework),
                0
              )::text AS "reworkPieces",
              MAX(fcr.hourly_labour_rate)::text AS "effectiveHourlyRate",
              MAX(fcr.rework_minutes_default)::text AS "effectiveReworkMinutes",
              MAX(fcr.currency) AS "rateCurrency"
       FROM public.jobs j
       JOIN public.factories f ON f.id = j.factory_id
       LEFT JOIN public.garment_styles s ON s.id = j.style_id
       LEFT JOIN public.bundles b ON b.job_id = j.id AND b.status = 'active'
       LEFT JOIN public.bundle_quality_balances qb ON qb.bundle_id = b.id
       LEFT JOIN LATERAL (
         SELECT COALESCE(SUM((e.payload->>'rework')::int), 0) AS total_rework
         FROM public.bundle_quality_events e
         WHERE e.bundle_id = b.id AND e.action IN ('inspection', 'reinspection')
       ) ev_rw ON true
       LEFT JOIN LATERAL (
         SELECT r.hourly_labour_rate, r.rework_minutes_default, r.currency
         FROM public.factory_cost_rates r
         WHERE r.factory_id = f.id
           AND j.start_date BETWEEN r.effective_from AND COALESCE(r.effective_to, '9999-12-31'::date)
         ORDER BY r.effective_from DESC
         LIMIT 1
       ) fcr ON true
       WHERE ${factoryScope} AND f.id = $4
       GROUP BY j.id, j.job_code, s.name
       HAVING COALESCE(NULLIF(SUM(ev_rw.total_rework), 0), SUM(qb.rework), 0) > 0
       ORDER BY COALESCE(NULLIF(SUM(ev_rw.total_rework), 0), SUM(qb.rework), 0) DESC
       LIMIT 100`,
      [...jobScopeParams(user), factoryId],
    );

    const isOverride = hourlyRate !== undefined || reworkMinutesPerPiece !== undefined;
    const items = rows.map((r) => {
      const dbRate = r.effectiveHourlyRate ? Number(r.effectiveHourlyRate) : null;
      const dbMins = r.effectiveReworkMinutes ? Number(r.effectiveReworkMinutes) : null;
      const calc = calculateReworkCost({
        reworkPieces: Number(r.reworkPieces),
        reworkMinutesPerPiece: reworkMinutesPerPiece ?? dbMins,
        hourlyLabourRate: hourlyRate ?? dbRate,
      });
      return {
        jobId: r.jobId,
        jobCode: r.jobCode,
        styleName: r.styleName,
        currency: r.rateCurrency ?? null,
        ...calc,
        dataQuality:
          calc.dataQuality === 'unavailable'
            ? ('unavailable' as const)
            : isOverride
              ? ('estimated' as const)
              : dbRate !== null && dbMins !== null
                ? ('actual' as const)
                : calc.dataQuality,
      };
    });
    return { factoryId, items };
  }

  async getDefectHeatmap(user: AuthenticatedUser, factoryId: string) {
    const { rows } = await this.db.query<{
      lineName: string;
      styleName: string;
      inspectedUnits: string;
      passedUnits: string;
      reworkUnits: string;
      rejectedUnits: string;
      heldUnits?: string;
      firstPassAcceptedUnits?: string | null;
      uniqueDefectiveUnits?: string | null;
      defectOccurrences?: string | null;
    }>(
      `SELECT COALESCE(l.name, 'Unassigned') AS "lineName",
              COALESCE(gs.name, 'Unknown') AS "styleName",
              COALESCE(SUM(qb.inspected), 0)::text AS "inspectedUnits",
              COALESCE(SUM(qb.passed), 0)::text AS "passedUnits",
              COALESCE(SUM(qb.rework), 0)::text AS "reworkUnits",
              COALESCE(SUM(qb.rejected), 0)::text AS "rejectedUnits",
              COALESCE(SUM(qb.held), 0)::text AS "heldUnits",
              CASE WHEN BOOL_AND(COALESCE(ev.has_inspection_events, false)) THEN COALESCE(SUM(ev.first_pass_passed), 0)::text ELSE NULL END AS "firstPassAcceptedUnits",
              CASE WHEN BOOL_AND(COALESCE(ev.has_inspection_events, false)) THEN COALESCE(SUM(ev.first_pass_defective), 0)::text ELSE NULL END AS "uniqueDefectiveUnits",
              (COALESCE(SUM(ev.total_defect_occurrences), 0) + COALESCE(SUM(meas.failed_measurements), 0))::text AS "defectOccurrences"
       FROM public.bundle_quality_balances qb
       JOIN public.bundles b ON b.id = qb.bundle_id AND b.status = 'active'
       JOIN public.jobs j ON j.id = b.job_id
       JOIN public.factories f ON f.id = j.factory_id
       LEFT JOIN public.production_lines l ON l.id = j.line_id
       LEFT JOIN public.garment_styles gs ON gs.id = j.style_id
       LEFT JOIN LATERAL (
         SELECT
           COUNT(*) FILTER (WHERE e.action = 'inspection') > 0 AS has_inspection_events,
           COALESCE(SUM((e.payload->>'passed')::int) FILTER (WHERE e.action = 'inspection'), 0) AS first_pass_passed,
           COALESCE(SUM((e.payload->>'rework')::int + (e.payload->>'rejected')::int + COALESCE((e.payload->>'held')::int, 0)) FILTER (WHERE e.action = 'inspection'), 0) AS first_pass_defective,
           COALESCE(SUM(
             CASE
               WHEN e.action IN ('inspection', 'reinspection') THEN
                 COALESCE(
                   (e.payload->>'defectOccurrences')::int,
                   (e.payload->>'rework')::int + (e.payload->>'rejected')::int + COALESCE((e.payload->>'held')::int, 0)
                 )
               ELSE 0
             END
           ), 0) AS total_defect_occurrences
         FROM public.bundle_quality_events e
         WHERE e.bundle_id = b.id
       ) ev ON true
       LEFT JOIN LATERAL (
         SELECT COUNT(*)::int AS failed_measurements
         FROM public.bundle_measurements bm
         WHERE bm.bundle_id = b.id AND bm.within_tolerance = false
       ) meas ON true
       WHERE ${factoryScope} AND f.id = $4
       GROUP BY l.name, gs.name
       ORDER BY SUM(qb.rework + qb.rejected + qb.held) DESC
       LIMIT 100`,
      [...jobScopeParams(user), factoryId],
    );

    const cells = rows.map((r) => {
      const inspected = Number(r.inspectedUnits);
      const rework = Number(r.reworkUnits);
      const rejected = Number(r.rejectedUnits);
      const held = Number(r.heldUnits ?? 0);
      const fallbackDefective = rework + rejected + held;
      const uniqueDefective =
        r.uniqueDefectiveUnits !== undefined && r.uniqueDefectiveUnits !== null
          ? Number(r.uniqueDefectiveUnits)
          : fallbackDefective;
      const firstPassAccepted =
        r.firstPassAcceptedUnits !== undefined && r.firstPassAcceptedUnits !== null
          ? Math.min(inspected, Math.max(0, Number(r.firstPassAcceptedUnits)))
          : r.passedUnits !== undefined
            ? Math.min(inspected, Math.max(0, Number(r.passedUnits)))
            : Math.max(0, inspected - uniqueDefective);
      const defectOccurrences =
        r.defectOccurrences !== undefined && r.defectOccurrences !== null && Number(r.defectOccurrences) > 0
          ? Math.max(uniqueDefective, Number(r.defectOccurrences))
          : uniqueDefective;
      return {
        lineName: r.lineName,
        styleName: r.styleName,
        reworkUnits: rework,
        rejectedUnits: rejected,
        heldUnits: held,
        defectOccurrences,
        ...computeDefectRates({
          inspectedUnits: inspected,
          firstPassAcceptedUnits: firstPassAccepted,
          uniqueDefectivePieces: uniqueDefective,
          defectOccurrences,
        }),
      };
    });
    return { factoryId, cells };
  }

  async getProductionReplay(user: AuthenticatedUser, jobId: string) {
    const { rows: [job] } = await this.db.query<{ id: string; factoryId: string; jobCode: string; status: string }>(
      `SELECT j.id, j.factory_id AS "factoryId", j.job_code AS "jobCode", j.status
       FROM public.jobs j JOIN public.factories f ON f.id = j.factory_id
       WHERE ${jobReadScope} AND j.id = $4`,
      [...jobScopeParams(user), jobId],
    );
    if (!job) throw new NotFoundException('Job not found');

    const { rows: events } = await this.db.query<{
      id: string;
      action: string;
      entityType: string;
      entityId: string | null;
      actorName: string | null;
      actorRole: string | null;
      newValues: Record<string, unknown> | null;
      recordedAt: string;
    }>(
      `SELECT id, action, entity_type AS "entityType", entity_id AS "entityId",
              actor_name AS "actorName", actor_role AS "actorRole",
              new_values AS "newValues", created_at::text AS "recordedAt"
       FROM public.audit_logs
       WHERE organization_id = $1
         AND factory_id = $3
         AND (entity_id = $2 OR new_values->>'jobId' = $2)
       ORDER BY created_at ASC, id ASC
       LIMIT 500`,
      [user.organizationId, jobId, job.factoryId],
    );

    return {
      readOnly: true,
      job,
      totalEvents: events.length,
      events,
    };
  }
}

@ApiTags('Production Intelligence')
@ApiBearerAuth()
@Controller()
@UseGuards(FactoryScopeGuard)
export class Phase10IntelligenceController {
  constructor(private readonly p10: Phase10IntelligenceService) { }

  @Get('planning/skills')
  @RequirePermissions('CAN_VIEW_EXECUTIVE_REPORTS')
  skills(@CurrentUser() user: AuthenticatedUser, @Query('factoryId', ParseUUIDPipe) factoryId: string) {
    return this.p10.getSkillMatrix(user, factoryId);
  }

  @Post('planning/skills')
  @RequirePermissions('CAN_MANAGE_WORKFLOW')
  createSkill(@CurrentUser() user: AuthenticatedUser, @Body() body: SkillQualificationInput) {
    return this.p10.upsertSkillQualification(user, body);
  }

  @Patch('planning/skills/:id')
  @RequirePermissions('CAN_MANAGE_WORKFLOW')
  updateSkill(
    @CurrentUser() user: AuthenticatedUser,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() body: SkillQualificationUpdateInput,
  ) {
    return this.p10.updateSkillQualification(user, id, body);
  }

  @Get('planning/skills/:id/history')
  @RequirePermissions('CAN_VIEW_EXECUTIVE_REPORTS')
  skillHistory(@CurrentUser() user: AuthenticatedUser, @Param('id', ParseUUIDPipe) id: string) {
    return this.p10.getSkillHistory(user, id);
  }

  @Get('analytics/cost-rates')
  @RequirePermissions('CAN_VIEW_EXECUTIVE_REPORTS')
  costRates(@CurrentUser() user: AuthenticatedUser, @Query('factoryId', ParseUUIDPipe) factoryId: string) {
    return this.p10.listCostRates(user, factoryId);
  }

  @Post('analytics/cost-rates')
  @RequirePermissions('CAN_MANAGE_WORKFLOW')
  createCostRate(@CurrentUser() user: AuthenticatedUser, @Body() body: CostRateInput) {
    return this.p10.createCostRate(user, body);
  }

  @Get('planning/line-balancing')
  @RequirePermissions('CAN_VIEW_EXECUTIVE_REPORTS')
  lineBalancing(@CurrentUser() user: AuthenticatedUser, @Query('factoryId', ParseUUIDPipe) factoryId: string) {
    return this.p10.getLineBalancing(user, factoryId);
  }

  @Post('planning/line-balancing/simulate')
  @RequirePermissions('CAN_VIEW_EXECUTIVE_REPORTS')
  simulateLineBalancing(@CurrentUser() user: AuthenticatedUser, @Body() body: LineBalanceSimInput) {
    return this.p10.getLineBalancing(user, body.factoryId, {
      efficiencyOverride: body.efficiencyOverride,
      samOverride: body.samOverride,
    });
  }

  @Get('analytics/rework-cost')
  @RequirePermissions('CAN_VIEW_EXECUTIVE_REPORTS')
  reworkCost(
    @CurrentUser() user: AuthenticatedUser,
    @Query('factoryId', ParseUUIDPipe) factoryId: string,
    @Query('hourlyRate') hourlyRate?: string,
    @Query('reworkMinutes') reworkMinutes?: string,
  ) {
    let parsedRate: number | undefined;
    if (hourlyRate !== undefined && hourlyRate.trim() !== '') {
      parsedRate = Number(hourlyRate);
      if (!Number.isFinite(parsedRate) || parsedRate <= 0) {
        throw new BadRequestException('hourlyRate must be a positive finite number');
      }
    }
    let parsedMinutes: number | undefined;
    if (reworkMinutes !== undefined && reworkMinutes.trim() !== '') {
      parsedMinutes = Number(reworkMinutes);
      if (!Number.isFinite(parsedMinutes) || parsedMinutes <= 0) {
        throw new BadRequestException('reworkMinutes must be a positive finite number');
      }
    }
    return this.p10.getReworkCost(user, factoryId, parsedRate, parsedMinutes);
  }

  @Get('analytics/defect-heatmap')
  @RequirePermissions('CAN_VIEW_EXECUTIVE_REPORTS')
  defectHeatmap(@CurrentUser() user: AuthenticatedUser, @Query('factoryId', ParseUUIDPipe) factoryId: string) {
    return this.p10.getDefectHeatmap(user, factoryId);
  }

  @Get('analytics/jobs/:id/replay')
  @RequirePermissions('CAN_LOOKUP_BARCODE')
  replay(@CurrentUser() user: AuthenticatedUser, @Param('id', ParseUUIDPipe) id: string) {
    return this.p10.getProductionReplay(user, id);
  }
}
