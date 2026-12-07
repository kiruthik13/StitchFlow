import { AuthenticatedUser } from '../../common/types/auth-user.type';
import { getReportStrings, normalizeReportLocale, ReportLocale } from './report-i18n';
import {
  EnterprisePdfReportSpec,
  formatNumber,
  formatQty,
  formatReportDate,
  formatReportTimestamp,
  PdfBarItem,
  PdfKpiCard,
  PdfReportMetadata,
  PdfTableColumn,
  PdfTableRow,
  SF_PALETTE,
} from '../../common/utilities/enterprise-pdf-renderer';

export interface JobReportRecord {
  id?: string;
  job_code: string;
  factory_id?: string;
  factory_name: string;
  status: string;
  target_date: string;
  order_quantity: number;
  cut: number;
  inspected: number;
  rework: number;
  rejected: number;
  released: number;
  packed: number;
  dispatched: number;
}

export interface DashboardSummaryMetrics {
  jobs: number;
  activeJobs: number;
  drafts: number;
  pastTarget: number;
  ordered: number;
  cut: number;
  inspected: number;
  rework: number;
  rejected: number;
  released: number;
  packed: number;
  dispatched: number;
  pendingShipments?: number;
  incomingTransfers?: number;
}

export interface SupervisorBundleRecord {
  barcode: string;
  job_code: string;
  line_name?: string | null;
  size: string;
  color: string;
  quantity: number;
  inspected: number;
  passed: number;
  rework: number;
  rejected: number;
  released: number;
}

export interface OperatorEventRecord {
  barcode: string;
  job_code: string;
  line_name?: string | null;
  stage_code: string;
  quantity: number;
  completed_at: string;
}

export interface DispatchManifestRecord {
  carrier: string;
  vehicle: string;
  seal?: string | null;
  destination: string;
  cartons: number;
  quantity: number;
  approved_at?: string | null;
  dispatched_at?: string | null;
  gate_pass?: string | null;
}

export interface PackingCartonRecord {
  barcode: string;
  job_code: string;
  size: string;
  color: string;
  quantity: number;
  received_at?: string | null;
  dispatched_at?: string | null;
  gate_pass?: string | null;
}

export interface ReportContextInfo {
  user: AuthenticatedUser;
  organizationName: string;
  factoryScope: string;
  reportingPeriod: string;
  generatedAt: Date;
  timezone?: string;
  locale?: ReportLocale;
}

const ROLE_DISPLAY_NAMES: Record<string, string> = {
  md: 'Managing Director',
  'factory-manager': 'Factory Manager',
  supervisor: 'Supervisor',
  operator: 'Operator',
  'qc-inspector': 'QC Inspector',
  'store-dispatch': 'Store & Dispatch',
  'packing-staff': 'Packing Staff',
};

const JOB_COLUMNS: PdfTableColumn[] = [
  { key: 'jobCode', header: 'Job Code', widthRatio: 1.15, bold: true },
  { key: 'factory', header: 'Factory', widthRatio: 1.55 },
  { key: 'status', header: 'Status', widthRatio: 0.95, isStatus: true },
  { key: 'targetDate', header: 'Target Date', widthRatio: 0.95 },
  { key: 'ordered', header: 'Order Qty', widthRatio: 0.85, align: 'right' },
  { key: 'cut', header: 'Cut', widthRatio: 0.72, align: 'right' },
  { key: 'inspected', header: 'Inspected', widthRatio: 0.82, align: 'right' },
  { key: 'rework', header: 'Rework', widthRatio: 0.72, align: 'right' },
  { key: 'rejected', header: 'Rejected', widthRatio: 0.75, align: 'right' },
  { key: 'released', header: 'Released', widthRatio: 0.78, align: 'right' },
  { key: 'packed', header: 'Packed', widthRatio: 0.72, align: 'right' },
  { key: 'dispatched', header: 'Dispatched', widthRatio: 0.84, align: 'right' },
];

function baseMeta(
  ctx: ReportContextInfo,
  title: string,
  subtitle: string,
  totalRecords: number,
  orientation: 'landscape' | 'portrait',
): PdfReportMetadata {
  return {
    title,
    subtitle,
    roleLabel: ROLE_DISPLAY_NAMES[ctx.user.role] ?? ctx.user.role.toUpperCase(),
    organizationName: ctx.organizationName,
    factoryScope: ctx.factoryScope,
    employeeName: ctx.user.name,
    employeeId: ctx.user.employeeId,
    reportingPeriod: ctx.reportingPeriod,
    generatedAt: ctx.generatedAt,
    timezone: ctx.timezone,
    totalRecords,
    orientation,
    locale: normalizeReportLocale(ctx.locale),
  };
}

function buildJobsTableAndTotals(jobs: JobReportRecord[]): {
  rows: PdfTableRow[];
  totalsRow: PdfTableRow | undefined;
} {
  if (jobs.length === 0) return { rows: [], totalsRow: undefined };
  let sumOrdered = 0;
  let sumCut = 0;
  let sumInspected = 0;
  let sumRework = 0;
  let sumRejected = 0;
  let sumReleased = 0;
  let sumPacked = 0;
  let sumDispatched = 0;

  const rows: PdfTableRow[] = jobs.map((j) => {
    const ordered = Number(j.order_quantity ?? 0);
    const cut = Number(j.cut ?? 0);
    const inspected = Number(j.inspected ?? 0);
    const rework = Number(j.rework ?? 0);
    const rejected = Number(j.rejected ?? 0);
    const released = Number(j.released ?? 0);
    const packed = Number(j.packed ?? 0);
    const dispatched = Number(j.dispatched ?? 0);

    if (String(j.status).toLowerCase() !== 'cancelled') {
      sumOrdered += ordered;
    }
    sumCut += cut;
    sumInspected += inspected;
    sumRework += rework;
    sumRejected += rejected;
    sumReleased += released;
    sumPacked += packed;
    sumDispatched += dispatched;

    return {
      jobCode: j.job_code,
      factory: j.factory_name,
      status: j.status,
      targetDate: formatReportDate(j.target_date),
      ordered: formatNumber(ordered),
      cut: formatNumber(cut),
      inspected: formatNumber(inspected),
      rework: formatNumber(rework),
      rejected: formatNumber(rejected),
      released: formatNumber(released),
      packed: formatNumber(packed),
      dispatched: formatNumber(dispatched),
    };
  });

  const totalsRow: PdfTableRow = {
    jobCode: `Total (${jobs.length})`,
    factory: 'Authorized Scope',
    status: '-',
    targetDate: '-',
    ordered: formatNumber(sumOrdered),
    cut: formatNumber(sumCut),
    inspected: formatNumber(sumInspected),
    rework: formatNumber(sumRework),
    rejected: formatNumber(sumRejected),
    released: formatNumber(sumReleased),
    packed: formatNumber(sumPacked),
    dispatched: formatNumber(sumDispatched),
  };

  return { rows, totalsRow };
}

function buildExecutiveCharts(
  summary: DashboardSummaryMetrics,
  jobs: JobReportRecord[],
  includeFactoryComparison: boolean,
): NonNullable<EnterprisePdfReportSpec['charts']> {
  if (jobs.length === 0) return [];
  const charts: NonNullable<EnterprisePdfReportSpec['charts']> = [];

  charts.push({
    kind: 'bar',
    title: 'Production Stage Throughput',
    subtitle: 'Cumulative garment volume across key manufacturing gates (pcs)',
    items: [
      { label: 'Ordered', value: summary.ordered, color: SF_PALETTE.royalBlue },
      { label: 'Cutting Output', value: summary.cut, color: SF_PALETTE.royalBlue },
      { label: 'QC Inspected', value: summary.inspected, color: SF_PALETTE.navy },
      { label: 'QC Released', value: summary.released, color: SF_PALETTE.green },
      { label: 'Packed', value: summary.packed, color: SF_PALETTE.green },
      { label: 'Dispatched', value: summary.dispatched, color: SF_PALETTE.green },
    ],
  });

  if (summary.inspected > 0 || summary.released > 0 || summary.rework > 0 || summary.rejected > 0) {
    charts.push({
      kind: 'stacked',
      title: 'Quality & Rework Distribution',
      subtitle: 'Proportion of QC outcomes across authorized production',
      segments: [
        { label: 'Released', value: summary.released, color: SF_PALETTE.green },
        { label: 'Rework', value: summary.rework, color: SF_PALETTE.amber },
        { label: 'Rejected', value: summary.rejected, color: SF_PALETTE.signalRed },
      ],
    });
  }

  const statusCounts = { active: 0, completed: 0, draft: 0, holdOrDelayed: 0 };
  for (const j of jobs) {
    const st = String(j.status ?? '').toLowerCase();
    if (st === 'active') statusCounts.active += 1;
    else if (st === 'completed') statusCounts.completed += 1;
    else if (st === 'draft') statusCounts.draft += 1;
    else statusCounts.holdOrDelayed += 1;
  }
  charts.push({
    kind: 'stacked',
    title: 'Order Status Distribution',
    subtitle: 'Breakdown of job orders by current lifecycle status',
    segments: [
      { label: 'Active', value: statusCounts.active, color: SF_PALETTE.green },
      { label: 'Completed', value: statusCounts.completed, color: SF_PALETTE.royalBlue },
      { label: 'Draft', value: statusCounts.draft, color: SF_PALETTE.softGrey },
      { label: 'Hold/Other', value: statusCounts.holdOrDelayed, color: SF_PALETTE.amber },
    ],
  });

  if (includeFactoryComparison) {
    const byFactory = new Map<string, { ordered: number; dispatched: number }>();
    for (const j of jobs) {
      if (String(j.status).toLowerCase() === 'cancelled') continue;
      const cur = byFactory.get(j.factory_name) ?? { ordered: 0, dispatched: 0 };
      cur.ordered += Number(j.order_quantity ?? 0);
      cur.dispatched += Number(j.dispatched ?? 0);
      byFactory.set(j.factory_name, cur);
    }
    if (byFactory.size >= 2) {
      const items: PdfBarItem[] = Array.from(byFactory.entries())
        .sort((a, b) => b[1].ordered - a[1].ordered)
        .slice(0, 6)
        .map(([name, val]) => ({
          label: name,
          value: val.ordered,
          color: SF_PALETTE.royalBlue,
          formattedValue: `${formatNumber(val.ordered)} pcs`,
        }));
      charts.push({
        kind: 'bar',
        title: 'Factory Portfolio Order Volume',
        subtitle: 'Total non-cancelled order quantity by authorized factory',
        items,
      });
    }
  }

  return charts;
}

export function buildExecutiveJobsReportSpec(
  ctx: ReportContextInfo,
  summary: DashboardSummaryMetrics,
  jobs: JobReportRecord[],
  variant: 'md' | 'factory-manager' | 'jobs',
): EnterprisePdfReportSpec {
  const tr = getReportStrings(ctx.locale);
  const title =
    variant === 'md'
      ? tr.titles.md
      : variant === 'factory-manager'
      ? tr.titles.factoryManager
      : tr.titles.jobs;

  const subtitle =
    variant === 'md'
      ? tr.subtitles.md
      : variant === 'factory-manager'
      ? tr.subtitles.factoryManager
      : tr.subtitles.jobs;

  const kpis: PdfKpiCard[] = [
    { label: tr.kpis.totalJobs, value: formatNumber(summary.jobs), sublabel: tr.kpis.draftLabel(summary.drafts), tone: 'brand' },
    {
      label: tr.kpis.activeJobs,
      value: formatNumber(summary.activeJobs),
      sublabel: summary.pastTarget > 0 ? tr.kpis.pastTargetLabel(summary.pastTarget) : tr.kpis.onSchedule,
      tone: summary.pastTarget > 0 ? 'amber' : 'green',
    },
    { label: tr.kpis.orderQuantity, value: formatQty(summary.ordered), tone: 'brand' },
    { label: tr.kpis.cuttingOutput, value: formatQty(summary.cut), tone: 'brand' },
    { label: tr.kpis.qcInspected, value: formatQty(summary.inspected), tone: 'brand' },
    { label: tr.kpis.qcReleased, value: formatQty(summary.released), tone: 'green' },
    { label: tr.kpis.reworkQty, value: formatQty(summary.rework), tone: summary.rework > 0 ? 'amber' : 'neutral' },
    { label: tr.kpis.rejectedQty, value: formatQty(summary.rejected), tone: summary.rejected > 0 ? 'red' : 'neutral' },
    { label: tr.kpis.packedQty, value: formatQty(summary.packed), tone: 'green' },
    { label: tr.kpis.dispatchedQty, value: formatQty(summary.dispatched), tone: 'green' },
  ];

  const localizedJobCols: PdfTableColumn[] = [
    { key: 'jobCode', header: tr.headers.jobCode, widthRatio: 1.15, bold: true },
    { key: 'factory', header: tr.headers.factory, widthRatio: 1.55 },
    { key: 'status', header: tr.headers.status, widthRatio: 0.95, isStatus: true },
    { key: 'targetDate', header: tr.headers.targetDate, widthRatio: 0.95 },
    { key: 'ordered', header: tr.headers.orderQty, widthRatio: 0.85, align: 'right' },
    { key: 'cut', header: tr.headers.cuttingQty, widthRatio: 0.72, align: 'right' },
    { key: 'inspected', header: tr.headers.inspected, widthRatio: 0.82, align: 'right' },
    { key: 'rework', header: tr.headers.rework, widthRatio: 0.72, align: 'right' },
    { key: 'rejected', header: tr.headers.rejected, widthRatio: 0.75, align: 'right' },
    { key: 'released', header: tr.headers.released, widthRatio: 0.78, align: 'right' },
    { key: 'packed', header: tr.headers.packedQty, widthRatio: 0.72, align: 'right' },
    { key: 'dispatched', header: tr.headers.dispatchedQty, widthRatio: 0.84, align: 'right' },
  ];

  const { rows, totalsRow } = buildJobsTableAndTotals(jobs);

  return {
    meta: baseMeta(ctx, title, subtitle, jobs.length, 'landscape'),
    kpis,
    charts: buildExecutiveCharts(summary, jobs, variant === 'md'),
    table: {
      sectionTitle: tr.sections.detailedJobLedger,
      sectionSubtitle: tr.sections.showingJobs(jobs.length),
      columns: localizedJobCols,
      rows,
      totalsRow,
      emptyMessage: tr.sections.emptyJobs,
    },
  };
}

export function buildSupervisorReportSpec(
  ctx: ReportContextInfo,
  bundles: SupervisorBundleRecord[],
): EnterprisePdfReportSpec {
  const totalQty = bundles.reduce((s, b) => s + Number(b.quantity ?? 0), 0);
  const totalInspected = bundles.reduce((s, b) => s + Number(b.inspected ?? 0), 0);
  const totalPassed = bundles.reduce((s, b) => s + Number(b.passed ?? 0), 0);
  const totalRework = bundles.reduce((s, b) => s + Number(b.rework ?? 0), 0);
  const totalRejected = bundles.reduce((s, b) => s + Number(b.rejected ?? 0), 0);
  const totalReleased = bundles.reduce((s, b) => s + Number(b.released ?? 0), 0);

  const kpis: PdfKpiCard[] = [
    { label: 'Active Bundles', value: formatNumber(bundles.length), tone: 'brand' },
    { label: 'Bundle Quantity', value: formatQty(totalQty), tone: 'brand' },
    { label: 'Inspected Qty', value: formatQty(totalInspected), tone: 'brand' },
    { label: 'Passed / Released', value: formatQty(totalReleased), sublabel: `${formatQty(totalPassed)} passed`, tone: 'green' },
    { label: 'Rework / Rejected', value: formatQty(totalRework + totalRejected), sublabel: `${formatNumber(totalRework)} rw / ${formatNumber(totalRejected)} rej`, tone: totalRejected > 0 ? 'red' : totalRework > 0 ? 'amber' : 'neutral' },
  ];

  const charts: EnterprisePdfReportSpec['charts'] =
    bundles.length > 0 && totalInspected > 0
      ? [
          {
            kind: 'stacked',
            title: 'Line Quality & Rework Balance',
            subtitle: 'QC breakdown across active bundles on assigned production lines',
            segments: [
              { label: 'Passed', value: totalPassed, color: SF_PALETTE.green },
              { label: 'Rework', value: totalRework, color: SF_PALETTE.amber },
              { label: 'Rejected', value: totalRejected, color: SF_PALETTE.signalRed },
            ],
          },
        ]
      : [];

  const columns: PdfTableColumn[] = [
    { key: 'barcode', header: 'Bundle Code', widthRatio: 1.25, bold: true },
    { key: 'jobCode', header: 'Job Code', widthRatio: 1.1 },
    { key: 'lineName', header: 'Line', widthRatio: 1.1 },
    { key: 'size', header: 'Size', widthRatio: 0.65 },
    { key: 'color', header: 'Color', widthRatio: 0.9 },
    { key: 'qty', header: 'Qty', widthRatio: 0.72, align: 'right' },
    { key: 'inspected', header: 'Inspected', widthRatio: 0.82, align: 'right' },
    { key: 'passed', header: 'Passed', widthRatio: 0.75, align: 'right' },
    { key: 'rework', header: 'Rework', widthRatio: 0.72, align: 'right' },
    { key: 'rejected', header: 'Rejected', widthRatio: 0.75, align: 'right' },
    { key: 'released', header: 'Released', widthRatio: 0.78, align: 'right' },
  ];

  const rows: PdfTableRow[] = bundles.map((b) => ({
    barcode: b.barcode,
    jobCode: b.job_code,
    lineName: b.line_name || 'Unassigned',
    size: b.size,
    color: b.color,
    qty: formatNumber(b.quantity),
    inspected: formatNumber(b.inspected),
    passed: formatNumber(b.passed),
    rework: formatNumber(b.rework),
    rejected: formatNumber(b.rejected),
    released: formatNumber(b.released),
  }));

  const totalsRow: PdfTableRow | undefined =
    bundles.length > 0
      ? {
          barcode: `Total (${bundles.length})`,
          jobCode: '-',
          lineName: '-',
          size: '-',
          color: '-',
          qty: formatNumber(totalQty),
          inspected: formatNumber(totalInspected),
          passed: formatNumber(totalPassed),
          rework: formatNumber(totalRework),
          rejected: formatNumber(totalRejected),
          released: formatNumber(totalReleased),
        }
      : undefined;

  return {
    meta: baseMeta(
      ctx,
      'Production Line & Bundle WIP Report',
      'Supervisor Line Operations • Bundle Progress & Quality Balances',
      bundles.length,
      'landscape',
    ),
    kpis,
    charts,
    table: {
      sectionTitle: 'Active Bundle & Quality Ledger',
      sectionSubtitle: 'Authoritative bundle quantities and QC inspection balances',
      columns,
      rows,
      totalsRow,
      emptyMessage: 'No active production bundles found for your assigned scope.',
    },
  };
}

export function buildOperatorReportSpec(
  ctx: ReportContextInfo,
  events: OperatorEventRecord[],
): EnterprisePdfReportSpec {
  const totalQty = events.reduce((s, e) => s + Number(e.quantity ?? 0), 0);
  const distinctJobs = new Set(events.map((e) => e.job_code)).size;
  const distinctStages = new Set(events.map((e) => e.stage_code)).size;

  const kpis: PdfKpiCard[] = [
    { label: 'Completed Events', value: formatNumber(events.length), tone: 'brand' },
    { label: 'Total Output Qty', value: formatQty(totalQty), tone: 'green' },
    { label: 'Distinct Jobs', value: formatNumber(distinctJobs), tone: 'brand' },
    { label: 'Stages Executed', value: formatNumber(distinctStages), tone: 'neutral' },
  ];

  const byStage = new Map<string, number>();
  for (const e of events) {
    byStage.set(e.stage_code, (byStage.get(e.stage_code) ?? 0) + Number(e.quantity ?? 0));
  }
  const charts: EnterprisePdfReportSpec['charts'] =
    events.length > 0 && byStage.size > 0
      ? [
          {
            kind: 'bar',
            title: 'Completed Output by Production Stage',
            subtitle: 'Verified stage completion volume by operator (pcs)',
            items: Array.from(byStage.entries())
              .sort((a, b) => b[1] - a[1])
              .slice(0, 6)
              .map(([stage, qty]) => ({
                label: stage,
                value: qty,
                color: SF_PALETTE.royalBlue,
              })),
          },
        ]
      : [];

  const columns: PdfTableColumn[] = [
    { key: 'barcode', header: 'Bundle Code', widthRatio: 1.35, bold: true },
    { key: 'jobCode', header: 'Job Code', widthRatio: 1.1 },
    { key: 'lineName', header: 'Line', widthRatio: 1.05 },
    { key: 'stage', header: 'Stage', widthRatio: 1.15 },
    { key: 'quantity', header: 'Completed Qty', widthRatio: 0.9, align: 'right' },
    { key: 'completedAt', header: 'Completed At', widthRatio: 1.45 },
  ];

  const rows: PdfTableRow[] = events.map((e) => ({
    barcode: e.barcode,
    jobCode: e.job_code,
    lineName: e.line_name || 'Assigned Line',
    stage: e.stage_code,
    quantity: formatNumber(e.quantity),
    completedAt: formatReportTimestamp(e.completed_at, ctx.timezone),
  }));

  const totalsRow: PdfTableRow | undefined =
    events.length > 0
      ? {
          barcode: `Total (${events.length})`,
          jobCode: `${distinctJobs} job(s)`,
          lineName: '-',
          stage: '-',
          quantity: formatNumber(totalQty),
          completedAt: '-',
        }
      : undefined;

  return {
    meta: baseMeta(
      ctx,
      'Individual Operator Production Report',
      'Verified Stage Completion Log & Output Summary',
      events.length,
      'portrait',
    ),
    kpis,
    charts,
    table: {
      sectionTitle: 'Stage Completion Log',
      sectionSubtitle: 'Chronological record of completed bundle stages',
      columns,
      rows,
      totalsRow,
      emptyMessage: 'No stage completion events recorded for your account in this scope.',
    },
  };
}

export function buildQcInspectorReportSpec(
  ctx: ReportContextInfo,
  records: SupervisorBundleRecord[],
): EnterprisePdfReportSpec {
  const totalInspected = records.reduce((s, r) => s + Number(r.inspected ?? 0), 0);
  const totalPassed = records.reduce((s, r) => s + Number(r.passed ?? 0), 0);
  const totalRework = records.reduce((s, r) => s + Number(r.rework ?? 0), 0);
  const totalRejected = records.reduce((s, r) => s + Number(r.rejected ?? 0), 0);
  const totalReleased = records.reduce((s, r) => s + Number(r.released ?? 0), 0);

  const kpis: PdfKpiCard[] = [
    { label: 'Inspected Qty', value: formatQty(totalInspected), tone: 'brand' },
    { label: 'Passed Qty', value: formatQty(totalPassed), tone: 'green' },
    { label: 'Rework Qty', value: formatQty(totalRework), tone: totalRework > 0 ? 'amber' : 'neutral' },
    { label: 'Rejected Qty', value: formatQty(totalRejected), tone: totalRejected > 0 ? 'red' : 'neutral' },
    { label: 'Released Qty', value: formatQty(totalReleased), tone: 'green' },
  ];

  const charts: EnterprisePdfReportSpec['charts'] =
    records.length > 0 && totalInspected > 0
      ? [
          {
            kind: 'stacked',
            title: 'Inspection Outcome Breakdown',
            subtitle: 'Passed vs Rework vs Rejected across audited bundles',
            segments: [
              { label: 'Passed', value: totalPassed, color: SF_PALETTE.green },
              { label: 'Rework', value: totalRework, color: SF_PALETTE.amber },
              { label: 'Rejected', value: totalRejected, color: SF_PALETTE.signalRed },
            ],
          },
        ]
      : [];

  const columns: PdfTableColumn[] = [
    { key: 'barcode', header: 'Bundle Code', widthRatio: 1.3, bold: true },
    { key: 'jobCode', header: 'Job Code', widthRatio: 1.1 },
    { key: 'size', header: 'Size', widthRatio: 0.65 },
    { key: 'color', header: 'Color', widthRatio: 0.95 },
    { key: 'qty', header: 'Bundle Qty', widthRatio: 0.8, align: 'right' },
    { key: 'inspected', header: 'Inspected', widthRatio: 0.82, align: 'right' },
    { key: 'passed', header: 'Passed', widthRatio: 0.78, align: 'right' },
    { key: 'rework', header: 'Rework', widthRatio: 0.75, align: 'right' },
    { key: 'rejected', header: 'Rejected', widthRatio: 0.78, align: 'right' },
    { key: 'released', header: 'Released', widthRatio: 0.8, align: 'right' },
  ];

  const rows: PdfTableRow[] = records.map((r) => ({
    barcode: r.barcode,
    jobCode: r.job_code,
    size: r.size,
    color: r.color,
    qty: formatNumber(r.quantity),
    inspected: formatNumber(r.inspected),
    passed: formatNumber(r.passed),
    rework: formatNumber(r.rework),
    rejected: formatNumber(r.rejected),
    released: formatNumber(r.released),
  }));

  const totalsRow: PdfTableRow | undefined =
    records.length > 0
      ? {
          barcode: `Total (${records.length})`,
          jobCode: '-',
          size: '-',
          color: '-',
          qty: formatNumber(records.reduce((s, r) => s + Number(r.quantity ?? 0), 0)),
          inspected: formatNumber(totalInspected),
          passed: formatNumber(totalPassed),
          rework: formatNumber(totalRework),
          rejected: formatNumber(totalRejected),
          released: formatNumber(totalReleased),
        }
      : undefined;

  return {
    meta: baseMeta(
      ctx,
      'Quality Inspection & Release Report',
      'QC Balance Audit • Inspected = Passed + Rework + Rejected',
      records.length,
      'landscape',
    ),
    kpis,
    charts,
    table: {
      sectionTitle: 'Bundle Inspection & Release Ledger',
      sectionSubtitle: 'Authoritative quality balances for assigned inspection jobs',
      columns,
      rows,
      totalsRow,
      emptyMessage: 'No quality inspection records found for your assigned jobs.',
    },
  };
}

export function buildStoreDispatchReportSpec(
  ctx: ReportContextInfo,
  manifests: DispatchManifestRecord[],
): EnterprisePdfReportSpec {
  const totalCartons = manifests.reduce((s, m) => s + Number(m.cartons ?? 0), 0);
  const totalQty = manifests.reduce((s, m) => s + Number(m.quantity ?? 0), 0);
  const dispatchedCount = manifests.filter((m) => Boolean(m.dispatched_at)).length;
  const approvedPending = manifests.filter((m) => Boolean(m.approved_at) && !m.dispatched_at).length;
  const awaitingApproval = manifests.length - dispatchedCount - approvedPending;

  const kpis: PdfKpiCard[] = [
    { label: 'Total Manifests', value: formatNumber(manifests.length), tone: 'brand' },
    { label: 'Dispatched', value: formatNumber(dispatchedCount), tone: 'green' },
    { label: 'Pending Dispatch', value: formatNumber(manifests.length - dispatchedCount), sublabel: `${formatNumber(approvedPending)} approved`, tone: manifests.length - dispatchedCount > 0 ? 'amber' : 'neutral' },
    { label: 'Total Cartons', value: formatNumber(totalCartons), tone: 'brand' },
    { label: 'Total Quantity', value: formatQty(totalQty), tone: 'green' },
  ];

  const charts: EnterprisePdfReportSpec['charts'] =
    manifests.length > 0
      ? [
          {
            kind: 'stacked',
            title: 'Shipment Manifest Status Breakdown',
            subtitle: 'Dispatched vs Approved-Pending vs Awaiting Approval',
            segments: [
              { label: 'Dispatched', value: dispatchedCount, color: SF_PALETTE.green },
              { label: 'Approved Pending', value: approvedPending, color: SF_PALETTE.royalBlue },
              { label: 'Pending Approval', value: awaitingApproval, color: SF_PALETTE.amber },
            ],
          },
        ]
      : [];

  const columns: PdfTableColumn[] = [
    { key: 'gatePass', header: 'Gate Pass', widthRatio: 1.15, bold: true },
    { key: 'carrier', header: 'Carrier', widthRatio: 1.1 },
    { key: 'vehicle', header: 'Vehicle', widthRatio: 0.95 },
    { key: 'seal', header: 'Seal No.', widthRatio: 0.85 },
    { key: 'destination', header: 'Destination', widthRatio: 1.35 },
    { key: 'cartons', header: 'Cartons', widthRatio: 0.7, align: 'right' },
    { key: 'quantity', header: 'Total Qty', widthRatio: 0.82, align: 'right' },
    { key: 'status', header: 'Dispatch Status', widthRatio: 1.0, isStatus: true },
    { key: 'dispatchedAt', header: 'Dispatched At', widthRatio: 1.35 },
  ];

  const rows: PdfTableRow[] = manifests.map((m) => ({
    gatePass: m.gate_pass || 'Unissued',
    carrier: m.carrier,
    vehicle: m.vehicle,
    seal: m.seal || '-',
    destination: m.destination,
    cartons: formatNumber(m.cartons),
    quantity: formatNumber(m.quantity),
    status: m.dispatched_at ? 'Dispatched' : m.approved_at ? 'Active' : 'Pending',
    dispatchedAt: m.dispatched_at ? formatReportTimestamp(m.dispatched_at, ctx.timezone) : m.approved_at ? 'Approved / Ready' : 'Pending',
  }));

  const totalsRow: PdfTableRow | undefined =
    manifests.length > 0
      ? {
          gatePass: `Total (${manifests.length})`,
          carrier: '-',
          vehicle: '-',
          seal: '-',
          destination: '-',
          cartons: formatNumber(totalCartons),
          quantity: formatNumber(totalQty),
          status: '-',
          dispatchedAt: '-',
        }
      : undefined;

  return {
    meta: baseMeta(
      ctx,
      'Inventory & Dispatch Manifest Report',
      'Shipment Manifests, Gate Passes & Outbound Logistics Ledger',
      manifests.length,
      'landscape',
    ),
    kpis,
    charts,
    table: {
      sectionTitle: 'Shipment & Gate Pass Ledger',
      sectionSubtitle: 'Authorized outbound manifests and carton quantities',
      columns,
      rows,
      totalsRow,
      emptyMessage: 'No shipment manifests found for your authorized factory scope.',
    },
  };
}

export function buildPackingStaffReportSpec(
  ctx: ReportContextInfo,
  cartons: PackingCartonRecord[],
): EnterprisePdfReportSpec {
  const totalQty = cartons.reduce((s, c) => s + Number(c.quantity ?? 0), 0);
  const dispatchedCount = cartons.filter((c) => Boolean(c.dispatched_at)).length;
  const storeReceivedOnly = cartons.filter((c) => Boolean(c.received_at) && !c.dispatched_at).length;
  const pendingHandover = cartons.length - dispatchedCount - storeReceivedOnly;

  const kpis: PdfKpiCard[] = [
    { label: 'Total Cartons', value: formatNumber(cartons.length), tone: 'brand' },
    { label: 'Packed Quantity', value: formatQty(totalQty), tone: 'green' },
    { label: 'Store Received', value: formatNumber(storeReceivedOnly + dispatchedCount), tone: 'brand' },
    { label: 'Dispatched', value: formatNumber(dispatchedCount), tone: 'green' },
    { label: 'Pending Handover', value: formatNumber(pendingHandover), tone: pendingHandover > 0 ? 'amber' : 'neutral' },
  ];

  const charts: EnterprisePdfReportSpec['charts'] =
    cartons.length > 0
      ? [
          {
            kind: 'stacked',
            title: 'Carton Handover Progress',
            subtitle: 'Packed cartons across Store Receipt and Dispatch stages',
            segments: [
              { label: 'Dispatched', value: dispatchedCount, color: SF_PALETTE.green },
              { label: 'Store Received', value: storeReceivedOnly, color: SF_PALETTE.royalBlue },
              { label: 'Pending Handover', value: pendingHandover, color: SF_PALETTE.amber },
            ],
          },
        ]
      : [];

  const columns: PdfTableColumn[] = [
    { key: 'barcode', header: 'Carton Barcode', widthRatio: 1.35, bold: true },
    { key: 'jobCode', header: 'Job Code', widthRatio: 1.0 },
    { key: 'size', header: 'Size', widthRatio: 0.6 },
    { key: 'color', header: 'Color', widthRatio: 0.85 },
    { key: 'quantity', header: 'Qty', widthRatio: 0.65, align: 'right' },
    { key: 'storeStatus', header: 'Store Receipt', widthRatio: 1.0, isStatus: true },
    { key: 'dispatchStatus', header: 'Dispatch', widthRatio: 0.95, isStatus: true },
    { key: 'gatePass', header: 'Gate Pass', widthRatio: 1.0 },
  ];

  const rows: PdfTableRow[] = cartons.map((c) => ({
    barcode: c.barcode,
    jobCode: c.job_code,
    size: c.size,
    color: c.color,
    quantity: formatNumber(c.quantity),
    storeStatus: c.received_at ? 'Received' : 'Pending',
    dispatchStatus: c.dispatched_at ? 'Dispatched' : 'Pending',
    gatePass: c.gate_pass || '-',
  }));

  const totalsRow: PdfTableRow | undefined =
    cartons.length > 0
      ? {
          barcode: `Total (${cartons.length})`,
          jobCode: '-',
          size: '-',
          color: '-',
          quantity: formatNumber(totalQty),
          storeStatus: '-',
          dispatchStatus: '-',
          gatePass: '-',
        }
      : undefined;

  return {
    meta: baseMeta(
      ctx,
      'Packing Operations & Carton Handover Report',
      'Carton Manifests, Store Receipt & Gate Pass Traceability',
      cartons.length,
      'portrait',
    ),
    kpis,
    charts,
    table: {
      sectionTitle: 'Packed Carton Ledger',
      sectionSubtitle: 'Carton-level packing quantities and downstream store/dispatch handover',
      columns,
      rows,
      totalsRow,
      emptyMessage: 'No packed cartons found for your authorized scope.',
    },
  };
}
