import { BadRequestException, Controller, Get, Header, Injectable, Query, StreamableFile, UseGuards } from '@nestjs/common';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import { IsDateString, IsIn, IsOptional, Matches } from 'class-validator';
import { CurrentUser } from '../../common/decorators/auth.decorators';
import { FactoryScopeGuard } from '../../common/guards/factory-scope.guard';
import { AuthenticatedUser } from '../../common/types/auth-user.type';
import { buildExcelXml } from '../../common/utilities/document-export';
import { formatReportDate, renderEnterprisePdf } from '../../common/utilities/enterprise-pdf-renderer';
import { buildXlsxBuffer } from '../../common/utilities/xlsx-builder';
import { DatabaseService } from '../../database/database.service';
import { JobListQuery } from '../jobs/jobs.dto';
import { factoryScope, jobReadScope, jobScopeParams } from '../jobs/jobs.service';
import {
  buildExecutiveJobsReportSpec,
  buildOperatorReportSpec,
  buildPackingStaffReportSpec,
  buildQcInspectorReportSpec,
  buildStoreDispatchReportSpec,
  buildSupervisorReportSpec,
  DashboardSummaryMetrics,
  DispatchManifestRecord,
  JobReportRecord,
  OperatorEventRecord,
  PackingCartonRecord,
  ReportContextInfo,
  SupervisorBundleRecord,
} from './enterprise-report-builder';
import { getReportStrings, normalizeReportLocale } from './report-i18n';

class ReportQuery extends JobListQuery {
  @IsOptional()
  @IsDateString({ strict: true })
  @Matches(/^\d{4}-\d{2}-\d{2}$/)
  targetFrom?: string;

  @IsOptional()
  @IsDateString({ strict: true })
  @Matches(/^\d{4}-\d{2}-\d{2}$/)
  targetTo?: string;

  @IsOptional()
  @IsIn(['en', 'ta', 'hi'])
  locale?: 'en' | 'ta' | 'hi';
}

const scopedJobRows = `
  SELECT j.id, j.job_code, j.factory_id, f.name AS factory_name, j.status,
    j.order_quantity, j.target_date::text, j.line_id
  FROM public.jobs j JOIN public.factories f ON f.id = j.factory_id
  WHERE ${jobReadScope} AND ($4::uuid IS NULL OR j.factory_id = $4)
    AND ($6::date IS NULL OR j.target_date >= $6) AND ($7::date IS NULL OR j.target_date <= $7)
    AND (
      $8::text NOT IN ('qc-inspector','packing-staff')
      OR EXISTS (
        SELECT 1 FROM public.job_quality_assignments w JOIN public.user_assignments a ON a.id = w.assignment_id
        WHERE w.job_id = j.id AND a.profile_id = $3 AND a.is_active AND a.factory_id = j.factory_id
          AND w.duty = CASE WHEN $8 = 'packing-staff' THEN 'packing' ELSE 'qc' END
      )
    )`;

const dashboardMetrics = `
  SELECT j.*, COALESCE(cutting.quantity, 0)::integer AS cut,
    COALESCE(quality.inspected,0)::integer AS inspected, COALESCE(quality.rework,0)::integer AS rework,
    COALESCE(quality.rejected,0)::integer AS rejected, COALESCE(quality.released,0)::integer AS released,
    COALESCE(shipping.packed,0)::integer AS packed, COALESCE(shipping.dispatched,0)::integer AS dispatched
  FROM scoped j
  LEFT JOIN LATERAL (
    SELECT SUM(e.quantity) AS quantity FROM public.cutting_output_events e
    JOIN public.bundles b ON b.id = e.bundle_id WHERE b.job_id = j.id AND b.status = 'active'
  ) cutting ON true
  LEFT JOIN LATERAL (
    SELECT SUM(q.inspected) AS inspected, SUM(q.rework) AS rework, SUM(q.rejected) AS rejected, SUM(q.released) AS released
    FROM public.bundle_quality_balances q JOIN public.bundles b ON b.id = q.bundle_id WHERE b.job_id = j.id AND b.status = 'active'
  ) quality ON true
  LEFT JOIN LATERAL (
    SELECT SUM(c.quantity) AS packed, SUM(c.quantity) FILTER (WHERE d.dispatched_at IS NOT NULL) AS dispatched
    FROM public.bundle_cartons c JOIN public.bundles b ON b.id = c.bundle_id
    LEFT JOIN public.carton_dispatch d ON d.carton_id = c.id WHERE b.job_id = j.id
  ) shipping ON true`;

export function csvCell(value: unknown) {
  if (value === null || value === undefined) return '""';
  const raw = String(value);
  const safe = typeof value === 'string' && /^(?:\s*[=+\-@]|[\t\r\n])/.test(raw) ? "'" + raw : raw;
  return '"' + safe.replace(/"/g, '""') + '"';
}

function spreadsheetCell(value: unknown): string | number {
  if (typeof value === 'number' && Number.isFinite(value)) return value;
  const raw = value === null || value === undefined ? '' : String(value);
  return /^(?:\s*[=+\-@]|[\t\r\n])/.test(raw) ? `'${raw}` : raw;
}

@Injectable()
export class DashboardService {
  constructor(private readonly db: DatabaseService) { }

  async jobs(user: AuthenticatedUser, query: ReportQuery) {
    const { rows } = await this.db.query(`
      WITH scoped AS (${scopedJobRows} AND ($5::uuid IS NULL OR j.id > $5) ORDER BY j.id LIMIT 100)
      ${dashboardMetrics} ORDER BY j.id`, this.params(user, query));
    return rows;
  }

  async summary(user: AuthenticatedUser, query: ReportQuery) {
    const { rows: [summary] } = await this.db.query(`
      WITH scoped AS (${scopedJobRows} AND ($5::uuid IS NULL OR j.id > $5)), metrics AS (${dashboardMetrics}),
      accessible_factories AS (
        SELECT f.id FROM public.factories f WHERE ${factoryScope} AND ($4::uuid IS NULL OR f.id = $4)
      )
      SELECT COUNT(*) FILTER (WHERE status <> 'cancelled') AS jobs,
        COUNT(*) FILTER (WHERE status = 'active') AS "activeJobs",
        COUNT(*) FILTER (WHERE status = 'draft') AS drafts,
        COUNT(*) FILTER (WHERE status IN ('active','on-hold') AND target_date::date < CURRENT_DATE) AS "pastTarget",
        COALESCE(SUM(order_quantity) FILTER (WHERE status <> 'cancelled'),0) AS ordered,
        COALESCE(SUM(cut),0) AS cut, COALESCE(SUM(inspected),0) AS inspected,
        COALESCE(SUM(rework),0) AS rework, COALESCE(SUM(rejected),0) AS rejected,
        COALESCE(SUM(released),0) AS released, COALESCE(SUM(packed),0) AS packed,
        COALESCE(SUM(dispatched),0) AS dispatched,
        (SELECT COUNT(*) FROM public.shipment_manifests m JOIN accessible_factories f ON f.id = m.factory_id
          WHERE m.dispatched_at IS NULL AND $8 IN ('md','factory-manager','store-dispatch')) AS "pendingShipments",
        (SELECT COUNT(DISTINCT t.id) FROM public.raw_material_transfers t
          JOIN public.storage_locations l ON l.id = t.destination_location_id JOIN accessible_factories f ON f.id = l.factory_id
          WHERE t.received_at IS NULL AND NOT EXISTS (
            SELECT 1 FROM public.raw_transfer_discrepancies d WHERE d.transfer_id = t.id AND d.returned_at IS NOT NULL
          ) AND $8 IN ('md','factory-manager','store-dispatch')) AS "incomingTransfers"
      FROM metrics`, this.params(user, { ...query, after: undefined }));
    return Object.fromEntries(Object.entries(summary).map(([key, value]) => [key, Number(value)]));
  }

  async export(user: AuthenticatedUser, query: ReportQuery) {
    const jobs = await this.jobs(user, query);
    const headings = ['job_code', 'factory_name', 'status', 'target_date', 'order_quantity', 'cut', 'inspected', 'rework', 'rejected', 'released', 'packed', 'dispatched'];
    const csv = [headings.map(csvCell).join(','), ...jobs.map(row => headings.map(key => csvCell(row[key])).join(','))].join('\r\n');
    return { csv, nextCursor: jobs.length === 100 ? jobs[jobs.length - 1].id : null };
  }

  async roleExport(user: AuthenticatedUser, query: ReportQuery) {
    const tr = getReportStrings(query.locale);
    const generatedAt = new Date().toISOString();
    let title = tr.titles.roleDefault;
    let sheetName = tr.sheets.defaultSheet;
    let headers: string[] = [];
    let rows: Array<Array<string | number>> = [];

    if (user.role === 'supervisor') {
      title = tr.titles.supervisor;
      sheetName = tr.sheets.supervisor;
      headers = [tr.headers.bundleCode, tr.headers.jobCode, tr.headers.size, tr.headers.color, tr.headers.qty, tr.headers.inspected, tr.headers.passed, tr.headers.rework, tr.headers.rejected, tr.headers.released];
      const { rows: bundleRows } = await this.db.query(
        `SELECT b.barcode, j.job_code, b.size, b.color, b.quantity,
                COALESCE(q.inspected, 0)::integer AS inspected,
                COALESCE(q.passed, 0)::integer AS passed,
                COALESCE(q.rework, 0)::integer AS rework,
                COALESCE(q.rejected, 0)::integer AS rejected,
                COALESCE(q.released, 0)::integer AS released
         FROM public.bundles b
         JOIN public.jobs j ON j.id = b.job_id
         JOIN public.factories f ON f.id = j.factory_id
         LEFT JOIN public.bundle_quality_balances q ON q.bundle_id = b.id
         WHERE ${jobReadScope} AND b.status = 'active' AND ($4::uuid IS NULL OR j.factory_id = $4)
         ORDER BY b.created_at DESC LIMIT 100`,
        [...jobScopeParams(user), query.factoryId ?? null],
      );
      rows = bundleRows.map(r => [
        r.barcode, r.job_code, r.size, r.color, Number(r.quantity ?? 0),
        Number(r.inspected ?? 0), Number(r.passed ?? 0), Number(r.rework ?? 0),
        Number(r.rejected ?? 0), Number(r.released ?? 0),
      ]);
    } else if (user.role === 'operator') {
      title = tr.titles.operator;
      sheetName = tr.sheets.operator;
      headers = [tr.headers.bundleCode, tr.headers.jobCode, tr.headers.stage, tr.headers.quantity, tr.headers.completedAt];
      const { rows: opRows } = await this.db.query(
        `SELECT b.barcode, j.job_code, s.stage_code, e.quantity, e.created_at::text AS completed_at
         FROM public.bundle_stage_events e
         JOIN public.bundles b ON b.id = e.bundle_id
         JOIN public.jobs j ON j.id = b.job_id
         JOIN public.job_route_steps s ON s.id = e.step_id
         WHERE e.actor_id = $1 AND b.status = 'active' AND ($2::uuid IS NULL OR j.factory_id = $2)
         ORDER BY e.created_at DESC LIMIT 100`,
        [user.id, query.factoryId ?? null],
      );
      rows = opRows.map(r => [r.barcode, r.job_code, r.stage_code, Number(r.quantity ?? 0), r.completed_at]);
    } else if (user.role === 'qc-inspector') {
      title = tr.titles.qcInspector;
      sheetName = tr.sheets.qcInspector;
      headers = [tr.headers.bundleCode, tr.headers.jobCode, tr.headers.size, tr.headers.color, tr.headers.qty, tr.headers.inspected, tr.headers.passed, tr.headers.rework, tr.headers.rejected, tr.headers.released];
      const { rows: qcRows } = await this.db.query(
        `SELECT b.barcode, j.job_code, b.size, b.color, b.quantity,
                COALESCE(q.inspected, 0)::integer AS inspected,
                COALESCE(q.passed, 0)::integer AS passed,
                COALESCE(q.rework, 0)::integer AS rework,
                COALESCE(q.rejected, 0)::integer AS rejected,
                COALESCE(q.released, 0)::integer AS released
         FROM public.bundles b
         JOIN public.jobs j ON j.id = b.job_id
         JOIN public.factories f ON f.id = j.factory_id
         LEFT JOIN public.bundle_quality_balances q ON q.bundle_id = b.id
         WHERE ${jobReadScope} AND b.status = 'active' AND ($4::uuid IS NULL OR j.factory_id = $4)
         ORDER BY b.created_at DESC LIMIT 100`,
        [...jobScopeParams(user), query.factoryId ?? null],
      );
      rows = qcRows.map(r => [
        r.barcode, r.job_code, r.size, r.color, Number(r.quantity ?? 0),
        Number(r.inspected ?? 0), Number(r.passed ?? 0), Number(r.rework ?? 0),
        Number(r.rejected ?? 0), Number(r.released ?? 0),
      ]);
    } else if (user.role === 'store-dispatch') {
      title = 'StitchFlow — Store & Dispatch Manifests';
      sheetName = 'Dispatch Manifests';
      headers = ['Carrier', 'Vehicle', 'Seal', 'Destination', 'Cartons', 'Total Qty', 'Approved At', 'Dispatched At', 'Gate Pass'];
      const { rows: shipRows } = await this.db.query(
        `SELECT m.carrier, m.vehicle, m.seal, m.destination,
                (SELECT COUNT(*)::integer FROM public.shipment_manifest_cartons mc WHERE mc.manifest_id = m.id) AS cartons,
                (SELECT COALESCE(SUM(c.quantity),0)::integer FROM public.shipment_manifest_cartons mc
                 JOIN public.bundle_cartons c ON c.id = mc.carton_id WHERE mc.manifest_id = m.id) AS quantity,
                m.approved_at::text AS approved_at, m.dispatched_at::text AS dispatched_at, m.gate_pass
         FROM public.shipment_manifests m
         JOIN public.factories f ON f.id = m.factory_id
         WHERE ${factoryScope} AND ($4::uuid IS NULL OR f.id = $4)
         ORDER BY m.created_at DESC LIMIT 100`,
        [...jobScopeParams(user), query.factoryId ?? null],
      );
      rows = shipRows.map(r => [
        r.carrier, r.vehicle, r.seal ?? '-', r.destination, Number(r.cartons ?? 0),
        Number(r.quantity ?? 0), r.approved_at ?? 'Pending', r.dispatched_at ?? 'Pending', r.gate_pass ?? '-',
      ]);
    } else if (user.role === 'packing-staff') {
      title = 'StitchFlow — Packing Cartons & Handover';
      sheetName = 'Packing Cartons';
      headers = ['Carton Barcode', 'Job Code', 'Size', 'Color', 'Quantity', 'Store Received', 'Dispatched', 'Gate Pass'];
      const { rows: packRows } = await this.db.query(
        `SELECT c.barcode, j.job_code, b.size, b.color, c.quantity,
                r.received_at::text AS received_at, d.dispatched_at::text AS dispatched_at, d.gate_pass
         FROM public.bundle_cartons c
         JOIN public.bundles b ON b.id = c.bundle_id
         JOIN public.jobs j ON j.id = b.job_id
         JOIN public.factories f ON f.id = j.factory_id
         LEFT JOIN public.carton_store_receipts r ON r.carton_id = c.id
         LEFT JOIN public.carton_dispatch d ON d.carton_id = c.id
         WHERE ${factoryScope} AND ($4::uuid IS NULL OR f.id = $4)
         ORDER BY c.created_at DESC LIMIT 100`,
        [...jobScopeParams(user), query.factoryId ?? null],
      );
      rows = packRows.map(r => [
        r.barcode, r.job_code, r.size, r.color, Number(r.quantity ?? 0),
        r.received_at ?? 'Pending', r.dispatched_at ?? 'Pending', r.gate_pass ?? '-',
      ]);
    } else {
      title = user.role === 'md'
        ? 'StitchFlow — Managing Director Executive Report'
        : 'StitchFlow — Factory Manager Operations Report';
      sheetName = user.role === 'md' ? 'MD Executive' : 'Factory Jobs';
      headers = ['Job Code', 'Factory', 'Status', 'Target Date', 'Order Qty', 'Cut', 'Inspected', 'Rework', 'Rejected', 'Released', 'Packed', 'Dispatched'];
      const jobs = await this.jobs(user, query);
      rows = jobs.map(j => [
        j.job_code, j.factory_name, j.status, j.target_date, Number(j.order_quantity ?? 0),
        Number(j.cut ?? 0), Number(j.inspected ?? 0), Number(j.rework ?? 0), Number(j.rejected ?? 0),
        Number(j.released ?? 0), Number(j.packed ?? 0), Number(j.dispatched ?? 0),
      ]);
    }

    const excelXml = buildExcelXml(sheetName, headers, rows);
    const csv = [headers.map(csvCell).join(','), ...rows.map(r => r.map(csvCell).join(','))].join('\r\n');
    const summaryLines = [
      title,
      `Role      : ${user.role.toUpperCase()}`,
      `Employee  : ${user.name} (${user.employeeId})`,
      `Generated : ${generatedAt}`,
      `Records   : ${rows.length}`,
      '',
      ...rows.map((r, idx) => `${idx + 1}. ${headers.map((h, i) => `${h}: ${r[i] ?? '-'}`).join(' | ')}`),
    ];

    return {
      role: user.role,
      employeeId: user.employeeId,
      userName: user.name,
      title,
      sheetName,
      generatedAt,
      headers,
      rows,
      summaryText: summaryLines.join('\n'),
      excelXml,
      csv,
    };
  }

  private async resolveReportContext(user: AuthenticatedUser, query: ReportQuery): Promise<ReportContextInfo> {
    const orgRes = await this.db.query<{ name: string }>(
      `SELECT name FROM public.organizations WHERE id = $1 LIMIT 1`,
      [user.organizationId],
    );
    const facRes = await this.db.query<{ id: string; name: string }>(
      `SELECT f.id, f.name
       FROM public.factories f
       WHERE ${factoryScope} AND ($4::uuid IS NULL OR f.id = $4)
       ORDER BY f.name ASC`,
      [...jobScopeParams(user), query.factoryId ?? null],
    );

    const organizationName = orgRes.rows[0]?.name || 'StitchFlow Organization';
    const factoryNames = facRes.rows.map((f) => f.name);
    const factoryScopeLabel =
      factoryNames.length === 0
        ? 'No Authorized Factories'
        : factoryNames.length <= 2
          ? factoryNames.join(', ')
          : `${factoryNames[0]}, ${factoryNames[1]} (+${factoryNames.length - 2} more)`;

    let reportingPeriod = 'All Active & Historical Dates';
    if (query.targetFrom && query.targetTo) {
      reportingPeriod = `${formatReportDate(query.targetFrom)} – ${formatReportDate(query.targetTo)}`;
    } else if (query.targetFrom) {
      reportingPeriod = `From ${formatReportDate(query.targetFrom)}`;
    } else if (query.targetTo) {
      reportingPeriod = `Through ${formatReportDate(query.targetTo)}`;
    }

    return {
      user,
      organizationName,
      factoryScope: factoryScopeLabel,
      reportingPeriod,
      generatedAt: new Date(),
      locale: normalizeReportLocale(query.locale),
    };
  }

  private async allScopedJobsForPdf(user: AuthenticatedUser, query: ReportQuery): Promise<JobReportRecord[]> {
    const { rows } = await this.db.query<JobReportRecord>(
      `WITH scoped AS (${scopedJobRows} AND ($5::uuid IS NULL OR j.id > $5) ORDER BY j.target_date ASC, j.job_code ASC LIMIT 5000)
       ${dashboardMetrics} ORDER BY j.target_date ASC, j.job_code ASC`,
      this.params(user, query),
    );
    return rows;
  }

  async jobsPdf(user: AuthenticatedUser, query: ReportQuery): Promise<Buffer> {
    const [ctx, summaryMetrics, allJobs] = await Promise.all([
      this.resolveReportContext(user, query),
      this.summary(user, query),
      this.allScopedJobsForPdf(user, query),
    ]);
    const variant = user.role === 'md' ? 'md' : user.role === 'factory-manager' ? 'factory-manager' : 'jobs';
    const spec = buildExecutiveJobsReportSpec(ctx, summaryMetrics as unknown as DashboardSummaryMetrics, allJobs, variant);
    return renderEnterprisePdf(spec);
  }

  async roleExportPdf(user: AuthenticatedUser, query: ReportQuery): Promise<Buffer> {
    const ctx = await this.resolveReportContext(user, query);

    if (user.role === 'supervisor') {
      const { rows } = await this.db.query<SupervisorBundleRecord>(
        `SELECT b.barcode, j.job_code, l.name AS line_name, b.size, b.color, b.quantity,
                COALESCE(q.inspected, 0)::integer AS inspected,
                COALESCE(q.passed, 0)::integer AS passed,
                COALESCE(q.rework, 0)::integer AS rework,
                COALESCE(q.rejected, 0)::integer AS rejected,
                COALESCE(q.released, 0)::integer AS released
         FROM public.bundles b
         JOIN public.jobs j ON j.id = b.job_id
         JOIN public.factories f ON f.id = j.factory_id
         LEFT JOIN public.production_lines l ON l.id = j.line_id
         LEFT JOIN public.bundle_quality_balances q ON q.bundle_id = b.id
         WHERE ${jobReadScope} AND b.status = 'active' AND ($4::uuid IS NULL OR j.factory_id = $4)
         ORDER BY b.created_at DESC LIMIT 2000`,
        [...jobScopeParams(user), query.factoryId ?? null],
      );
      return renderEnterprisePdf(buildSupervisorReportSpec(ctx, rows));
    }

    if (user.role === 'operator') {
      const { rows } = await this.db.query<OperatorEventRecord>(
        `SELECT b.barcode, j.job_code, l.name AS line_name, s.stage_code, e.quantity, e.created_at::text AS completed_at
         FROM public.bundle_stage_events e
         JOIN public.bundles b ON b.id = e.bundle_id
         JOIN public.jobs j ON j.id = b.job_id
         JOIN public.job_route_steps s ON s.id = e.step_id
         LEFT JOIN public.production_lines l ON l.id = j.line_id
         WHERE e.actor_id = $1 AND b.status = 'active' AND ($2::uuid IS NULL OR j.factory_id = $2)
         ORDER BY e.created_at DESC LIMIT 2000`,
        [user.id, query.factoryId ?? null],
      );
      return renderEnterprisePdf(buildOperatorReportSpec(ctx, rows));
    }

    if (user.role === 'qc-inspector') {
      const { rows } = await this.db.query<SupervisorBundleRecord>(
        `SELECT b.barcode, j.job_code, b.size, b.color, b.quantity,
                COALESCE(q.inspected, 0)::integer AS inspected,
                COALESCE(q.passed, 0)::integer AS passed,
                COALESCE(q.rework, 0)::integer AS rework,
                COALESCE(q.rejected, 0)::integer AS rejected,
                COALESCE(q.released, 0)::integer AS released
         FROM public.bundles b
         JOIN public.jobs j ON j.id = b.job_id
         JOIN public.factories f ON f.id = j.factory_id
         LEFT JOIN public.bundle_quality_balances q ON q.bundle_id = b.id
         WHERE ${jobReadScope} AND b.status = 'active' AND ($4::uuid IS NULL OR j.factory_id = $4)
         ORDER BY b.created_at DESC LIMIT 2000`,
        [...jobScopeParams(user), query.factoryId ?? null],
      );
      return renderEnterprisePdf(buildQcInspectorReportSpec(ctx, rows));
    }

    if (user.role === 'store-dispatch') {
      const { rows } = await this.db.query<DispatchManifestRecord>(
        `SELECT m.carrier, m.vehicle, m.seal, m.destination,
                (SELECT COUNT(*)::integer FROM public.shipment_manifest_cartons mc WHERE mc.manifest_id = m.id) AS cartons,
                (SELECT COALESCE(SUM(c.quantity),0)::integer FROM public.shipment_manifest_cartons mc
                 JOIN public.bundle_cartons c ON c.id = mc.carton_id WHERE mc.manifest_id = m.id) AS quantity,
                m.approved_at::text AS approved_at, m.dispatched_at::text AS dispatched_at, m.gate_pass
         FROM public.shipment_manifests m
         JOIN public.factories f ON f.id = m.factory_id
         WHERE ${factoryScope} AND ($4::uuid IS NULL OR f.id = $4)
         ORDER BY m.created_at DESC LIMIT 2000`,
        [...jobScopeParams(user), query.factoryId ?? null],
      );
      return renderEnterprisePdf(buildStoreDispatchReportSpec(ctx, rows));
    }

    if (user.role === 'packing-staff') {
      const { rows } = await this.db.query<PackingCartonRecord>(
        `SELECT c.barcode, j.job_code, b.size, b.color, c.quantity,
                r.received_at::text AS received_at, d.dispatched_at::text AS dispatched_at, d.gate_pass
         FROM public.bundle_cartons c
         JOIN public.bundles b ON b.id = c.bundle_id
         JOIN public.jobs j ON j.id = b.job_id
         JOIN public.factories f ON f.id = j.factory_id
         LEFT JOIN public.carton_store_receipts r ON r.carton_id = c.id
         LEFT JOIN public.carton_dispatch d ON d.carton_id = c.id
         WHERE ${factoryScope} AND ($4::uuid IS NULL OR f.id = $4)
         ORDER BY c.created_at DESC LIMIT 2000`,
        [...jobScopeParams(user), query.factoryId ?? null],
      );
      return renderEnterprisePdf(buildPackingStaffReportSpec(ctx, rows));
    }

    const [summaryMetrics, allJobs] = await Promise.all([
      this.summary(user, query),
      this.allScopedJobsForPdf(user, query),
    ]);
    const variant = user.role === 'md' ? 'md' : 'factory-manager';
    return renderEnterprisePdf(
      buildExecutiveJobsReportSpec(ctx, summaryMetrics as unknown as DashboardSummaryMetrics, allJobs, variant),
    );
  }

  private params(user: AuthenticatedUser, query: ReportQuery) {
    if (query.targetFrom && query.targetTo && query.targetFrom > query.targetTo) {
      throw new BadRequestException('Target date range is reversed');
    }
    return [...jobScopeParams(user), query.factoryId ?? null, query.after ?? null, query.targetFrom ?? null, query.targetTo ?? null, user.role];
  }
}

@ApiTags('Dashboards and reports')
@ApiBearerAuth()
@Controller()
@UseGuards(FactoryScopeGuard)
export class DashboardController {
  constructor(private readonly dashboard: DashboardService) { }

  @Get('analytics/dashboard')
  dashboardSummary(@CurrentUser() user: AuthenticatedUser, @Query() query: ReportQuery) { return this.dashboard.summary(user, query); }

  @Get('reports/jobs')
  jobs(@CurrentUser() user: AuthenticatedUser, @Query() query: ReportQuery) { return this.dashboard.jobs(user, query); }

  @Get('reports/jobs/export')
  export(@CurrentUser() user: AuthenticatedUser, @Query() query: ReportQuery) { return this.dashboard.export(user, query); }

  @Get('reports/jobs.pdf')
  @Header('Content-Type', 'application/pdf')
  async exportPdf(@CurrentUser() user: AuthenticatedUser, @Query() query: ReportQuery) {
    const pdf = await this.dashboard.jobsPdf(user, query);
    return new StreamableFile(pdf, { disposition: 'attachment; filename="stitchflow-jobs-report.pdf"' });
  }

  @Get('reports/jobs.xls')
  @Header('Content-Type', 'application/vnd.ms-excel')
  async exportExcel(@CurrentUser() user: AuthenticatedUser, @Query() query: ReportQuery) {
    const tr = getReportStrings(query.locale);
    const jobs = await this.dashboard.jobs(user, query);
    const xml = buildExcelXml(
      tr.sheets.jobs,
      [tr.headers.jobCode, tr.headers.factory, tr.headers.status, tr.headers.orderQty, tr.headers.cuttingQty, tr.headers.packedQty, tr.headers.dispatchedQty, tr.headers.targetDate],
      jobs.map(j => [j.job_code, j.factory_name, j.status, j.order_quantity, j.cut, j.packed, j.dispatched, j.target_date]),
    );
    return new StreamableFile(Buffer.from(xml, 'utf8'), { disposition: 'attachment; filename="stitchflow-jobs-report.xls"' });
  }

  @Get('reports/role-export')
  roleExport(@CurrentUser() user: AuthenticatedUser, @Query() query: ReportQuery) {
    return this.dashboard.roleExport(user, query);
  }

  @Get('reports/role-export.pdf')
  @Header('Content-Type', 'application/pdf')
  async roleExportPdf(@CurrentUser() user: AuthenticatedUser, @Query() query: ReportQuery) {
    const pdf = await this.dashboard.roleExportPdf(user, query);
    return new StreamableFile(pdf, { disposition: `attachment; filename="stitchflow-${user.role}-report.pdf"` });
  }

  @Get('reports/role-export.xls')
  @Header('Content-Type', 'application/vnd.ms-excel')
  async roleExportExcel(@CurrentUser() user: AuthenticatedUser, @Query() query: ReportQuery) {
    const doc = await this.dashboard.roleExport(user, query);
    return new StreamableFile(Buffer.from(doc.excelXml, 'utf8'), {
      disposition: `attachment; filename="stitchflow-${user.role}-report.xls"`,
    });
  }

  @Get('reports/jobs.xlsx')
  @Header('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet')
  async exportXlsx(@CurrentUser() user: AuthenticatedUser, @Query() query: ReportQuery) {
    const tr = getReportStrings(query.locale);
    const jobs = await this.dashboard.jobs(user, query);
    const xlsx = buildXlsxBuffer(
      tr.sheets.jobs,
      [tr.headers.jobCode, tr.headers.factory, tr.headers.status, tr.headers.orderQty, tr.headers.cuttingQty, tr.headers.packedQty, tr.headers.dispatchedQty, tr.headers.targetDate],
      jobs.map(j => [j.job_code, j.factory_name, j.status, j.order_quantity, j.cut, j.packed, j.dispatched, j.target_date].map(spreadsheetCell)),
    );
    return new StreamableFile(xlsx, { disposition: 'attachment; filename="stitchflow-jobs-report.xlsx"' });
  }

  @Get('reports/role-export.xlsx')
  @Header('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet')
  async roleExportXlsx(@CurrentUser() user: AuthenticatedUser, @Query() query: ReportQuery) {
    const doc = await this.dashboard.roleExport(user, query);
    const xlsx = buildXlsxBuffer(
      doc.sheetName,
      doc.headers,
      doc.rows.map((r) => r.map(spreadsheetCell)),
    );
    return new StreamableFile(xlsx, {
      disposition: `attachment; filename="stitchflow-${user.role}-report.xlsx"`,
    });
  }
}
