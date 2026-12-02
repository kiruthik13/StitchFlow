import {
  BadRequestException,
  Body,
  ConflictException,
  Controller,
  ForbiddenException,
  Get,
  Injectable,
  Post,
  Query,
} from '@nestjs/common';
import { ApiBearerAuth, ApiProperty, ApiPropertyOptional, ApiTags } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import { IsInt, IsOptional, IsString, IsUUID, Max, MaxLength, Min, MinLength, Matches } from 'class-validator';
import { CurrentUser, RequirePermissions } from '../../common/decorators/auth.decorators';
import { AuthenticatedUser } from '../../common/types/auth-user.type';
import { DatabaseService } from '../../database/database.service';
import { AuditService } from '../audit/audit.service';
import { FactoryQuery } from '../jobs/jobs.dto';
import { factoryScope, jobScopeParams } from '../jobs/jobs.service';

export class InlineAuditInput {
  @ApiPropertyOptional() @IsOptional() @Matches(/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i, { message: '$property must be a UUID' }) requestId?: string;
  @ApiProperty() @Matches(/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i, { message: '$property must be a UUID' }) factoryId!: string;
  @ApiPropertyOptional() @IsOptional() @Matches(/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i, { message: '$property must be a UUID' }) lineId?: string;
  @ApiPropertyOptional() @IsOptional() @Matches(/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i, { message: '$property must be a UUID' }) bundleId?: string;
  @ApiProperty() @IsString() @MinLength(1) @MaxLength(160) stationName!: string;
  @ApiProperty() @IsString() @MinLength(1) @MaxLength(160) operatorName!: string;
  @ApiProperty() @Type(() => Number) @IsInt() @Min(1) @Max(1000) sampleQty!: number;
  @ApiProperty() @Type(() => Number) @IsInt() @Min(0) @Max(1000) defectQty!: number;
  @ApiPropertyOptional() @IsOptional() @Type(() => Number) @IsInt() @Min(0) @Max(10000) defectOccurrences?: number;
  @ApiPropertyOptional() @IsOptional() @IsString() @MaxLength(500) defectNotes?: string;
}

type InlineAuditCanonicalPayload = {
  factoryId: string;
  lineId: string | null;
  bundleId: string | null;
  stationName: string;
  operatorName: string;
  sampleQty: number;
  defectQty: number;
  defectOccurrences: number;
  defectNotes: string | null;
};

function isMatchingInlineAuditPayload(
  existing: Record<string, unknown>,
  expected: InlineAuditCanonicalPayload,
): boolean {
  const normText = (v: unknown) => String(v ?? '').trim();
  const existingOccurrences = existing.defectOccurrences ?? existing.defectQty;
  return (
    String(existing.factoryId ?? '').toLowerCase() === expected.factoryId.toLowerCase()
    && (existing.lineId ? String(existing.lineId).toLowerCase() : null) === (expected.lineId ? expected.lineId.toLowerCase() : null)
    && (existing.bundleId ? String(existing.bundleId).toLowerCase() : null) === (expected.bundleId ? expected.bundleId.toLowerCase() : null)
    && normText(existing.stationName) === expected.stationName
    && normText(existing.operatorName) === expected.operatorName
    && Number(existing.sampleQty) === expected.sampleQty
    && Number(existing.defectQty) === expected.defectQty
    && Number(existingOccurrences) === expected.defectOccurrences
    && (normText(existing.defectNotes) || null) === (expected.defectNotes || null)
  );
}

@Injectable()
export class InlineQcService {
  constructor(private readonly db: DatabaseService, private readonly audit: AuditService) { }

  async cleanupDuplicates(factoryId: string): Promise<number> {
    const res = await this.db.query(
      `WITH ranked AS (
         SELECT id,
                ROW_NUMBER() OVER (
                  PARTITION BY factory_id,
                               COALESCE(line_id::text, ''),
                               LOWER(TRIM(station_name)),
                               LOWER(TRIM(operator_name)),
                               sample_qty,
                               defect_qty,
                               COALESCE(TRIM(defect_notes), ''),
                               DATE_TRUNC('hour', created_at)
                  ORDER BY created_at DESC, id DESC
                ) AS rn
         FROM public.inline_qc_audits
         WHERE factory_id = $1
       )
       DELETE FROM public.inline_qc_audits a
       USING ranked r
       WHERE a.id = r.id AND r.rn > 1`,
      [factoryId],
    );
    return res.rowCount ?? 0;
  }

  async listAudits(user: AuthenticatedUser, query: FactoryQuery) {
    const { rows } = await this.db.query(
      `SELECT a.id, a.factory_id AS "factoryId", a.line_id AS "lineId", a.bundle_id AS "bundleId",
              a.station_name AS "stationName", a.operator_name AS "operatorName",
              a.sample_qty AS "sampleQty", a.defect_qty AS "defectQty",
              COALESCE(
                (to_jsonb(a)->>'defect_occurrences')::integer,
                CASE
                  WHEN (al.new_values->>'defectOccurrences') ~ '^[0-9]+$'
                  THEN (al.new_values->>'defectOccurrences')::integer
                  ELSE NULL
                END,
                a.defect_qty
              ) AS "defectOccurrences",
              COALESCE(to_jsonb(a)->>'request_id', al.new_values->>'requestId') AS "requestId",
              a.defect_notes AS "defectNotes", a.status,
              COALESCE(p.name, 'Inspector') AS "inspectorName", a.created_at AS "createdAt"
       FROM public.inline_qc_audits a
       JOIN public.factories f ON f.id = a.factory_id
       LEFT JOIN public.bundles b ON b.id = a.bundle_id
       LEFT JOIN public.profiles p ON p.id = a.inspector_id
       LEFT JOIN LATERAL (
         SELECT l.new_values
         FROM public.audit_logs l
         WHERE l.entity_type = 'inline_qc_audit'
           AND l.action = 'INLINE_QC_AUDIT_RECORDED'
           AND l.entity_id = a.id::text
         ORDER BY l.created_at DESC
         LIMIT 1
       ) al ON true
       WHERE ${factoryScope} AND f.id = $4 AND (b.id IS NULL OR b.status = 'active')
       ORDER BY a.created_at DESC LIMIT 100`,
      [...jobScopeParams(user), query.factoryId],
    );
    return rows;
  }

  private async inspectAuditSchemaCapabilities(
    client: { query: (sql: string, params?: unknown[]) => Promise<{ rows: Array<Record<string, unknown>> }> },
  ) {
    const { rows } = await client.query(
      `SELECT
         EXISTS (
           SELECT 1 FROM information_schema.columns
           WHERE table_schema = 'public' AND table_name = 'inline_qc_audits' AND column_name = 'request_id'
         ) AS "hasRequestIdCol",
         EXISTS (
           SELECT 1 FROM information_schema.columns
           WHERE table_schema = 'public' AND table_name = 'inline_qc_audits' AND column_name = 'defect_occurrences'
         ) AS "hasDefectOccurrencesCol",
         EXISTS (
           SELECT 1 FROM pg_indexes
           WHERE schemaname = 'public' AND tablename = 'inline_qc_audits' AND indexname = 'inline_qc_audits_actor_request_uidx'
         ) AS "hasRequestIdUniqueIdx"`,
    );
    const caps = rows[0] ?? {};
    return {
      hasRequestIdCol: Boolean(caps.hasRequestIdCol),
      hasDefectOccurrencesCol: Boolean(caps.hasDefectOccurrencesCol),
      hasRequestIdUniqueIdx: Boolean(caps.hasRequestIdUniqueIdx),
    };
  }

  private async findExistingByRequestId(
    client: { query: <T = Record<string, unknown>>(sql: string, params?: unknown[]) => Promise<{ rows: T[] }> },
    userId: string,
    requestId: string,
    hasRequestIdCol: boolean,
  ): Promise<Record<string, unknown> | null> {
    if (hasRequestIdCol) {
      const { rows: [existing] } = await client.query<Record<string, unknown>>(
        `SELECT a.id, a.factory_id AS "factoryId", a.line_id AS "lineId", a.bundle_id AS "bundleId",
                a.station_name AS "stationName", a.operator_name AS "operatorName",
                a.sample_qty AS "sampleQty", a.defect_qty AS "defectQty",
                COALESCE(
                  (to_jsonb(a)->>'defect_occurrences')::integer,
                  CASE
                    WHEN (al.new_values->>'defectOccurrences') ~ '^[0-9]+$'
                    THEN (al.new_values->>'defectOccurrences')::integer
                    ELSE NULL
                  END,
                  a.defect_qty
                ) AS "defectOccurrences",
                a.request_id::text AS "requestId",
                a.defect_notes AS "defectNotes", a.status, a.created_at AS "createdAt"
         FROM public.inline_qc_audits a
         LEFT JOIN LATERAL (
           SELECT l.new_values
           FROM public.audit_logs l
           WHERE l.entity_type = 'inline_qc_audit'
             AND l.action = 'INLINE_QC_AUDIT_RECORDED'
             AND l.entity_id = a.id::text
           ORDER BY l.created_at DESC
           LIMIT 1
         ) al ON true
         WHERE a.inspector_id = $1 AND a.request_id = $2::uuid
         LIMIT 1`,
        [userId, requestId],
      );
      if (existing) return existing;
    }

    // Dual lookup across audit_logs (cast a.id::text = l.entity_id) preserves idempotency for pre-migration rows
    // even across migration/rollback boundaries when a.request_id was originally absent or null.
    const { rows: [prevAudit] } = await client.query<{
      auditId: string | null;
      factoryId: string | null;
      lineId: string | null;
      bundleId: string | null;
      stationName: string | null;
      operatorName: string | null;
      sampleQty: number | null;
      defectQty: number | null;
      defectOccurrences: number | null;
      defectNotes: string | null;
      status: string | null;
      createdAt: string | null;
      loggedValues: Record<string, unknown> | null;
    }>(
      `SELECT a.id AS "auditId", a.factory_id AS "factoryId", a.line_id AS "lineId", a.bundle_id AS "bundleId",
              a.station_name AS "stationName", a.operator_name AS "operatorName",
              a.sample_qty AS "sampleQty", a.defect_qty AS "defectQty",
              (to_jsonb(a)->>'defect_occurrences')::integer AS "defectOccurrences",
              a.defect_notes AS "defectNotes", a.status, a.created_at AS "createdAt",
              l.new_values AS "loggedValues"
       FROM public.audit_logs l
       LEFT JOIN public.inline_qc_audits a ON a.id::text = l.entity_id
       WHERE l.actor_id = $1
         AND l.action = 'INLINE_QC_AUDIT_RECORDED'
         AND l.entity_type = 'inline_qc_audit'
         AND l.new_values->>'requestId' = $2
       ORDER BY l.created_at DESC
       LIMIT 1`,
      [userId, requestId],
    );
    if (!prevAudit) return null;

    const baseline: Record<string, unknown> = {
      ...(prevAudit.loggedValues ?? {}),
      ...(prevAudit.auditId ? {
        id: prevAudit.auditId,
        factoryId: prevAudit.factoryId,
        lineId: prevAudit.lineId,
        bundleId: prevAudit.bundleId,
        stationName: prevAudit.stationName,
        operatorName: prevAudit.operatorName,
        sampleQty: prevAudit.sampleQty,
        defectQty: prevAudit.defectQty,
        defectNotes: prevAudit.defectNotes,
        status: prevAudit.status,
        createdAt: prevAudit.createdAt,
      } : {}),
    };
    const resolvedOccurrences = prevAudit.defectOccurrences
      ?? (baseline.defectOccurrences !== undefined && baseline.defectOccurrences !== null
        ? Number(baseline.defectOccurrences)
        : Number(baseline.defectQty ?? 0));

    return {
      id: baseline.id,
      factoryId: baseline.factoryId,
      lineId: baseline.lineId ?? null,
      bundleId: baseline.bundleId ?? null,
      stationName: baseline.stationName,
      operatorName: baseline.operatorName,
      sampleQty: baseline.sampleQty,
      defectQty: baseline.defectQty,
      defectOccurrences: resolvedOccurrences,
      requestId,
      defectNotes: baseline.defectNotes ?? null,
      status: baseline.status,
      createdAt: baseline.createdAt,
    };
  }

  async recordAudit(user: AuthenticatedUser, body: InlineAuditInput) {
    if (body.defectQty > body.sampleQty) {
      throw new BadRequestException('Defect quantity cannot exceed sample quantity');
    }
    const defectOccurrences = body.defectOccurrences ?? body.defectQty;
    if (defectOccurrences < body.defectQty) {
      throw new BadRequestException('Defect occurrences cannot be fewer than defective pieces');
    }
    if (body.defectQty === 0 && defectOccurrences > 0) {
      throw new BadRequestException('Defect occurrences must be zero when defect quantity is zero');
    }

    const stationName = body.stationName.trim();
    const operatorName = body.operatorName.trim();
    const defectNotes = body.defectNotes?.trim() || null;
    const requestId = body.requestId?.trim() || null;
    const canonical: InlineAuditCanonicalPayload = {
      factoryId: body.factoryId,
      lineId: body.lineId ?? null,
      bundleId: body.bundleId ?? null,
      stationName,
      operatorName,
      sampleQty: body.sampleQty,
      defectQty: body.defectQty,
      defectOccurrences,
      defectNotes,
    };

    return this.db.withTransaction(async client => {
      const factoryCheck = await client.query(
        `SELECT 1 FROM public.factories f WHERE ${factoryScope} AND f.id = $4`,
        [...jobScopeParams(user), body.factoryId],
      );
      if (!factoryCheck.rowCount) throw new ForbiddenException('Factory is outside your authorized scope');

      if (body.lineId) {
        const lineOk = await client.query(
          `SELECT 1 FROM public.production_lines WHERE id = $1 AND factory_id = $2 AND is_active = true`,
          [body.lineId, body.factoryId],
        );
        if (!lineOk.rowCount) throw new BadRequestException('Production line does not belong to this factory');
      }

      if (body.bundleId) {
        const bundleOk = await client.query(
          `SELECT 1 FROM public.bundles b JOIN public.jobs j ON j.id = b.job_id
           WHERE b.id = $1 AND j.factory_id = $2 AND b.status = 'active'`,
          [body.bundleId, body.factoryId],
        );
        if (!bundleOk.rowCount) throw new BadRequestException('Active bundle does not belong to this factory');
      }

      const needsSchemaCheck = Boolean(requestId || body.defectOccurrences !== undefined);
      const { hasRequestIdCol, hasDefectOccurrencesCol, hasRequestIdUniqueIdx } = needsSchemaCheck
        ? await this.inspectAuditSchemaCapabilities(client)
        : { hasRequestIdCol: false, hasDefectOccurrencesCol: false, hasRequestIdUniqueIdx: false };

      if (requestId) {
        // Serialize concurrent submissions sharing the same inspector + requestId before migration, post-migration, and post-rollback.
        await client.query(`SELECT pg_advisory_xact_lock(hashtext('inline_qc:' || $1 || ':' || $2))`, [user.id, requestId]);

        const existing = await this.findExistingByRequestId(client, user.id, requestId, hasRequestIdCol);
        if (existing) {
          if (!isMatchingInlineAuditPayload(existing, canonical)) {
            throw new ConflictException('Inline QC request ID was already used with a different payload');
          }
          return existing;
        }
      }

      const status = body.defectQty > 0 ? 'alert' : 'pass';
      let row: Record<string, unknown>;

      if (hasRequestIdCol && hasDefectOccurrencesCol) {
        const conflictClause = hasRequestIdUniqueIdx
          ? 'ON CONFLICT (inspector_id, request_id) WHERE request_id IS NOT NULL DO NOTHING'
          : '';
        const { rows: [insertedRow] } = await client.query(
          `INSERT INTO public.inline_qc_audits
             (factory_id, line_id, bundle_id, station_name, operator_name, sample_qty, defect_qty, defect_occurrences, defect_notes, status, inspector_id, request_id)
           VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12::uuid)
           ${conflictClause}
           RETURNING id, factory_id AS "factoryId", line_id AS "lineId", bundle_id AS "bundleId",
                     station_name AS "stationName", operator_name AS "operatorName",
                     sample_qty AS "sampleQty", defect_qty AS "defectQty",
                     defect_occurrences AS "defectOccurrences", request_id AS "requestId",
                     defect_notes AS "defectNotes", status, created_at AS "createdAt"`,
          [
            body.factoryId,
            body.lineId ?? null,
            body.bundleId ?? null,
            stationName,
            operatorName,
            body.sampleQty,
            body.defectQty,
            defectOccurrences,
            defectNotes,
            status,
            user.id,
            requestId,
          ],
        );
        if (!insertedRow && requestId) {
          const concurrentRow = await this.findExistingByRequestId(client, user.id, requestId, true);
          if (!concurrentRow || !isMatchingInlineAuditPayload(concurrentRow, canonical)) {
            throw new ConflictException('Inline QC request ID was already used with a different payload');
          }
          return concurrentRow;
        }
        row = { ...insertedRow, wasInserted: true };
      } else if (requestId) {
        const { rows: [insertedRow] } = await client.query(
          `INSERT INTO public.inline_qc_audits
             (factory_id, line_id, bundle_id, station_name, operator_name, sample_qty, defect_qty, defect_notes, status, inspector_id)
           VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)
           RETURNING id, factory_id AS "factoryId", line_id AS "lineId", bundle_id AS "bundleId",
                     station_name AS "stationName", operator_name AS "operatorName",
                     sample_qty AS "sampleQty", defect_qty AS "defectQty",
                     defect_notes AS "defectNotes", status, created_at AS "createdAt"`,
          [
            body.factoryId,
            body.lineId ?? null,
            body.bundleId ?? null,
            stationName,
            operatorName,
            body.sampleQty,
            body.defectQty,
            defectNotes,
            status,
            user.id,
          ],
        );
        row = { ...insertedRow, defectOccurrences, requestId, wasInserted: true };
      } else {
        const { rows: [legacyRow] } = await client.query(
          `WITH recent_dup AS (
             SELECT a.id, a.factory_id AS "factoryId", a.line_id AS "lineId", a.bundle_id AS "bundleId",
                    a.station_name AS "stationName", a.operator_name AS "operatorName",
                    a.sample_qty AS "sampleQty", a.defect_qty AS "defectQty",
                    a.defect_notes AS "defectNotes", a.status, a.created_at AS "createdAt"
             FROM public.inline_qc_audits a
             WHERE a.factory_id = $1
               AND a.inspector_id = $10
               AND COALESCE(a.line_id::text, '') = COALESCE($2::text, '')
               AND COALESCE(a.bundle_id::text, '') = COALESCE($3::text, '')
               AND LOWER(TRIM(a.station_name)) = LOWER($4)
               AND LOWER(TRIM(a.operator_name)) = LOWER($5)
               AND a.sample_qty = $6
               AND a.defect_qty = $7
               AND COALESCE(TRIM(a.defect_notes), '') = COALESCE($8, '')
               AND a.created_at >= NOW() - INTERVAL '10 minutes'
             ORDER BY a.created_at DESC LIMIT 1
           ),
           inserted AS (
             INSERT INTO public.inline_qc_audits
               (factory_id, line_id, bundle_id, station_name, operator_name, sample_qty, defect_qty, defect_notes, status, inspector_id)
             SELECT $1, $2, $3, $4, $5, $6, $7, $8, $9, $10
             WHERE NOT EXISTS (SELECT 1 FROM recent_dup)
             RETURNING id, factory_id AS "factoryId", line_id AS "lineId", bundle_id AS "bundleId",
                       station_name AS "stationName", operator_name AS "operatorName",
                       sample_qty AS "sampleQty", defect_qty AS "defectQty",
                       defect_notes AS "defectNotes", status, created_at AS "createdAt"
           )
           SELECT id, "factoryId", "lineId", "bundleId", "stationName", "operatorName",
                  "sampleQty", "defectQty", "defectNotes", status, "createdAt", TRUE AS "wasInserted"
           FROM inserted
           UNION ALL
           SELECT id, "factoryId", "lineId", "bundleId", "stationName", "operatorName",
                  "sampleQty", "defectQty", "defectNotes", status, "createdAt", FALSE AS "wasInserted"
           FROM recent_dup
           LIMIT 1`,
          [
            body.factoryId,
            body.lineId ?? null,
            body.bundleId ?? null,
            stationName,
            operatorName,
            body.sampleQty,
            body.defectQty,
            defectNotes,
            status,
            user.id,
          ],
        );
        row = legacyRow;
      }

      if ((row as { wasInserted?: boolean }).wasInserted !== false) {
        const cleanRow = { ...row };
        delete (cleanRow as { wasInserted?: boolean }).wasInserted;
        await this.audit.record({
          organizationId: user.organizationId,
          factoryId: body.factoryId,
          actorId: user.id,
          actorEmployeeId: user.employeeId,
          actorName: user.name,
          actorRole: user.role,
          action: 'INLINE_QC_AUDIT_RECORDED',
          entityType: 'inline_qc_audit',
          entityId: String(cleanRow.id),
          newValues: { ...cleanRow, defectOccurrences, ...(requestId ? { requestId } : {}) },
        }, client);
        return cleanRow;
      }
      return row;
    });
  }

  async listQualityBundles(user: AuthenticatedUser, query: FactoryQuery) {
    const { rows } = await this.db.query(
      `SELECT b.id, b.barcode AS "bundleCode", j.job_code AS "jobCode", s.name AS "styleName", b.size, b.color, b.quantity,
              COALESCE(q.inspected, 0)::integer AS inspected,
              COALESCE(q.passed, 0)::integer AS passed,
              COALESCE(q.rework, 0)::integer AS rework,
              COALESCE(q.rejected, 0)::integer AS rejected,
              COALESCE(q.held, 0)::integer AS held,
              COALESCE(q.reworked, 0)::integer AS reworked,
              COALESCE(q.released, 0)::integer AS released,
              COALESCE((SELECT SUM(c.quantity) FROM public.bundle_cartons c WHERE c.bundle_id = b.id), 0)::integer AS packed,
              (
                j.status = 'active'
                AND EXISTS (SELECT 1 FROM public.job_route_steps s WHERE s.job_id = j.id)
                AND NOT EXISTS (
                  SELECT 1 FROM public.job_route_steps s
                  WHERE s.job_id = j.id
                    AND NOT EXISTS (
                      SELECT 1 FROM public.bundle_route_progress e
                      WHERE e.bundle_id = b.id AND e.step_id = s.id AND e.completed_at IS NOT NULL
                    )
                )
              ) AS ready,
              ARRAY(
                SELECT s.stage_code
                FROM public.job_route_steps s
                WHERE s.job_id = j.id
                  AND NOT EXISTS (
                    SELECT 1 FROM public.bundle_route_progress e
                    WHERE e.bundle_id = b.id AND e.step_id = s.id AND e.completed_at IS NOT NULL
                  )
                ORDER BY s.ordinal ASC
              ) AS "pendingStages"
       FROM public.bundles b
       JOIN public.jobs j ON j.id = b.job_id
       JOIN public.factories f ON f.id = j.factory_id
       LEFT JOIN public.garment_styles s ON s.id = j.style_id
       LEFT JOIN public.bundle_quality_balances q ON q.bundle_id = b.id
       WHERE ${factoryScope} AND f.id = $4 AND b.status = 'active'
       ORDER BY ready DESC, b.created_at DESC LIMIT 100`,
      [...jobScopeParams(user), query.factoryId],
    );
    return rows;
  }
}

@ApiTags('Quality')
@ApiBearerAuth()
@Controller('quality')
export class InlineQcController {
  constructor(private readonly inlineQc: InlineQcService) { }

  @Get('inline-audits')
  @RequirePermissions('CAN_LOOKUP_BARCODE')
  listAudits(@CurrentUser() user: AuthenticatedUser, @Query() query: FactoryQuery) {
    return this.inlineQc.listAudits(user, query);
  }

  @Post('inline-audits')
  @RequirePermissions('CAN_PERFORM_QC')
  recordAudit(@CurrentUser() user: AuthenticatedUser, @Body() body: InlineAuditInput) {
    return this.inlineQc.recordAudit(user, body);
  }

  @Get('bundles')
  @RequirePermissions('CAN_LOOKUP_BARCODE')
  listQualityBundles(@CurrentUser() user: AuthenticatedUser, @Query() query: FactoryQuery) {
    return this.inlineQc.listQualityBundles(user, query);
  }
}
