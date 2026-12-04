import {
  BadRequestException,
  Body,
  ConflictException,
  Controller,
  ForbiddenException,
  Get,
  Injectable,
  NotFoundException,
  Param,
  ParseUUIDPipe,
  Post,
  Query,
  UseGuards,
} from '@nestjs/common';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import {
  ArrayMinSize,
  IsArray,
  IsBoolean,
  IsDateString,
  IsIn,
  IsInt,
  IsNumber,
  IsObject,
  IsOptional,
  IsString,
  IsUUID,
  Matches,
  Max,
  MaxLength,
  Min,
} from 'class-validator';
import { randomUUID } from 'crypto';
import { CurrentUser, RequirePermissions } from '../../common/decorators/auth.decorators';
import { FactoryScopeGuard } from '../../common/guards/factory-scope.guard';
import { AuthenticatedUser } from '../../common/types/auth-user.type';
import { assertMaxDecimalPrecision, convertToBaseUnit, toMicroBaseUnits } from '../../common/utilities/production-math';
import { DatabaseService } from '../../database/database.service';
import { AuditService } from '../audit/audit.service';
import { factoryScope, jobScopeParams } from '../jobs/jobs.service';

/**
 * Distribute an integer total across children strictly bounded by per-child capacities,
 * guaranteeing exact conservation (sum === totalToSplit) and never exceeding capacity[i].
 * Rejects invalid inputs or totals exceeding total capacity rather than silently clamping.
 */
export function distributeBoundedTotals(totalToSplit: number, capacities: number[]): number[] {
  if (!Number.isFinite(totalToSplit) || !Number.isInteger(totalToSplit) || totalToSplit < 0) {
    throw new BadRequestException('Split total must be a non-negative integer');
  }
  const cleanCaps = capacities.map((c) => {
    if (!Number.isFinite(c) || !Number.isInteger(c) || c < 0) {
      throw new BadRequestException('Split capacities must be non-negative integers');
    }
    return c;
  });
  const totalCap = cleanCaps.reduce((s, c) => s + c, 0);
  if (totalToSplit > totalCap) {
    throw new ConflictException(`Allocation total (${totalToSplit}) exceeds available capacity (${totalCap})`);
  }
  if (totalToSplit === 0 || cleanCaps.length === 0) {
    return cleanCaps.map(() => 0);
  }

  const allocations = cleanCaps.map((c) => Math.min(c, Math.floor((totalToSplit * c) / totalCap)));
  let remaining = totalToSplit - allocations.reduce((s, a) => s + a, 0);

  const order = cleanCaps
    .map((cap, idx) => ({
      idx,
      cap,
      rem: (totalToSplit * cap) % totalCap,
    }))
    .sort((a, b) => (b.rem !== a.rem ? b.rem - a.rem : b.cap - a.cap || a.idx - b.idx));

  while (remaining > 0) {
    let allocatedInPass = false;
    for (const item of order) {
      if (remaining === 0) break;
      if (allocations[item.idx] < item.cap) {
        allocations[item.idx] += 1;
        remaining -= 1;
        allocatedInPass = true;
      }
    }
    if (!allocatedInPass) break;
  }
  const sum = allocations.reduce((s, a) => s + a, 0);
  if (sum !== totalToSplit) {
    throw new ConflictException(`Conservation invariant violated: allocated ${sum} vs expected ${totalToSplit}`);
  }
  return allocations;
}

function parseScaledDecimal(value: string | number, decimalPlaces = 3): bigint {
  const raw = typeof value === 'number' ? value.toFixed(decimalPlaces) : String(value).trim();
  if (!/^\d+(?:\.\d+)?$/.test(raw)) {
    throw new BadRequestException(`Invalid non-negative decimal quantity: ${value}`);
  }
  const [whole, frac = ''] = raw.split('.');
  if (frac.length > decimalPlaces) {
    throw new BadRequestException(`Quantity ${value} exceeds maximum ${decimalPlaces} decimal places`);
  }
  const paddedFrac = frac.padEnd(decimalPlaces, '0');
  return BigInt(whole) * BigInt(10 ** decimalPlaces) + BigInt(paddedFrac);
}

/**
 * Proportionally allocate a decimal material quantity (e.g. meters, kilograms, yards)
 * across garment child weights using exact BigInt Hamilton Largest-Remainder rounding,
 * preserving unit precision and exact conservation (sum === totalAmount).
 */
export function allocateProportionalDecimal(
  totalAmount: string | number,
  weights: number[],
  decimalPlaces = 3,
): number[] {
  if (!Array.isArray(weights) || weights.length === 0) {
    throw new BadRequestException('At least one split weight is required');
  }
  const cleanWeights = weights.map((w) => {
    if (!Number.isFinite(w) || !Number.isInteger(w) || w <= 0) {
      throw new BadRequestException('Split garment weights must be positive integers');
    }
    return BigInt(w);
  });
  const totalWeight = cleanWeights.reduce((s, w) => s + w, 0n);
  if (totalWeight <= 0n) {
    throw new BadRequestException('Total split weight must be positive');
  }

  const totalScaled = parseScaledDecimal(totalAmount, decimalPlaces);
  if (totalScaled === 0n) {
    return cleanWeights.map(() => 0);
  }

  const base = cleanWeights.map((w) => (totalScaled * w) / totalWeight);
  let remaining = totalScaled - base.reduce((s, v) => s + v, 0n);

  const order = cleanWeights
    .map((w, idx) => ({
      idx,
      w,
      rem: (totalScaled * w) % totalWeight,
    }))
    .sort((a, b) => {
      if (b.rem !== a.rem) return b.rem > a.rem ? 1 : -1;
      if (b.w !== a.w) return b.w > a.w ? 1 : -1;
      return a.idx - b.idx;
    });

  let cursor = 0;
  while (remaining > 0n) {
    const target = order[cursor % order.length];
    base[target.idx] += 1n;
    remaining -= 1n;
    cursor += 1;
  }

  const conserved = base.reduce((s, v) => s + v, 0n);
  if (conserved !== totalScaled) {
    throw new ConflictException('Material allocation conservation invariant failed');
  }

  const divisor = 10 ** decimalPlaces;
  return base.map((v) => Number(v) / divisor);
}

export function optimizeCartonPlan(availableQty: number, maxPerCarton: number) {
  const safeAvailable = Math.max(0, Math.floor(availableQty));
  const safeCap = Math.max(1, Math.floor(maxPerCarton));
  if (safeAvailable === 0) {
    return { totalPieces: 0, cartonCount: 0, cartons: [] as Array<{ index: number; quantity: number; utilizationPercent: number }> };
  }
  const cartons: Array<{ index: number; quantity: number; utilizationPercent: number }> = [];
  let remaining = safeAvailable;
  let index = 1;
  while (remaining > 0) {
    const qty = Math.min(remaining, safeCap);
    cartons.push({
      index: index++,
      quantity: qty,
      utilizationPercent: Number(((qty / safeCap) * 100).toFixed(1)),
    });
    remaining -= qty;
  }
  return {
    totalPieces: safeAvailable,
    cartonCount: cartons.length,
    cartons,
  };
}

export class SplitBundleInput {
  @IsOptional()
  @IsUUID('4')
  requestId?: string;

  @IsArray()
  @ArrayMinSize(2)
  @Type(() => Number)
  @IsInt({ each: true })
  @Min(1, { each: true })
  quantities!: number[];
}

export class MergeBundlesInput {
  @IsOptional()
  @IsUUID('4')
  requestId?: string;

  @IsArray()
  @ArrayMinSize(2)
  @IsUUID('4', { each: true })
  bundleIds!: string[];
}

export class OptimizeCartonsInput {
  @IsUUID() bundleId!: string;
  @Type(() => Number) @IsInt() @Min(1) @Max(10000) maxPerCarton!: number;
}

export class MachineScheduleInput {
  @IsUUID() factoryId!: string;
  @IsUUID() lineId!: string;
  @IsString() @Matches(/\S/) @MaxLength(48) machineCode!: string;
  @Type(() => Number) @IsInt() @Min(1) @Max(3650) serviceIntervalDays!: number;
  @IsDateString() nextServiceDueAt!: string;
  @IsOptional() @IsIn(['operational', 'due', 'overdue', 'in_maintenance', 'out_of_service']) maintenanceStatus?: string;
  @IsOptional() @IsUUID() responsibleProfileId?: string;
}

export class MachineServiceLogInput {
  @IsUUID() scheduleId!: string;
  @IsIn(['preventive', 'corrective', 'calibration', 'inspection']) serviceType!: string;
  @IsOptional() @IsUUID() confirmedBy?: string;
  @IsOptional() @IsString() @MaxLength(500) notes?: string;
  @IsOptional() @IsDateString() nextServiceDueAt?: string;
}

export class FabricLotAllocateInput {
  @IsUUID() factoryId!: string;
  @IsUUID() bundleId!: string;
  @IsUUID() materialMovementId!: string;
  @IsOptional() @IsUUID() cuttingOutputEventId?: string;
  @IsString() @Matches(/\S/) @MaxLength(64) fabricLotCode!: string;
  @IsOptional() @IsString() @MaxLength(64) rollCode?: string;
  @Type(() => Number) @IsNumber({ maxDecimalPlaces: 3 }) @Min(0.001) allocatedQuantity!: number;
  @IsIn(['piece', 'millimeter', 'gram', 'meter', 'kilogram', 'yard']) measurementUnit!: string;
  @IsUUID() requestId!: string;
}

export class BuyerPackingRuleInput {
  @IsUUID() factoryId!: string;
  @IsUUID() buyerId!: string;
  @IsOptional() @IsUUID() styleId?: string;
  @Type(() => Number) @IsInt() @Min(1) @Max(10000) maxPiecesPerCarton!: number;
  @IsBoolean() allowMixedSizes!: boolean;
  @IsBoolean() allowMixedColors!: boolean;
  @IsOptional() @IsObject() sizeAssortment?: Record<string, number>;
  @IsOptional() @IsObject() colorAssortment?: Record<string, number>;
  @IsOptional() @Type(() => Number) @IsInt() @Min(1) maxCartonWeightGrams?: number;
  @IsOptional() @Type(() => Number) @IsInt() @Min(1) garmentUnitWeightGrams?: number;
  @IsOptional() @IsString() @MaxLength(500) specificationNotes?: string;
}

@Injectable()
export class Phase11OptimizationService {
  constructor(private readonly db: DatabaseService, private readonly audit: AuditService) {}

  async splitBundle(user: AuthenticatedUser, bundleId: string, input: SplitBundleInput) {
    if (process.env.FF_BUNDLE_LINEAGE_ENABLED === 'true') {
      return this.splitBundleLineage(user, bundleId, input);
    }
    if (!['factory-manager', 'supervisor'].includes(user.role)) {
      throw new ForbiddenException('Only Factory Manager or Supervisor can split bundles');
    }
    return this.db.withTransaction(async (client) => {
      const { rows: [parent] } = await client.query<{
        id: string;
        job_id: string;
        factory_id: string;
        size: string;
        color: string;
        quantity: number;
      }>(
        `SELECT b.id, b.job_id, j.factory_id, b.size, b.color, b.quantity
         FROM public.bundles b
         JOIN public.jobs j ON j.id = b.job_id
         JOIN public.factories f ON f.id = j.factory_id
         WHERE ${factoryScope} AND b.id = $4
         FOR UPDATE OF b, j`,
        [...jobScopeParams(user), bundleId],
      );
      if (!parent) throw new NotFoundException('Bundle not found');
      const totalSplit = input.quantities.reduce((s, q) => s + q, 0);
      if (totalSplit !== parent.quantity) {
        throw new ConflictException(`Split quantities (${totalSplit}) must equal parent bundle quantity (${parent.quantity})`);
      }

      const { rows: [refs] } = await client.query<{
        cartons: string;
        inspected: number;
        handovers: string;
        extraRefs?: string;
      }>(
        `SELECT
           (SELECT COUNT(*) FROM public.bundle_cartons WHERE bundle_id = $1)::text AS cartons,
           COALESCE((SELECT inspected FROM public.bundle_quality_balances WHERE bundle_id = $1), 0) AS inspected,
           (SELECT COUNT(*) FROM public.cut_stock_handovers WHERE bundle_id = $1)::text AS handovers,
           (
             (SELECT COUNT(*) FROM public.bundle_quality_events WHERE bundle_id = $1) +
             (SELECT COUNT(*) FROM public.bundle_route_progress WHERE bundle_id = $1) +
             (SELECT COUNT(*) FROM public.bundle_stage_events WHERE bundle_id = $1) +
             (SELECT COUNT(*) FROM public.cutting_output_events WHERE bundle_id = $1) +
             (SELECT COUNT(*) FROM public.tag_print_logs WHERE bundle_id = $1)
           )::text AS "extraRefs"`,
        [bundleId],
      );
      if (
        Number(refs?.cartons ?? 0) > 0 ||
        Number(refs?.inspected ?? 0) > 0 ||
        Number(refs?.handovers ?? 0) > 0 ||
        Number(refs?.extraRefs ?? 0) > 0
      ) {
        throw new ConflictException('Cannot split bundle with existing production, route, tag, QC, carton, or handover records');
      }

      await client.query(`UPDATE public.bundles SET quantity = $2 WHERE id = $1`, [parent.id, input.quantities[0]]);
      const childIds: string[] = [parent.id];
      for (const qty of input.quantities.slice(1)) {
        const reqId = randomUUID();
        const { rows: [child] } = await client.query<{ id: string }>(
          `INSERT INTO public.bundles (job_id, request_id, size, color, quantity, created_by)
           VALUES ($1, $2, $3, $4, $5, $6) RETURNING id`,
          [parent.job_id, reqId, parent.size, parent.color, qty, user.id],
        );
        childIds.push(child.id);
      }

      await this.audit.record(
        {
          organizationId: user.organizationId,
          factoryId: parent.factory_id,
          actorId: user.id,
          actorEmployeeId: user.employeeId,
          actorName: user.name,
          actorRole: user.role,
          action: 'BUNDLE_SPLIT',
          entityType: 'bundle',
          entityId: parent.id,
          newValues: { parentBundleId: parent.id, childBundleIds: childIds, quantities: input.quantities },
        },
        client,
      );

      return { parentBundleId: parent.id, conservedQuantity: totalSplit, childBundleIds: childIds, quantities: input.quantities };
    });
  }

  async mergeBundles(user: AuthenticatedUser, input: MergeBundlesInput) {
    if (process.env.FF_BUNDLE_LINEAGE_ENABLED === 'true') {
      return this.mergeBundlesLineage(user, input);
    }
    if (!['factory-manager', 'supervisor'].includes(user.role)) {
      throw new ForbiddenException('Only Factory Manager or Supervisor can merge bundles');
    }
    if (new Set(input.bundleIds).size !== input.bundleIds.length) {
      throw new BadRequestException('Duplicate bundle IDs are not permitted in a merge');
    }
    return this.db.withTransaction(async (client) => {
      const { rows } = await client.query<{
        id: string;
        job_id: string;
        factory_id: string;
        size: string;
        color: string;
        quantity: number;
        released: number;
      }>(
        `SELECT b.id, b.job_id, j.factory_id, b.size, b.color, b.quantity, COALESCE(qb.released, 0)::int AS released
         FROM public.bundles b
         JOIN public.jobs j ON j.id = b.job_id
         JOIN public.factories f ON f.id = j.factory_id
         LEFT JOIN public.bundle_quality_balances qb ON qb.bundle_id = b.id
         WHERE ${factoryScope} AND b.id = ANY($4::uuid[])
         FOR UPDATE OF b`,
        [...jobScopeParams(user), input.bundleIds],
      );
      if (rows.length !== input.bundleIds.length) {
        throw new NotFoundException('One or more bundles were not found in your scope');
      }
      const first = rows[0];
      const compatible = rows.every(
        (r) =>
          r.job_id === first.job_id &&
          r.size === first.size &&
          r.color === first.color &&
          (r.released > 0) === (first.released > 0),
      );
      if (!compatible) {
        throw new ConflictException('Bundles are incompatible for merge (job, size, color, or release state mismatch)');
      }
      const { rows: [refs] } = await client.query<{ cnt: string }>(
        `SELECT (
           (SELECT COUNT(*) FROM public.bundle_cartons WHERE bundle_id = ANY($1::uuid[])) +
           (SELECT COUNT(*) FROM public.bundle_quality_balances WHERE bundle_id = ANY($1::uuid[]) AND inspected > 0) +
           (SELECT COUNT(*) FROM public.bundle_quality_events WHERE bundle_id = ANY($1::uuid[])) +
           (SELECT COUNT(*) FROM public.bundle_route_progress WHERE bundle_id = ANY($1::uuid[])) +
           (SELECT COUNT(*) FROM public.bundle_stage_events WHERE bundle_id = ANY($1::uuid[])) +
           (SELECT COUNT(*) FROM public.cutting_output_events WHERE bundle_id = ANY($1::uuid[])) +
           (SELECT COUNT(*) FROM public.cut_stock_handovers WHERE bundle_id = ANY($1::uuid[])) +
           (SELECT COUNT(*) FROM public.tag_print_logs WHERE bundle_id = ANY($1::uuid[]))
         )::text AS cnt`,
        [input.bundleIds],
      );
      if (Number(refs?.cnt ?? 0) > 0) {
        throw new ConflictException('Cannot merge bundles that already have production, route, tag, QC, carton, or handover records');
      }
      const totalQty = rows.reduce((s, r) => s + r.quantity, 0);
      const primaryId = first.id;
      const absorbedIds = rows.slice(1).map((r) => r.id);
      await client.query(`UPDATE public.bundles SET quantity = $2 WHERE id = $1`, [primaryId, totalQty]);
      if (absorbedIds.length > 0) {
        await client.query(`DELETE FROM public.bundle_quality_balances WHERE bundle_id = ANY($1::uuid[])`, [absorbedIds]);
        await client.query(`DELETE FROM public.bundles WHERE id = ANY($1::uuid[])`, [absorbedIds]);
      }
      const merged = { id: primaryId };
      await this.audit.record(
        {
          organizationId: user.organizationId,
          factoryId: first.factory_id,
          actorId: user.id,
          actorEmployeeId: user.employeeId,
          actorName: user.name,
          actorRole: user.role,
          action: 'BUNDLE_MERGED',
          entityType: 'bundle',
          entityId: merged.id,
          newValues: { sourceBundleIds: input.bundleIds, totalQuantity: totalQty },
        },
        client,
      );
      return { mergedBundleId: merged.id, sourceBundleIds: input.bundleIds, totalQuantity: totalQty };
    });
  }

  async getMachineMaintenance(user: AuthenticatedUser, factoryId: string) {
    const { rows } = await this.db.query<{
      lineId: string;
      lineName: string;
      openIssues: string;
      resolvedIssues: string;
      totalDowntimeHours: string;
      resolvedDowntimeHours: string;
      lastReportedAt: string | null;
    }>(
      `SELECT l.id AS "lineId", l.name AS "lineName",
              COUNT(DISTINCT pi.id) FILTER (WHERE pi.status != 'resolved')::text AS "openIssues",
              COUNT(DISTINCT pi.id) FILTER (WHERE pi.status = 'resolved')::text AS "resolvedIssues",
              COALESCE(
                (SELECT SUM(EXTRACT(EPOCH FROM (COALESCE(p2.resolved_at, now()) - p2.created_at)) / 3600.0)
                 FROM public.production_issues p2
                 WHERE p2.factory_id = f.id
                   AND p2.machine_code IN (
                     SELECT DISTINCT tm2.machine_code
                     FROM public.tailor_mappings tm2
                     WHERE tm2.factory_id = f.id AND tm2.line_id = l.id AND tm2.is_active = true
                   )),
                0
              )::numeric(10,2)::text AS "totalDowntimeHours",
              COALESCE(
                (SELECT SUM(EXTRACT(EPOCH FROM (p2.resolved_at - p2.created_at)) / 3600.0)
                 FROM public.production_issues p2
                 WHERE p2.factory_id = f.id
                   AND p2.status = 'resolved'
                   AND p2.resolved_at IS NOT NULL
                   AND p2.machine_code IN (
                     SELECT DISTINCT tm2.machine_code
                     FROM public.tailor_mappings tm2
                     WHERE tm2.factory_id = f.id AND tm2.line_id = l.id AND tm2.is_active = true
                   )),
                0
              )::numeric(10,2)::text AS "resolvedDowntimeHours",
              MAX(pi.created_at)::text AS "lastReportedAt"
       FROM public.production_lines l
       JOIN public.factories f ON f.id = l.factory_id
       LEFT JOIN public.tailor_mappings tm ON tm.factory_id = f.id AND tm.line_id = l.id AND tm.is_active = true
       LEFT JOIN public.production_issues pi ON pi.factory_id = f.id AND pi.machine_code = tm.machine_code
       WHERE ${factoryScope} AND f.id = $4 AND l.is_active = true
       GROUP BY l.id, l.name, f.id
       ORDER BY l.name ASC`,
      [...jobScopeParams(user), factoryId],
    );

    const machines = rows.map((r) => {
      const open = Number(r.openIssues);
      const resolved = Number(r.resolvedIssues);
      const downtime = Number(r.totalDowntimeHours);
      const resolvedDowntime =
        r.resolvedDowntimeHours !== undefined ? Number(r.resolvedDowntimeHours) : downtime;
      return {
        lineId: r.lineId,
        lineName: r.lineName,
        status: open > 0 ? ('Stopped' as const) : ('Available' as const),
        openIssues: open,
        resolvedIssues: resolved,
        totalDowntimeHours: downtime,
        mttrHours: resolved > 0 ? Number((resolvedDowntime / resolved).toFixed(2)) : null,
        lastReportedAt: r.lastReportedAt,
      };
    });
    return { factoryId, machines };
  }

  async getFabricTraceability(user: AuthenticatedUser, factoryId: string) {
    const { rows } = await this.db.query<{
      materialId: string;
      sku: string;
      name: string;
      baseUnit: string;
      receivedQty: string;
      issuedQty: string;
      currentStock?: string;
      jobCode: string | null;
    }>(
      `SELECT rm.id AS "materialId", rm.sku, rm.name, rm.base_unit AS "baseUnit",
              COALESCE(SUM(CASE WHEN m.movement IN ('receipt', 'transfer-in', 'transfer-return') THEN m.quantity ELSE 0 END), 0)::text AS "receivedQty",
              COALESCE(SUM(CASE WHEN m.movement IN ('issue', 'transfer-out') THEN m.quantity ELSE 0 END), 0)::text AS "issuedQty",
              COALESCE(SUM(CASE WHEN m.movement IN ('receipt', 'transfer-in', 'adjust-in', 'transfer-return') THEN m.quantity ELSE -m.quantity END), 0)::text AS "currentStock",
              MAX(m.reference) AS "jobCode"
       FROM public.raw_materials rm
       JOIN public.factories f ON f.organization_id = rm.organization_id
       LEFT JOIN public.storage_locations sl ON sl.factory_id = f.id
       LEFT JOIN public.raw_material_movements m ON m.material_id = rm.id AND m.location_id = sl.id
       WHERE ${factoryScope} AND f.id = $4
       GROUP BY rm.id, rm.sku, rm.name, rm.base_unit
       ORDER BY rm.name ASC
       LIMIT 100`,
      [...jobScopeParams(user), factoryId],
    );
    return {
      factoryId,
      lots: rows.map((r) => ({
        ...r,
        receivedQty: Number(r.receivedQty),
        issuedQty: Number(r.issuedQty),
        currentStock: r.currentStock !== undefined ? Number(r.currentStock) : Number(r.receivedQty) - Number(r.issuedQty),
        lineageStatus: r.jobCode ? 'linked' : 'incomplete_lineage',
      })),
    };
  }

  async optimizeCartons(user: AuthenticatedUser, input: OptimizeCartonsInput) {
    const { rows: [row] } = await this.db.query<{
      bundleCode: string;
      size?: string;
      color?: string;
      released: number;
      packed: string;
      ruleMaxPieces?: number | null;
      allowMixedSizes?: boolean | null;
      allowMixedColors?: boolean | null;
      maxCartonWeightGrams?: number | null;
      garmentUnitWeightGrams?: number | null;
    }>(
      `SELECT b.barcode AS "bundleCode",
              b.size, b.color,
              COALESCE(qb.released, 0)::int AS released,
              COALESCE((SELECT SUM(c.quantity) FROM public.bundle_cartons c WHERE c.bundle_id = b.id), 0)::text AS packed,
              COALESCE(bpr_style.max_pieces_per_carton, bpr_buyer.max_pieces_per_carton) AS "ruleMaxPieces",
              COALESCE(bpr_style.allow_mixed_sizes, bpr_buyer.allow_mixed_sizes) AS "allowMixedSizes",
              COALESCE(bpr_style.allow_mixed_colors, bpr_buyer.allow_mixed_colors) AS "allowMixedColors",
              COALESCE(bpr_style.max_carton_weight_grams, bpr_buyer.max_carton_weight_grams) AS "maxCartonWeightGrams",
              COALESCE(bpr_style.garment_unit_weight_grams, bpr_buyer.garment_unit_weight_grams) AS "garmentUnitWeightGrams"
       FROM public.bundles b
       JOIN public.jobs j ON j.id = b.job_id
       JOIN public.factories f ON f.id = j.factory_id
       LEFT JOIN public.bundle_quality_balances qb ON qb.bundle_id = b.id
       LEFT JOIN public.buyer_packing_rules bpr_style
         ON bpr_style.factory_id = f.id AND bpr_style.buyer_id = j.buyer_id AND bpr_style.style_id = j.style_id AND bpr_style.is_active = true
       LEFT JOIN public.buyer_packing_rules bpr_buyer
         ON bpr_buyer.factory_id = f.id AND bpr_buyer.buyer_id = j.buyer_id AND bpr_buyer.style_id IS NULL AND bpr_buyer.is_active = true
       WHERE ${factoryScope} AND b.id = $4`,
      [...jobScopeParams(user), input.bundleId],
    );
    if (!row) throw new NotFoundException('Bundle not found');
    const remainingPackable = Math.max(0, Number(row.released) - Number(row.packed));
    let effectiveCap = input.maxPerCarton;
    if (row.ruleMaxPieces && row.ruleMaxPieces > 0) {
      effectiveCap = Math.min(effectiveCap, row.ruleMaxPieces);
    }
    if (row.maxCartonWeightGrams && row.garmentUnitWeightGrams && row.garmentUnitWeightGrams > 0) {
      const weightCap = Math.max(1, Math.floor(row.maxCartonWeightGrams / row.garmentUnitWeightGrams));
      effectiveCap = Math.min(effectiveCap, weightCap);
    }
    return {
      bundleId: input.bundleId,
      bundleCode: row.bundleCode,
      size: row.size ?? null,
      color: row.color ?? null,
      released: Number(row.released),
      alreadyPacked: Number(row.packed),
      remainingPackable,
      maxPerCarton: effectiveCap,
      requestedMaxPerCarton: input.maxPerCarton,
      buyerRuleApplied: !!row.ruleMaxPieces,
      allowMixedSizes: row.allowMixedSizes ?? false,
      allowMixedColors: row.allowMixedColors ?? false,
      autoCreatedCartons: false,
      recommendation: optimizeCartonPlan(remainingPackable, effectiveCap),
    };
  }

  /** Mid-route & immutable-parent bundle split with idempotency, QC/route/lot conservation, and atomic locking. */
  async splitBundleLineage(user: AuthenticatedUser, bundleId: string, input: SplitBundleInput) {
    if (!['factory-manager', 'supervisor'].includes(user.role)) {
      throw new ForbiddenException('Only Factory Manager or Supervisor can split bundles');
    }
    const reqId = input.requestId ?? randomUUID();
    return this.db.withTransaction(async (client) => {
      const { rows: [existingOp] } = await client.query<{ id: string; total_input_quantity: number }>(
        `SELECT id, total_input_quantity FROM public.bundle_lineage_operations
         WHERE actor_id = $1 AND request_id = $2`,
        [user.id, reqId],
      );
      if (existingOp) {
        const { rows: edges } = await client.query<{ child_bundle_id: string; moved_quantity: number }>(
          `SELECT child_bundle_id, moved_quantity FROM public.bundle_lineage
           WHERE operation_id = $1 AND parent_bundle_id = $2 ORDER BY created_at ASC`,
          [existingOp.id, bundleId],
        );
        return {
          idempotent: true,
          operationId: existingOp.id,
          parentBundleId: bundleId,
          conservedQuantity: existingOp.total_input_quantity,
          childBundleIds: edges.map((e) => e.child_bundle_id),
          quantities: edges.map((e) => e.moved_quantity),
        };
      }

      const { rows: [parent] } = await client.query<{
        id: string;
        job_id: string;
        factory_id: string;
        barcode: string;
        size: string;
        color: string;
        quantity: number;
        status: string;
      }>(
        `SELECT b.id, b.job_id, j.factory_id, b.barcode, b.size, b.color, b.quantity, b.status
         FROM public.bundles b
         JOIN public.jobs j ON j.id = b.job_id
         JOIN public.factories f ON f.id = j.factory_id
         WHERE ${factoryScope} AND b.id = $4
         FOR UPDATE OF b, j`,
        [...jobScopeParams(user), bundleId],
      );
      if (!parent) throw new NotFoundException('Bundle not found');
      if (parent.status !== 'active') {
        throw new ConflictException(`Bundle is already ${parent.status} and cannot be split again`);
      }
      const totalSplit = input.quantities.reduce((s, q) => s + q, 0);
      if (totalSplit !== parent.quantity) {
        throw new ConflictException(`Split quantities (${totalSplit}) must equal parent bundle quantity (${parent.quantity})`);
      }

      const { rows: [locks] } = await client.query<{
        cartons: string;
        open_rework: string;
        pending_handovers: string;
      }>(
        `SELECT
           (SELECT COUNT(*) FROM public.bundle_cartons WHERE bundle_id = $1)::text AS cartons,
           COALESCE((SELECT (rework - reworked) FROM public.bundle_quality_balances WHERE bundle_id = $1), 0)::text AS open_rework,
           (SELECT COUNT(*) FROM public.cut_stock_handovers WHERE bundle_id = $1 AND status = 'pending')::text AS pending_handovers`,
        [bundleId],
      );
      if (Number(locks?.cartons ?? 0) > 0 || Number(locks?.open_rework ?? 0) > 0 || Number(locks?.pending_handovers ?? 0) > 0) {
        throw new ConflictException('Cannot split bundle with packed cartons, open rework, or pending store handovers');
      }

      await client.query(
        `UPDATE public.bundles SET status = 'retired_split', retired_at = NOW(), retired_by = $2 WHERE id = $1`,
        [parent.id, user.id],
      );

      const { rows: [op] } = await client.query<{ id: string }>(
        `INSERT INTO public.bundle_lineage_operations (
           factory_id, job_id, operation_type, request_id, actor_id, total_input_quantity, total_output_quantity
         ) VALUES ($1, $2, 'split', $3, $4, $5, $5)
         RETURNING id`,
        [parent.factory_id, parent.job_id, reqId, user.id, parent.quantity],
      );

      const { rows: [qb] } = await client.query<{
        inspected: number;
        passed: number;
        rework: number;
        reworked: number;
        rejected: number;
        held: number;
        released: number;
      }>(
        `SELECT inspected, passed, rework, reworked, rejected, held, released
         FROM public.bundle_quality_balances WHERE bundle_id = $1 FOR UPDATE`,
        [parent.id],
      );

      const { rows: stageRows } = await client.query<{ step_id: string; actor_id: string; qty: string }>(
        `SELECT step_id, MAX(actor_id::text)::uuid AS actor_id, SUM(quantity)::text AS qty
         FROM public.bundle_stage_events WHERE bundle_id = $1 GROUP BY step_id`,
        [parent.id],
      );
      const { rows: cutRows } = await client.query<{
        assignment_id: string;
        actor_id: string;
        producing_line_id: string;
        shift_type: string;
        qty: string;
      }>(
        `SELECT assignment_id, MAX(actor_id::text)::uuid AS actor_id, producing_line_id, shift_type, SUM(quantity)::text AS qty
         FROM public.cutting_output_events WHERE bundle_id = $1
         GROUP BY assignment_id, producing_line_id, shift_type`,
        [parent.id],
      );

      const { rows: handoverRows } = await client.query<{
        location_id: string;
        destination_line_id: string | null;
        direction: string;
        sender_id: string;
        receiver_id: string;
        qty: string;
      }>(
        `SELECT location_id, destination_line_id, direction, sender_id, receiver_id, SUM(quantity)::text AS qty
         FROM public.cut_stock_handovers
         WHERE bundle_id = $1 AND status = 'received'
         GROUP BY location_id, destination_line_id, direction, sender_id, receiver_id`,
        [parent.id],
      );

      const { rows: lotRows } = await client.query<{
        material_movement_id: string;
        cutting_output_event_id: string | null;
        fabric_lot_code: string;
        roll_code: string | null;
        allocated_quantity: string;
        measurement_unit: string;
      }>(
        `SELECT material_movement_id, cutting_output_event_id, fabric_lot_code, roll_code, allocated_quantity::text, measurement_unit
         FROM public.bundle_fabric_lots WHERE bundle_id = $1`,
        [parent.id],
      );

      const childStageMatrix = stageRows.map((sr) =>
        distributeBoundedTotals(Number(sr.qty), input.quantities),
      );
      const childCutMatrix = cutRows.map((cr) =>
        distributeBoundedTotals(Number(cr.qty), input.quantities),
      );
      const childHandoverMatrix = handoverRows.map((hr) =>
        distributeBoundedTotals(Number(hr.qty), input.quantities),
      );
      const childLotMatrix = lotRows.map((lr) =>
        allocateProportionalDecimal(lr.allocated_quantity, input.quantities, 3),
      );

      const qcInspectedShares = qb ? distributeBoundedTotals(qb.inspected, input.quantities) : [];
      const qcPassedShares = qb ? distributeBoundedTotals(qb.passed, qcInspectedShares) : [];
      const afterPassBounds = qb ? qcInspectedShares.map((tot, idx) => tot - qcPassedShares[idx]) : [];
      const qcReworkShares = qb ? distributeBoundedTotals(qb.rework, afterPassBounds) : [];
      const afterReworkBounds = qb ? afterPassBounds.map((tot, idx) => tot - qcReworkShares[idx]) : [];
      const qcRejectedShares = qb ? distributeBoundedTotals(qb.rejected, afterReworkBounds) : [];
      const qcHeldShares = qb ? afterReworkBounds.map((tot, idx) => tot - qcRejectedShares[idx]) : [];
      const qcReworkedShares = qb ? distributeBoundedTotals(qb.reworked, qcReworkShares) : [];
      const qcReleasedShares = qb ? distributeBoundedTotals(qb.released, qcPassedShares) : [];

      const childIds: string[] = [];

      for (let i = 0; i < input.quantities.length; i++) {
        const qty = input.quantities[i];
        const { rows: [child] } = await client.query<{ id: string; barcode: string }>(
          `INSERT INTO public.bundles (job_id, request_id, size, color, quantity, status, created_by)
           VALUES ($1, $2, $3, $4, $5, 'active', $6)
           RETURNING id, barcode`,
          [parent.job_id, randomUUID(), parent.size, parent.color, qty, user.id],
        );
        childIds.push(child.id);

        await client.query(
          `INSERT INTO public.bundle_lineage (operation_id, parent_bundle_id, child_bundle_id, moved_quantity)
           VALUES ($1, $2, $3, $4)`,
          [op.id, parent.id, child.id, qty],
        );

        for (let si = 0; si < stageRows.length; si++) {
          const sr = stageRows[si];
          const childStage = childStageMatrix[si][i];
          if (childStage > 0) {
            await client.query(
              `INSERT INTO public.bundle_stage_events (bundle_id, step_id, actor_id, request_id, quantity)
               VALUES ($1, $2, $3, $4, $5)`,
              [child.id, sr.step_id, sr.actor_id, randomUUID(), childStage],
            );
          }
        }

        for (let ci = 0; ci < cutRows.length; ci++) {
          const cr = cutRows[ci];
          const childCut = childCutMatrix[ci][i];
          if (childCut > 0) {
            await client.query(
              `INSERT INTO public.cutting_output_events (bundle_id, assignment_id, actor_id, producing_line_id, shift_type, request_id, quantity)
               VALUES ($1, $2, $3, $4, $5, $6, $7)`,
              [child.id, cr.assignment_id, cr.actor_id, cr.producing_line_id, cr.shift_type, randomUUID(), childCut],
            );
          }
        }

        for (let hi = 0; hi < handoverRows.length; hi++) {
          const hr = handoverRows[hi];
          const childHo = childHandoverMatrix[hi][i];
          if (childHo > 0) {
            await client.query(
              `INSERT INTO public.cut_stock_handovers (
                 bundle_id, location_id, destination_line_id, direction, quantity,
                 status, sender_id, request_id, receiver_id, received_quantity, decided_at
               ) VALUES ($1, $2, $3, $4, $5, 'received', $6, $7, $8, $5, NOW())`,
              [child.id, hr.location_id, hr.destination_line_id, hr.direction, childHo, hr.sender_id, randomUUID(), hr.receiver_id],
            );
          }
        }

        for (let li = 0; li < lotRows.length; li++) {
          const lr = lotRows[li];
          const childLot = childLotMatrix[li][i];
          if (childLot > 0) {
            await client.query(
              `INSERT INTO public.bundle_fabric_lots (
                 factory_id, bundle_id, material_movement_id, cutting_output_event_id,
                 fabric_lot_code, roll_code, allocated_quantity, measurement_unit, recorded_by, request_id
               ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)`,
              [
                parent.factory_id,
                child.id,
                lr.material_movement_id,
                lr.cutting_output_event_id,
                lr.fabric_lot_code,
                lr.roll_code,
                childLot,
                lr.measurement_unit,
                user.id,
                randomUUID(),
              ],
            );
          }
        }

        if (qb) {
          await client.query(
            `INSERT INTO public.bundle_quality_balances (bundle_id, inspected, passed, rework, reworked, rejected, held, released)
             VALUES ($1, $2, $3, $4, $5, $6, $7, $8)`,
            [
              child.id,
              qcInspectedShares[i],
              qcPassedShares[i],
              qcReworkShares[i],
              qcReworkedShares[i],
              qcRejectedShares[i],
              qcHeldShares[i],
              qcReleasedShares[i],
            ],
          );
        }
      }

      if (qb) {
        await client.query(
          `UPDATE public.bundle_quality_balances
           SET inspected = 0, passed = 0, rework = 0, reworked = 0, rejected = 0, held = 0, released = 0
           WHERE bundle_id = $1`,
          [parent.id],
        );
      }

      await this.audit.record(
        {
          organizationId: user.organizationId,
          factoryId: parent.factory_id,
          actorId: user.id,
          actorEmployeeId: user.employeeId,
          actorName: user.name,
          actorRole: user.role,
          action: 'BUNDLE_SPLIT',
          entityType: 'bundle',
          entityId: parent.id,
          newValues: { operationId: op.id, parentBundleId: parent.id, childBundleIds: childIds, quantities: input.quantities },
        },
        client,
      );

      return {
        idempotent: false,
        operationId: op.id,
        parentBundleId: parent.id,
        conservedQuantity: totalSplit,
        childBundleIds: childIds,
        quantities: input.quantities,
      };
    });
  }

  /** Multi-parent immutable bundle merge with idempotency, compatibility checks, and balance conservation. */
  async mergeBundlesLineage(user: AuthenticatedUser, input: MergeBundlesInput) {
    if (!['factory-manager', 'supervisor'].includes(user.role)) {
      throw new ForbiddenException('Only Factory Manager or Supervisor can merge bundles');
    }
    if (new Set(input.bundleIds).size !== input.bundleIds.length) {
      throw new BadRequestException('Duplicate bundle IDs are not permitted in a merge');
    }
    const reqId = input.requestId ?? randomUUID();
    const sortedIds = [...input.bundleIds].sort();

    return this.db.withTransaction(async (client) => {
      const { rows: [existingOp] } = await client.query<{ id: string; total_output_quantity: number }>(
        `SELECT id, total_output_quantity FROM public.bundle_lineage_operations
         WHERE actor_id = $1 AND request_id = $2`,
        [user.id, reqId],
      );
      if (existingOp) {
        const { rows: [edge] } = await client.query<{ child_bundle_id: string }>(
          `SELECT child_bundle_id FROM public.bundle_lineage WHERE operation_id = $1 LIMIT 1`,
          [existingOp.id],
        );
        return {
          idempotent: true,
          operationId: existingOp.id,
          mergedBundleId: edge?.child_bundle_id ?? null,
          sourceBundleIds: input.bundleIds,
          totalQuantity: existingOp.total_output_quantity,
        };
      }

      const { rows } = await client.query<{
        id: string;
        job_id: string;
        factory_id: string;
        size: string;
        color: string;
        quantity: number;
        status: string;
      }>(
        `SELECT b.id, b.job_id, j.factory_id, b.size, b.color, b.quantity, b.status
         FROM public.bundles b
         JOIN public.jobs j ON j.id = b.job_id
         JOIN public.factories f ON f.id = j.factory_id
         WHERE ${factoryScope} AND b.id = ANY($4::uuid[])
         ORDER BY b.id ASC
         FOR UPDATE OF b`,
        [...jobScopeParams(user), sortedIds],
      );
      if (rows.length !== sortedIds.length) {
        throw new NotFoundException('One or more bundles were not found in your authorized scope');
      }
      if (rows.some((r) => r.status !== 'active')) {
        throw new ConflictException('All source bundles must be active to merge');
      }
      const first = rows[0];
      const compatible = rows.every(
        (r) => r.job_id === first.job_id && r.factory_id === first.factory_id && r.size === first.size && r.color === first.color,
      );
      if (!compatible) {
        throw new ConflictException('Bundles are incompatible for merge (factory, job, size, or color mismatch)');
      }

      const { rows: [locks] } = await client.query<{ cartons: string; open_rework: string }>(
        `SELECT
           (SELECT COUNT(*) FROM public.bundle_cartons WHERE bundle_id = ANY($1::uuid[]))::text AS cartons,
           COALESCE((SELECT SUM(rework - reworked) FROM public.bundle_quality_balances WHERE bundle_id = ANY($1::uuid[])), 0)::text AS open_rework`,
        [sortedIds],
      );
      if (Number(locks?.cartons ?? 0) > 0 || Number(locks?.open_rework ?? 0) > 0) {
        throw new ConflictException('Cannot merge bundles with packed cartons or open rework balances');
      }

      // Verify identical completed route progress steps across source bundles
      const { rows: progSets } = await client.query<{ bundle_id: string; steps: string }>(
        `SELECT b.id AS bundle_id,
                COALESCE(
                  string_agg(
                    brp.step_id::text || ':' || CASE WHEN brp.completed_at IS NOT NULL THEN 'done' ELSE 'open' END,
                    ',' ORDER BY jrs.ordinal, brp.step_id
                  ) FILTER (WHERE brp.step_id IS NOT NULL),
                  ''
                ) AS steps
         FROM public.bundles b
         LEFT JOIN public.bundle_route_progress brp ON brp.bundle_id = b.id
         LEFT JOIN public.job_route_steps jrs ON jrs.id = brp.step_id
         WHERE b.id = ANY($1::uuid[])
         GROUP BY b.id`,
        [sortedIds],
      );
      const baseSteps = progSets[0]?.steps ?? '';
      if (progSets.some((p) => p.steps !== baseSteps)) {
        throw new ConflictException('Cannot merge bundles at different route progress stages');
      }

      const totalQty = rows.reduce((s, r) => s + r.quantity, 0);
      await client.query(
        `UPDATE public.bundles SET status = 'retired_merged', retired_at = NOW(), retired_by = $2 WHERE id = ANY($1::uuid[])`,
        [sortedIds, user.id],
      );

      const { rows: [merged] } = await client.query<{ id: string }>(
        `INSERT INTO public.bundles (job_id, request_id, size, color, quantity, status, created_by)
         VALUES ($1, $2, $3, $4, $5, 'active', $6)
         RETURNING id`,
        [first.job_id, randomUUID(), first.size, first.color, totalQty, user.id],
      );

      const { rows: [op] } = await client.query<{ id: string }>(
        `INSERT INTO public.bundle_lineage_operations (
           factory_id, job_id, operation_type, request_id, actor_id, total_input_quantity, total_output_quantity
         ) VALUES ($1, $2, 'merge', $3, $4, $5, $5)
         RETURNING id`,
        [first.factory_id, first.job_id, reqId, user.id, totalQty],
      );

      for (const r of rows) {
        await client.query(
          `INSERT INTO public.bundle_lineage (operation_id, parent_bundle_id, child_bundle_id, moved_quantity)
           VALUES ($1, $2, $3, $4)`,
          [op.id, r.id, merged.id, r.quantity],
        );
      }

      const { rows: mergedStages } = await client.query<{ step_id: string; actor_id: string; qty: string }>(
        `SELECT step_id, MAX(actor_id::text)::uuid AS actor_id, SUM(quantity)::text AS qty
         FROM public.bundle_stage_events WHERE bundle_id = ANY($1::uuid[]) GROUP BY step_id`,
        [sortedIds],
      );
      for (const ms of mergedStages) {
        if (Number(ms.qty) > 0) {
          await client.query(
            `INSERT INTO public.bundle_stage_events (bundle_id, step_id, actor_id, request_id, quantity)
             VALUES ($1, $2, $3, $4, $5)`,
            [merged.id, ms.step_id, ms.actor_id, randomUUID(), Number(ms.qty)],
          );
        }
      }

      const { rows: mergedCuts } = await client.query<{
        assignment_id: string;
        actor_id: string;
        producing_line_id: string;
        shift_type: string;
        qty: string;
      }>(
        `SELECT assignment_id, MAX(actor_id::text)::uuid AS actor_id, producing_line_id, shift_type, SUM(quantity)::text AS qty
         FROM public.cutting_output_events WHERE bundle_id = ANY($1::uuid[])
         GROUP BY assignment_id, producing_line_id, shift_type`,
        [sortedIds],
      );
      for (const mc of mergedCuts) {
        if (Number(mc.qty) > 0) {
          await client.query(
            `INSERT INTO public.cutting_output_events (bundle_id, assignment_id, actor_id, producing_line_id, shift_type, request_id, quantity)
             VALUES ($1, $2, $3, $4, $5, $6, $7)`,
            [merged.id, mc.assignment_id, mc.actor_id, mc.producing_line_id, mc.shift_type, randomUUID(), Number(mc.qty)],
          );
        }
      }

      const { rows: mergedHandovers } = await client.query<{
        location_id: string;
        destination_line_id: string | null;
        direction: string;
        sender_id: string;
        receiver_id: string;
        qty: string;
      }>(
        `SELECT location_id, destination_line_id, direction, sender_id, receiver_id, SUM(quantity)::text AS qty
         FROM public.cut_stock_handovers
         WHERE bundle_id = ANY($1::uuid[]) AND status = 'received'
         GROUP BY location_id, destination_line_id, direction, sender_id, receiver_id`,
        [sortedIds],
      );
      for (const mh of mergedHandovers) {
        if (Number(mh.qty) > 0) {
          await client.query(
            `INSERT INTO public.cut_stock_handovers (
               bundle_id, location_id, destination_line_id, direction, quantity,
               status, sender_id, request_id, receiver_id, received_quantity, decided_at
             ) VALUES ($1, $2, $3, $4, $5, 'received', $6, $7, $8, $5, NOW())`,
            [merged.id, mh.location_id, mh.destination_line_id, mh.direction, Number(mh.qty), mh.sender_id, randomUUID(), mh.receiver_id],
          );
        }
      }

      const { rows: parentLots } = await client.query<{
        material_movement_id: string;
        cutting_output_event_id: string | null;
        fabric_lot_code: string;
        roll_code: string | null;
        allocated_quantity: string;
        measurement_unit: string;
      }>(
        `SELECT material_movement_id,
                MAX(cutting_output_event_id::text)::uuid AS cutting_output_event_id,
                fabric_lot_code,
                MAX(roll_code) AS roll_code,
                SUM(allocated_quantity)::text AS allocated_quantity,
                MAX(measurement_unit) AS measurement_unit
         FROM public.bundle_fabric_lots
         WHERE bundle_id = ANY($1::uuid[])
         GROUP BY material_movement_id, fabric_lot_code`,
        [sortedIds],
      );
      for (const pl of parentLots) {
        await client.query(
          `INSERT INTO public.bundle_fabric_lots (
             factory_id, bundle_id, material_movement_id, cutting_output_event_id,
             fabric_lot_code, roll_code, allocated_quantity, measurement_unit, recorded_by, request_id
           ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)`,
          [
            first.factory_id,
            merged.id,
            pl.material_movement_id,
            pl.cutting_output_event_id,
            pl.fabric_lot_code,
            pl.roll_code,
            Number(pl.allocated_quantity),
            pl.measurement_unit,
            user.id,
            randomUUID(),
          ],
        );
      }

      const { rows: [summedQb] } = await client.query<{
        inspected: string;
        passed: string;
        rework: string;
        reworked: string;
        rejected: string;
        held: string;
        released: string;
      }>(
        `SELECT COALESCE(SUM(inspected), 0)::text AS inspected, COALESCE(SUM(passed), 0)::text AS passed,
                COALESCE(SUM(rework), 0)::text AS rework, COALESCE(SUM(reworked), 0)::text AS reworked,
                COALESCE(SUM(rejected), 0)::text AS rejected, COALESCE(SUM(held), 0)::text AS held,
                COALESCE(SUM(released), 0)::text AS released
         FROM public.bundle_quality_balances WHERE bundle_id = ANY($1::uuid[])`,
        [sortedIds],
      );
      if (Number(summedQb?.inspected ?? 0) > 0 || Number(summedQb?.released ?? 0) > 0) {
        await client.query(
          `INSERT INTO public.bundle_quality_balances (bundle_id, inspected, passed, rework, reworked, rejected, held, released)
           VALUES ($1, $2, $3, $4, $5, $6, $7, $8)`,
          [
            merged.id,
            Number(summedQb.inspected),
            Number(summedQb.passed),
            Number(summedQb.rework),
            Number(summedQb.reworked),
            Number(summedQb.rejected),
            Number(summedQb.held),
            Number(summedQb.released),
          ],
        );
        await client.query(
          `UPDATE public.bundle_quality_balances
           SET inspected = 0, passed = 0, rework = 0, reworked = 0, rejected = 0, held = 0, released = 0
           WHERE bundle_id = ANY($1::uuid[])`,
          [sortedIds],
        );
      }

      await this.audit.record(
        {
          organizationId: user.organizationId,
          factoryId: first.factory_id,
          actorId: user.id,
          actorEmployeeId: user.employeeId,
          actorName: user.name,
          actorRole: user.role,
          action: 'BUNDLE_MERGED',
          entityType: 'bundle',
          entityId: merged.id,
          newValues: { operationId: op.id, sourceBundleIds: sortedIds, totalQuantity: totalQty },
        },
        client,
      );

      return { idempotent: false, operationId: op.id, mergedBundleId: merged.id, sourceBundleIds: sortedIds, totalQuantity: totalQty };
    });
  }

  async getBundleLineage(user: AuthenticatedUser, bundleId: string) {
    const { rows: [bundle] } = await this.db.query<{ id: string; barcode: string; status: string; quantity: number }>(
      `SELECT b.id, b.barcode, COALESCE(b.status, 'active') AS status, b.quantity
       FROM public.bundles b
       JOIN public.jobs j ON j.id = b.job_id
       JOIN public.factories f ON f.id = j.factory_id
       WHERE ${factoryScope} AND b.id = $4`,
      [...jobScopeParams(user), bundleId],
    );
    if (!bundle) throw new NotFoundException('Bundle not found');

    const [parents, children] = await Promise.all([
      this.db.query(
        `SELECT bl.parent_bundle_id AS "bundleId", pb.barcode, bl.moved_quantity AS "movedQuantity",
                o.operation_type AS "operationType", o.created_at::text AS "occurredAt"
         FROM public.bundle_lineage bl
         JOIN public.bundle_lineage_operations o ON o.id = bl.operation_id
         JOIN public.bundles pb ON pb.id = bl.parent_bundle_id
         WHERE bl.child_bundle_id = $1`,
        [bundleId],
      ),
      this.db.query(
        `SELECT bl.child_bundle_id AS "bundleId", cb.barcode, cb.status, cb.quantity, bl.moved_quantity AS "movedQuantity",
                o.operation_type AS "operationType", o.created_at::text AS "occurredAt"
         FROM public.bundle_lineage bl
         JOIN public.bundle_lineage_operations o ON o.id = bl.operation_id
         JOIN public.bundles cb ON cb.id = bl.child_bundle_id
         WHERE bl.parent_bundle_id = $1`,
        [bundleId],
      ),
    ]);
    return { bundle, parents: parents.rows, children: children.rows };
  }

  async upsertMachineSchedule(user: AuthenticatedUser, input: MachineScheduleInput) {
    if (!['md', 'factory-manager', 'supervisor'].includes(user.role)) {
      throw new ForbiddenException('Only management or supervisor can configure machine service schedules');
    }
    return this.db.withTransaction(async (client) => {
      const { rows: [fac] } = await client.query<{ id: string }>(
        `SELECT f.id FROM public.factories f WHERE ${factoryScope} AND f.id = $4`,
        [...jobScopeParams(user), input.factoryId],
      );
      if (!fac) throw new ForbiddenException('Factory is outside your authorized scope');

      const { rows: [sched] } = await client.query(
        `INSERT INTO public.machine_service_schedules (
           factory_id, line_id, machine_code, service_interval_days, next_service_due_at,
           maintenance_status, responsible_profile_id, updated_at
         ) VALUES ($1, $2, $3, $4, $5::timestamptz, $6, $7, NOW())
         ON CONFLICT (factory_id, machine_code) DO UPDATE SET
           line_id = EXCLUDED.line_id,
           service_interval_days = EXCLUDED.service_interval_days,
           next_service_due_at = EXCLUDED.next_service_due_at,
           maintenance_status = EXCLUDED.maintenance_status,
           responsible_profile_id = EXCLUDED.responsible_profile_id,
           updated_at = NOW()
         RETURNING id, factory_id AS "factoryId", line_id AS "lineId", machine_code AS "machineCode",
                   service_interval_days AS "serviceIntervalDays", next_service_due_at::text AS "nextServiceDueAt",
                   maintenance_status AS "maintenanceStatus"`,
        [
          input.factoryId,
          input.lineId,
          input.machineCode.trim().toUpperCase(),
          input.serviceIntervalDays,
          input.nextServiceDueAt,
          input.maintenanceStatus ?? 'operational',
          input.responsibleProfileId ?? null,
        ],
      );
      return sched;
    });
  }

  async recordMachineService(user: AuthenticatedUser, input: MachineServiceLogInput) {
    if (!['md', 'factory-manager', 'supervisor'].includes(user.role)) {
      throw new ForbiddenException('Only management or supervisor can log machine maintenance');
    }
    if (input.confirmedBy && input.confirmedBy === user.id) {
      throw new BadRequestException('Readiness confirmation must be performed by a second authorized user');
    }
    return this.db.withTransaction(async (client) => {
      const { rows: [sched] } = await client.query<{
        id: string;
        factory_id: string;
        machine_code: string;
        service_interval_days: number;
      }>(
        `SELECT ms.id, ms.factory_id, ms.machine_code, ms.service_interval_days
         FROM public.machine_service_schedules ms
         JOIN public.factories f ON f.id = ms.factory_id
         WHERE ${factoryScope} AND ms.id = $4 FOR UPDATE OF ms`,
        [...jobScopeParams(user), input.scheduleId],
      );
      if (!sched) throw new NotFoundException('Machine schedule not found');

      const { rows: [log] } = await client.query(
        `INSERT INTO public.machine_service_logs (
           schedule_id, factory_id, machine_code, service_type, performed_by, confirmed_by, notes
         ) VALUES ($1, $2, $3, $4, $5, $6, $7)
         RETURNING id, schedule_id AS "scheduleId", machine_code AS "machineCode",
                   service_type AS "serviceType", serviced_at::text AS "servicedAt"`,
        [sched.id, sched.factory_id, sched.machine_code, input.serviceType, user.id, input.confirmedBy ?? null, input.notes?.trim() ?? null],
      );

      await client.query(
        `UPDATE public.machine_service_schedules
         SET last_serviced_at = NOW(),
             next_service_due_at = COALESCE($2::timestamptz, NOW() + make_interval(days => service_interval_days)),
             maintenance_status = 'operational',
             readiness_confirmed_by = $3::uuid,
             readiness_confirmed_at = CASE WHEN $3::uuid IS NOT NULL THEN NOW() ELSE readiness_confirmed_at END,
             updated_at = NOW()
         WHERE id = $1`,
        [sched.id, input.nextServiceDueAt ?? null, input.confirmedBy ?? null],
      );
      return log;
    });
  }

  async confirmMachineReadiness(user: AuthenticatedUser, scheduleId: string) {
    if (!['md', 'factory-manager', 'supervisor'].includes(user.role)) {
      throw new ForbiddenException('Only management or supervisor can confirm machine readiness');
    }
    return this.db.withTransaction(async (client) => {
      const { rows: [sched] } = await client.query(
        `UPDATE public.machine_service_schedules ms
         SET maintenance_status = 'operational',
             readiness_confirmed_by = $4,
             readiness_confirmed_at = NOW(),
             updated_at = NOW()
         FROM public.factories f
         WHERE ${factoryScope} AND ms.factory_id = f.id AND ms.id = $5
         RETURNING ms.id, ms.machine_code AS "machineCode", ms.maintenance_status AS "maintenanceStatus",
                   ms.readiness_confirmed_at::text AS "readinessConfirmedAt"`,
        [...jobScopeParams(user), user.id, scheduleId],
      );
      if (!sched) throw new NotFoundException('Machine schedule not found');
      return sched;
    });
  }

  async allocateFabricLot(user: AuthenticatedUser, input: FabricLotAllocateInput) {
    if (!['store-dispatch', 'factory-manager', 'supervisor'].includes(user.role)) {
      throw new ForbiddenException('Only Store Dispatch, Supervisor, or Factory Manager can allocate fabric lots');
    }
    return this.db.withTransaction(async (client) => {
      const { rows: [fac] } = await client.query<{ id: string }>(
        `SELECT f.id FROM public.factories f WHERE ${factoryScope} AND f.id = $4`,
        [...jobScopeParams(user), input.factoryId],
      );
      if (!fac) throw new ForbiddenException('Factory is outside your authorized scope');

      const normalizedUnit = input.measurementUnit.trim().toLowerCase();
      const { rows: [existing] } = await client.query<{
        id: string;
        factoryId: string;
        bundleId: string;
        materialMovementId: string;
        fabricLotCode: string;
        allocatedQuantity: number;
        measurementUnit: string;
      }>(
        `SELECT id, factory_id AS "factoryId", bundle_id AS "bundleId", material_movement_id AS "materialMovementId",
                fabric_lot_code AS "fabricLotCode", allocated_quantity::float8 AS "allocatedQuantity",
                measurement_unit AS "measurementUnit"
         FROM public.bundle_fabric_lots WHERE recorded_by = $1 AND request_id = $2`,
        [user.id, input.requestId],
      );
      if (existing) {
        if (
          existing.factoryId.toLowerCase() !== input.factoryId.toLowerCase() ||
          existing.bundleId.toLowerCase() !== input.bundleId.toLowerCase() ||
          existing.materialMovementId.toLowerCase() !== input.materialMovementId.toLowerCase() ||
          existing.allocatedQuantity !== input.allocatedQuantity ||
          existing.measurementUnit.trim().toLowerCase() !== normalizedUnit
        ) {
          throw new ConflictException('Request ID already refers to a different fabric lot allocation');
        }
        return existing;
      }

      const { rows: [mov] } = await client.query<{ quantity: string; baseUnit: string; movement: string }>(
        `SELECT m.quantity::text, rm.base_unit AS "baseUnit", m.movement
         FROM public.raw_material_movements m
         JOIN public.raw_materials rm ON rm.id = m.material_id
         JOIN public.storage_locations sl ON sl.id = m.location_id
         WHERE m.id = $1 AND sl.factory_id = $2
         FOR UPDATE OF m`,
        [input.materialMovementId, input.factoryId],
      );
      if (!mov || mov.movement !== 'issue') {
        throw new BadRequestException('Fabric lot allocation requires an active issue movement in this factory');
      }

      let convertedBaseQty: number;
      let newMicroBase: bigint;
      try {
        // Source quantity storage (`bundle_fabric_lots.allocated_quantity`) is numeric(14,3); enforce max 3 decimals before 6-decimal base conversion.
        assertMaxDecimalPrecision(input.allocatedQuantity, 3, 'Allocated quantity');
        newMicroBase = toMicroBaseUnits(input.allocatedQuantity, normalizedUnit, mov.baseUnit);
        convertedBaseQty = convertToBaseUnit(input.allocatedQuantity, normalizedUnit, mov.baseUnit, 6);
      } catch (err) {
        throw new BadRequestException(err instanceof Error ? err.message : 'Incompatible measurement unit');
      }

      const { rows: [bundleOk] } = await client.query<{ id: string }>(
        `SELECT b.id FROM public.bundles b JOIN public.jobs j ON j.id = b.job_id
         WHERE b.id = $1 AND j.factory_id = $2 AND b.status = 'active'`,
        [input.bundleId, input.factoryId],
      );
      if (!bundleOk) {
        throw new NotFoundException('Active bundle not found in this factory');
      }

      const { rows: existingAllocs } = await client.query<{ allocatedQuantity: string; measurementUnit: string }>(
        `SELECT bfl.allocated_quantity::text AS "allocatedQuantity", bfl.measurement_unit AS "measurementUnit"
         FROM public.bundle_fabric_lots bfl
         JOIN public.bundles b ON b.id = bfl.bundle_id
         WHERE bfl.material_movement_id = $1 AND b.status = 'active'`,
        [input.materialMovementId],
      );
      const alreadyAllocatedMicro = existingAllocs.reduce(
        (sum, a) => sum + toMicroBaseUnits(Number(a.allocatedQuantity), a.measurementUnit, mov.baseUnit),
        0n,
      );
      const issuedMicro = toMicroBaseUnits(Number(mov.quantity), mov.baseUnit, mov.baseUnit);
      if (alreadyAllocatedMicro + newMicroBase > issuedMicro) {
        throw new ConflictException('Fabric lot allocation exceeds available issued material balance');
      }

      const { rows: [created] } = await client.query(
        `INSERT INTO public.bundle_fabric_lots (
           factory_id, bundle_id, material_movement_id, cutting_output_event_id,
           fabric_lot_code, roll_code, allocated_quantity, measurement_unit, recorded_by, request_id
         ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)
         RETURNING id, factory_id AS "factoryId", bundle_id AS "bundleId", material_movement_id AS "materialMovementId",
                   fabric_lot_code AS "fabricLotCode", roll_code AS "rollCode",
                   allocated_quantity::float8 AS "allocatedQuantity", measurement_unit AS "measurementUnit",
                   recorded_at::text AS "recordedAt"`,
        [
          input.factoryId,
          input.bundleId,
          input.materialMovementId,
          input.cuttingOutputEventId ?? null,
          input.fabricLotCode.trim(),
          input.rollCode?.trim() ?? null,
          input.allocatedQuantity,
          normalizedUnit,
          user.id,
          input.requestId,
        ],
      );
      const responseRow = { ...created, convertedBaseQuantity: convertedBaseQty, baseUnit: mov.baseUnit };
      await this.audit.record(
        {
          organizationId: user.organizationId,
          factoryId: input.factoryId,
          actorId: user.id,
          actorEmployeeId: user.employeeId,
          actorName: user.name,
          actorRole: user.role,
          action: 'FABRIC_LOT_ALLOCATED',
          entityType: 'bundle',
          entityId: input.bundleId,
          newValues: responseRow,
        },
        client,
      );
      return responseRow;
    });
  }

  async traceFabricLot(user: AuthenticatedUser, factoryId: string, lotCode?: string) {
    const { rows } = await this.db.query(
      `SELECT bfl.id, bfl.fabric_lot_code AS "fabricLotCode", bfl.roll_code AS "rollCode",
              bfl.allocated_quantity::float8 AS "allocatedQuantity", bfl.measurement_unit AS "measurementUnit",
              rm.sku AS "materialSku", rm.name AS "materialName",
              b.id AS "bundleId", b.barcode AS "bundleCode", COALESCE(b.status, 'active') AS "bundleStatus",
              j.job_code AS "jobCode",
              bc.barcode AS "cartonBarcode",
              sm.gate_pass::text AS "gatePass"
       FROM public.bundle_fabric_lots bfl
       JOIN public.factories f ON f.id = bfl.factory_id
       JOIN public.raw_material_movements rmm ON rmm.id = bfl.material_movement_id
       JOIN public.raw_materials rm ON rm.id = rmm.material_id
       JOIN public.bundles b ON b.id = bfl.bundle_id
       JOIN public.jobs j ON j.id = b.job_id
       LEFT JOIN public.bundle_cartons bc ON bc.bundle_id = b.id
       LEFT JOIN public.shipment_manifest_cartons smc ON smc.carton_id = bc.id
       LEFT JOIN public.shipment_manifests sm ON sm.id = smc.manifest_id
       WHERE ${factoryScope} AND f.id = $4 AND ($5::text IS NULL OR bfl.fabric_lot_code = $5)
       ORDER BY bfl.recorded_at DESC
       LIMIT 200`,
      [...jobScopeParams(user), factoryId, lotCode?.trim() || null],
    );
    return { factoryId, lotCode: lotCode ?? null, traces: rows };
  }

  async listBuyerPackingRules(user: AuthenticatedUser, factoryId: string) {
    const { rows } = await this.db.query(
      `SELECT r.id, r.factory_id AS "factoryId", r.buyer_id AS "buyerId", b.name AS "buyerName",
              r.style_id AS "styleId", gs.name AS "styleName",
              r.max_pieces_per_carton AS "maxPiecesPerCarton",
              r.allow_mixed_sizes AS "allowMixedSizes", r.allow_mixed_colors AS "allowMixedColors",
              r.size_assortment AS "sizeAssortment", r.color_assortment AS "colorAssortment",
              r.max_carton_weight_grams AS "maxCartonWeightGrams", r.garment_unit_weight_grams AS "garmentUnitWeightGrams",
              r.specification_notes AS "specificationNotes"
       FROM public.buyer_packing_rules r
       JOIN public.factories f ON f.id = r.factory_id
       JOIN public.buyers b ON b.id = r.buyer_id
       LEFT JOIN public.garment_styles gs ON gs.id = r.style_id
       WHERE ${factoryScope} AND f.id = $4 AND r.is_active = true
       ORDER BY b.name ASC`,
      [...jobScopeParams(user), factoryId],
    );
    return { factoryId, rules: rows };
  }

  async upsertBuyerPackingRule(user: AuthenticatedUser, input: BuyerPackingRuleInput) {
    if (!['md', 'factory-manager'].includes(user.role)) {
      throw new ForbiddenException('Only MD or Factory Manager can manage buyer packing specifications');
    }
    return this.db.withTransaction(async (client) => {
      const { rows: [fac] } = await client.query<{ id: string }>(
        `SELECT f.id FROM public.factories f WHERE ${factoryScope} AND f.id = $4`,
        [...jobScopeParams(user), input.factoryId],
      );
      if (!fac) throw new ForbiddenException('Factory is outside your authorized scope');

      await client.query(
        `UPDATE public.buyer_packing_rules
         SET is_active = false, updated_at = NOW()
         WHERE factory_id = $1 AND buyer_id = $2
           AND ((style_id IS NULL AND $3::uuid IS NULL) OR style_id = $3::uuid)
           AND is_active = true`,
        [input.factoryId, input.buyerId, input.styleId ?? null],
      );

      const { rows: [rule] } = await client.query(
        `INSERT INTO public.buyer_packing_rules (
           factory_id, buyer_id, style_id, max_pieces_per_carton, allow_mixed_sizes, allow_mixed_colors,
           size_assortment, color_assortment, max_carton_weight_grams, garment_unit_weight_grams,
           specification_notes, created_by
         ) VALUES ($1, $2, $3, $4, $5, $6, $7::jsonb, $8::jsonb, $9, $10, $11, $12)
         RETURNING id, factory_id AS "factoryId", buyer_id AS "buyerId", style_id AS "styleId",
                   max_pieces_per_carton AS "maxPiecesPerCarton", allow_mixed_sizes AS "allowMixedSizes",
                   allow_mixed_colors AS "allowMixedColors", max_carton_weight_grams AS "maxCartonWeightGrams",
                   garment_unit_weight_grams AS "garmentUnitWeightGrams"`,
        [
          input.factoryId,
          input.buyerId,
          input.styleId ?? null,
          input.maxPiecesPerCarton,
          input.allowMixedSizes,
          input.allowMixedColors,
          input.sizeAssortment ? JSON.stringify(input.sizeAssortment) : null,
          input.colorAssortment ? JSON.stringify(input.colorAssortment) : null,
          input.maxCartonWeightGrams ?? null,
          input.garmentUnitWeightGrams ?? null,
          input.specificationNotes?.trim() ?? null,
          user.id,
        ],
      );
      return rule;
    });
  }

  async getDailyDigest(user: AuthenticatedUser, factoryId?: string) {
    if (!['md', 'factory-manager', 'supervisor'].includes(user.role)) {
      throw new ForbiddenException('Daily digest is restricted to MD, Factory Manager, and Supervisor');
    }
    const targetFactory =
      factoryId ?? (user.role === 'md' ? null : (user.primaryFactoryId ?? user.assignedFactoryIds[0] ?? null));
    const { rows: [stats] } = await this.db.query<{
      activeJobs: string;
      completedJobs: string;
      overdueJobs: string;
      inspected: string;
      passed: string;
      rework: string;
      rejected: string;
      held?: string;
      released?: string;
      packed: string;
      dispatched: string;
      openIssues: string;
    }>(
      `SELECT
         COUNT(DISTINCT j.id) FILTER (WHERE j.status = 'active')::text AS "activeJobs",
         COUNT(DISTINCT j.id) FILTER (WHERE j.status = 'completed')::text AS "completedJobs",
         COUNT(DISTINCT j.id) FILTER (WHERE j.status = 'active' AND j.target_date < CURRENT_DATE)::text AS "overdueJobs",
         COALESCE(SUM(qb.inspected), 0)::text AS inspected,
         COALESCE(SUM(qb.passed), 0)::text AS passed,
         COALESCE(SUM(qb.rework), 0)::text AS rework,
         COALESCE(SUM(qb.rejected), 0)::text AS rejected,
         COALESCE(SUM(qb.held), 0)::text AS held,
         COALESCE(SUM(qb.released), 0)::text AS released,
         COALESCE((SELECT SUM(c.quantity) FROM public.bundle_cartons c
                   JOIN public.bundles b2 ON b2.id = c.bundle_id AND b2.status = 'active'
                   JOIN public.jobs j2 ON j2.id = b2.job_id
                   JOIN public.factories f ON f.id = j2.factory_id
                   WHERE ${factoryScope} AND ($4::uuid IS NULL OR j2.factory_id = $4)), 0)::text AS packed,
         COALESCE((SELECT SUM(c.quantity) FROM public.bundle_cartons c
                   JOIN public.carton_dispatch d ON d.carton_id = c.id AND d.dispatched_at IS NOT NULL
                   JOIN public.bundles b2 ON b2.id = c.bundle_id AND b2.status = 'active'
                   JOIN public.jobs j2 ON j2.id = b2.job_id
                   JOIN public.factories f ON f.id = j2.factory_id
                   WHERE ${factoryScope} AND ($4::uuid IS NULL OR j2.factory_id = $4)), 0)::text AS dispatched,
         COALESCE((SELECT COUNT(*) FROM public.production_issues pi
                   JOIN public.factories f ON f.id = pi.factory_id
                   WHERE ${factoryScope} AND pi.status != 'resolved' AND ($4::uuid IS NULL OR pi.factory_id = $4)), 0)::text AS "openIssues"
       FROM public.jobs j
       JOIN public.factories f ON f.id = j.factory_id
       LEFT JOIN public.bundles b ON b.job_id = j.id AND b.status = 'active'
       LEFT JOIN public.bundle_quality_balances qb ON qb.bundle_id = b.id
       WHERE ${factoryScope} AND ($4::uuid IS NULL OR f.id = $4)`,
      [...jobScopeParams(user), targetFactory],
    );

    return {
      reportDate: new Date().toISOString().slice(0, 10),
      scope: user.role === 'md' && !factoryId ? 'assigned_factories' : 'factory',
      factoryId: targetFactory,
      activeJobs: Number(stats?.activeJobs ?? 0),
      completedJobs: Number(stats?.completedJobs ?? 0),
      overdueJobs: Number(stats?.overdueJobs ?? 0),
      qc: {
        inspected: Number(stats?.inspected ?? 0),
        passed: Number(stats?.passed ?? 0),
        rework: Number(stats?.rework ?? 0),
        rejected: Number(stats?.rejected ?? 0),
        held: Number(stats?.held ?? 0),
        released: Number(stats?.released ?? 0),
      },
      packed: Number(stats?.packed ?? 0),
      dispatched: Number(stats?.dispatched ?? 0),
      openIssues: Number(stats?.openIssues ?? 0),
    };
  }
}

@ApiTags('Enterprise Optimization')
@ApiBearerAuth()
@Controller()
@UseGuards(FactoryScopeGuard)
export class Phase11OptimizationController {
  constructor(private readonly p11: Phase11OptimizationService) {}

  @Post('bundles/:id/split')
  @RequirePermissions('CAN_MANAGE_WORKFLOW')
  split(@CurrentUser() user: AuthenticatedUser, @Param('id', ParseUUIDPipe) id: string, @Body() body: SplitBundleInput) {
    return this.p11.splitBundle(user, id, body);
  }

  @Post('bundles/:id/split-lineage')
  @RequirePermissions('CAN_MANAGE_WORKFLOW')
  splitLineage(@CurrentUser() user: AuthenticatedUser, @Param('id', ParseUUIDPipe) id: string, @Body() body: SplitBundleInput) {
    return this.p11.splitBundleLineage(user, id, body);
  }

  @Post('bundles/merge')
  @RequirePermissions('CAN_MANAGE_WORKFLOW')
  merge(@CurrentUser() user: AuthenticatedUser, @Body() body: MergeBundlesInput) {
    return this.p11.mergeBundles(user, body);
  }

  @Post('bundles/merge-lineage')
  @RequirePermissions('CAN_MANAGE_WORKFLOW')
  mergeLineage(@CurrentUser() user: AuthenticatedUser, @Body() body: MergeBundlesInput) {
    return this.p11.mergeBundlesLineage(user, body);
  }

  @Get('bundles/:id/lineage')
  @RequirePermissions('CAN_LOOKUP_BARCODE')
  bundleLineage(@CurrentUser() user: AuthenticatedUser, @Param('id', ParseUUIDPipe) id: string) {
    return this.p11.getBundleLineage(user, id);
  }

  @Get('analytics/machines')
  @RequirePermissions('CAN_LOOKUP_BARCODE')
  machines(@CurrentUser() user: AuthenticatedUser, @Query('factoryId', ParseUUIDPipe) factoryId: string) {
    return this.p11.getMachineMaintenance(user, factoryId);
  }

  @Post('analytics/machines/schedules')
  @RequirePermissions('CAN_MANAGE_WORKFLOW')
  upsertMachineSchedule(@CurrentUser() user: AuthenticatedUser, @Body() body: MachineScheduleInput) {
    return this.p11.upsertMachineSchedule(user, body);
  }

  @Post('analytics/machines/service-logs')
  @RequirePermissions('CAN_MANAGE_WORKFLOW')
  recordMachineService(@CurrentUser() user: AuthenticatedUser, @Body() body: MachineServiceLogInput) {
    return this.p11.recordMachineService(user, body);
  }

  @Post('analytics/machines/:scheduleId/confirm-readiness')
  @RequirePermissions('CAN_MANAGE_WORKFLOW')
  confirmMachineReadiness(
    @CurrentUser() user: AuthenticatedUser,
    @Param('scheduleId', ParseUUIDPipe) scheduleId: string,
  ) {
    return this.p11.confirmMachineReadiness(user, scheduleId);
  }

  @Get('analytics/fabric-traceability')
  @RequirePermissions('CAN_LOOKUP_BARCODE')
  fabricTraceability(@CurrentUser() user: AuthenticatedUser, @Query('factoryId', ParseUUIDPipe) factoryId: string) {
    return this.p11.getFabricTraceability(user, factoryId);
  }

  @Post('analytics/fabric-traceability/allocate')
  @RequirePermissions('CAN_MANAGE_INVENTORY')
  allocateFabricLot(@CurrentUser() user: AuthenticatedUser, @Body() body: FabricLotAllocateInput) {
    return this.p11.allocateFabricLot(user, body);
  }

  @Get('analytics/fabric-traceability/lots')
  @RequirePermissions('CAN_LOOKUP_BARCODE')
  traceFabricLot(
    @CurrentUser() user: AuthenticatedUser,
    @Query('factoryId', ParseUUIDPipe) factoryId: string,
    @Query('lotCode') lotCode?: string,
  ) {
    return this.p11.traceFabricLot(user, factoryId, lotCode);
  }

  @Get('packing/rules')
  @RequirePermissions('CAN_LOOKUP_BARCODE')
  listPackingRules(@CurrentUser() user: AuthenticatedUser, @Query('factoryId', ParseUUIDPipe) factoryId: string) {
    return this.p11.listBuyerPackingRules(user, factoryId);
  }

  @Post('packing/rules')
  @RequirePermissions('CAN_MANAGE_JOBS')
  upsertPackingRule(@CurrentUser() user: AuthenticatedUser, @Body() body: BuyerPackingRuleInput) {
    return this.p11.upsertBuyerPackingRule(user, body);
  }

  @Post('packing/optimize-cartons')
  @RequirePermissions('CAN_LOOKUP_BARCODE')
  optimizeCartons(@CurrentUser() user: AuthenticatedUser, @Body() body: OptimizeCartonsInput) {
    return this.p11.optimizeCartons(user, body);
  }

  @Get('analytics/daily-digest')
  @RequirePermissions('CAN_VIEW_EXECUTIVE_REPORTS')
  dailyDigest(@CurrentUser() user: AuthenticatedUser, @Query('factoryId') factoryId?: string) {
    return this.p11.getDailyDigest(user, factoryId);
  }
}
