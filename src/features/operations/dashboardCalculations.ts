import type { Bundle, Job } from '../../core/types';
import { getLocalDateIso } from '../../utils/formatters';

export type DashboardDateRange = 'all' | 'today' | '7d' | '30d';

export interface SafeRate {
  pct: number | null;
  barPct: number;
  display: string;
}

export function computeSafeRate(numerator: number, denominator: number): SafeRate {
  if (
    typeof numerator !== 'number' ||
    typeof denominator !== 'number' ||
    !Number.isFinite(numerator) ||
    !Number.isFinite(denominator) ||
    numerator < 0 ||
    denominator <= 0
  ) {
    return { pct: null, barPct: 0, display: '—' };
  }
  const pct = Math.round((numerator / denominator) * 100);
  return {
    pct,
    barPct: Math.max(0, Math.min(100, pct)),
    display: `${pct}%`,
  };
}

export interface OperatorBundleBreakdown {
  id: string;
  bundleCode: string;
  jobCode: string;
  styleName: string;
  size: string;
  color: string;
  currentStage: string;
  qty: number;
  completed: number;
  rework: number;
  remaining: number;
  pct: number | null;
  pctDisplay: string;
}

export interface OperatorStats {
  bundleCount: number;
  totalQty: number;
  completedQty: number;
  personalCompletedQty: number;
  reworkQty: number;
  remainingQty: number;
  completionRate: SafeRate;
  stageTotals: {
    cutting: number;
    sewing: number;
    kaja: number;
    ironing: number;
    rework: number;
    readyQc: number;
  };
  bundleBreakdowns: OperatorBundleBreakdown[];
}

export function computeOperatorBundleStats(bundles: readonly Bundle[]): OperatorStats {
  let totalQty = 0;
  let completedQty = 0;
  let personalCompletedQty = 0;
  let reworkQty = 0;
  let remainingQty = 0;

  const stageTotals = {
    cutting: 0,
    sewing: 0,
    kaja: 0,
    ironing: 0,
    rework: 0,
    readyQc: 0,
  };

  const bundleBreakdowns: OperatorBundleBreakdown[] = bundles.map((b) => {
    const qty = Math.max(0, Number(b.quantity ?? 0));
    const rework = Math.min(qty, Math.max(0, Number(b.reworkQty ?? 0)));
    const rawCompleted = Math.max(0, Number(b.completedQty ?? 0));
    // Rework pieces are held for rectification, so clean completed cannot overlap with pending rework.
    const completed = Math.min(rawCompleted, Math.max(0, qty - rework));
    const remaining = Math.max(0, qty - completed - rework);
    const personal =
      b.personalCompletedQty !== null && b.personalCompletedQty !== undefined
        ? Math.min(qty, Math.max(0, Number(b.personalCompletedQty)))
        : completed;
    const rate = computeSafeRate(completed, qty);

    totalQty += qty;
    completedQty += completed;
    personalCompletedQty += personal;
    reworkQty += rework;
    remainingQty += remaining;

    const st = `${b.status ?? ''} ${b.currentStage ?? ''}`.toLowerCase();
    if (rework > 0 || b.status === 'rework') stageTotals.rework += qty;
    else if (st.includes('cut')) stageTotals.cutting += qty;
    else if (st.includes('kaja') || st.includes('button')) stageTotals.kaja += qty;
    else if (st.includes('iron')) stageTotals.ironing += qty;
    else if (st.includes('qc') || st.includes('pack') || st.includes('complete')) stageTotals.readyQc += qty;
    else stageTotals.sewing += qty;

    return {
      id: b.id,
      bundleCode: b.bundleCode,
      jobCode: b.jobCode,
      styleName: b.styleName || b.jobCode,
      size: b.size || '',
      color: b.color || '',
      currentStage: b.currentStage || b.status || 'Production',
      qty,
      completed,
      rework,
      remaining,
      pct: rate.pct,
      pctDisplay: rate.display,
    };
  });

  return {
    bundleCount: bundles.length,
    totalQty,
    completedQty,
    personalCompletedQty,
    reworkQty,
    remainingQty,
    completionRate: computeSafeRate(completedQty, totalQty),
    stageTotals,
    bundleBreakdowns,
  };
}

export interface PackingReleaseStats {
  released: number;
  packedWithinRelease: number;
  packableBalance: number;
  overPackedAnomaly: number;
  packProgressRate: SafeRate;
  quarantinedRework: number;
  quarantinedRejected: number;
  quarantinedTotal: number;
}

export function computePackingReleaseStats(input: {
  released: number;
  packed: number;
  rework: number;
  rejected: number;
}): PackingReleaseStats {
  const released = Math.max(0, Number(input.released ?? 0));
  const packedRaw = Math.max(0, Number(input.packed ?? 0));
  const packedWithinRelease = Math.min(released, packedRaw);
  const packableBalance = Math.max(0, released - packedWithinRelease);
  const overPackedAnomaly = Math.max(0, packedRaw - released);
  const quarantinedRework = Math.max(0, Number(input.rework ?? 0));
  const quarantinedRejected = Math.max(0, Number(input.rejected ?? 0));

  return {
    released,
    packedWithinRelease,
    packableBalance,
    overPackedAnomaly,
    packProgressRate: computeSafeRate(packedRaw, released),
    quarantinedRework,
    quarantinedRejected,
    quarantinedTotal: quarantinedRework + quarantinedRejected,
  };
}

export interface OrderBookCategories {
  totalJobs: number;
  activeOnTrack: number;
  highRisk: number;
  draft: number;
  other: number;
}

export function getTargetDateWindow(
  range: DashboardDateRange,
  referenceDate: string = getLocalDateIso(),
): { targetFrom?: string; targetTo?: string } {
  if (range === 'all') return {};
  const baseMs = Date.parse(`${referenceDate}T00:00:00Z`);
  if (Number.isNaN(baseMs)) return {};
  const days = range === 'today' ? 0 : range === '7d' ? 7 : 30;
  const end = new Date(baseMs + days * 86_400_000).toISOString().slice(0, 10);
  return { targetFrom: referenceDate, targetTo: end };
}

export function filterJobsForScope(
  jobs: readonly Job[],
  factoryId: string,
  dateRange: DashboardDateRange,
  referenceDate: string = getLocalDateIso(),
): Job[] {
  const { targetFrom, targetTo } = getTargetDateWindow(dateRange, referenceDate);
  return jobs.filter((job) => {
    if (factoryId !== 'all' && job.factoryId !== factoryId) return false;
    if (targetFrom && job.targetDate < targetFrom) return false;
    if (targetTo && job.targetDate > targetTo) return false;
    return true;
  });
}

export function computeMdOrderBookCategories(input: {
  metrics: { jobs: number; activeJobs: number; drafts: number; pastTarget: number };
  jobs?: readonly Job[];
  referenceDate?: string;
}): OrderBookCategories {
  const ref = input.referenceDate ?? getLocalDateIso();
  if (input.jobs && input.jobs.length > 0) {
    const nonCancelled = input.jobs.filter((j) => j.status !== 'cancelled');
    let activeOnTrack = 0;
    let highRisk = 0;
    let draft = 0;
    let other = 0;
    for (const j of nonCancelled) {
      const isOverdue = (j.status === 'active' || j.status === 'on-hold') && j.targetDate < ref;
      if (j.status === 'draft') draft += 1;
      else if (isOverdue || j.status === 'on-hold') highRisk += 1;
      else if (j.status === 'active') activeOnTrack += 1;
      else other += 1;
    }
    return {
      totalJobs: nonCancelled.length,
      activeOnTrack,
      highRisk,
      draft,
      other,
    };
  }

  const totalJobs = Math.max(0, input.metrics.jobs);
  const draft = Math.min(totalJobs, Math.max(0, input.metrics.drafts));
  const nonDraftCapacity = Math.max(0, totalJobs - draft);
  const highRisk = Math.min(nonDraftCapacity, Math.max(0, input.metrics.pastTarget));
  const activeOnTrack = Math.min(
    Math.max(0, nonDraftCapacity - highRisk),
    Math.max(0, input.metrics.activeJobs - highRisk),
  );
  const other = Math.max(0, totalJobs - draft - highRisk - activeOnTrack);

  return {
    totalJobs,
    activeOnTrack,
    highRisk,
    draft,
    other,
  };
}

export interface LineCapacityScale {
  scaleMax: number;
  hasOverload: boolean;
  items: Array<{
    lineId: string;
    lineName: string;
    loadPercent: number;
    status: 'overloaded' | 'spare_capacity' | 'balanced';
    effectiveOperators: number;
    presentOperators: number;
    stoppedMachines: number;
    isOverloaded: boolean;
  }>;
}

export function computeLineCapacityScale(
  lines: ReadonlyArray<{
    lineId: string;
    lineName: string;
    loadPercent: number;
    status: 'overloaded' | 'spare_capacity' | 'balanced';
    effectiveOperators: number;
    presentOperators: number;
    stoppedMachines: number;
  }>,
): LineCapacityScale {
  const maxLoad = lines.reduce((m, l) => Math.max(m, Number(l.loadPercent ?? 0)), 100);
  return {
    scaleMax: Math.max(100, Math.ceil(maxLoad)),
    hasOverload: lines.some((l) => l.loadPercent > 100 || l.status === 'overloaded'),
    items: lines.map((l) => ({
      ...l,
      loadPercent: Number(l.loadPercent ?? 0),
      isOverloaded: Number(l.loadPercent ?? 0) > 100 || l.status === 'overloaded',
    })),
  };
}

export function computeStoreReadiness(cartons: ReadonlyArray<{ dispatchedAt?: string | null; approvedAt?: string | null; status?: string }>) {
  const total = cartons.length;
  const readyOrDispatched = cartons.filter((c) => {
    if (c.status) return c.status === 'sealed' || c.status === 'dispatched';
    return Boolean(c.approvedAt || c.dispatchedAt);
  }).length;
  return {
    total,
    readyOrDispatched,
    rate: computeSafeRate(readyOrDispatched, total),
  };
}

export function computeDemoWipAgingBands(
  bundles: readonly Bundle[],
  referenceDate: string = '2026-11-23',
): { '<4h': number; '4-12h': number; '12-24h': number; '>24h': number } {
  const refMs = Date.parse(`${referenceDate}T12:00:00Z`);
  const bands = { '<4h': 0, '4-12h': 0, '12-24h': 0, '>24h': 0 };
  for (const b of bundles) {
    if (b.status === 'packed') continue;
    const wip = Math.max(0, b.quantity - Math.min(b.quantity, b.completedQty)) || b.reworkQty;
    const qty = wip > 0 ? wip : b.quantity;
    const cutMs = Date.parse(`${b.cuttingDate}T08:00:00Z`);
    const hours = Number.isNaN(cutMs) ? 12 : Math.max(0, (refMs - cutMs) / 3_600_000);
    if (hours < 4) bands['<4h'] += qty;
    else if (hours < 12) bands['4-12h'] += qty;
    else if (hours <= 24) bands['12-24h'] += qty;
    else bands['>24h'] += qty;
  }
  return bands;
}

export function computeDemoLineLoads(jobs: readonly Job[]) {
  const lines = jobs.slice(0, 4).map((job) => {
    const remainingQty = Math.max(0, job.orderQuantity - job.packingQty);
    const effCapacityMins = 20 * 480 * (Math.max(1, job.efficiency) / 100);
    const reqMins = remainingQty * Math.max(1, job.samValue);
    const loadPercent = effCapacityMins > 0 ? Number(((reqMins / effCapacityMins) * 100).toFixed(1)) : 0;
    const status: 'overloaded' | 'spare_capacity' | 'balanced' =
      loadPercent > 100 ? 'overloaded' : loadPercent < 70 ? 'spare_capacity' : 'balanced';
    return {
      lineId: job.id,
      lineName: `${job.lineName || 'Line'} · ${job.jobCode}`,
      loadPercent,
      status,
      effectiveOperators: 20,
      presentOperators: 20,
      stoppedMachines: 0,
      efficiency: job.efficiency,
      styleName: job.styleName || job.buyerName,
    };
  });
  return {
    ...computeLineCapacityScale(lines),
    raw: lines,
  };
}

export function computeSamHourlyPace(totalSam: number, efficiencyPercent = 100): number | null {
  if (!Number.isFinite(totalSam) || totalSam <= 0) return null;
  const eff = Math.max(0, efficiencyPercent) / 100;
  return Number(((60 / totalSam) * eff).toFixed(1));
}

export function computeWeightedLineEfficiency(
  lines: ReadonlyArray<{
    presentOperators?: number | null;
    shiftMinutes?: number | null;
    efficiencyPercent?: number | null;
  }>,
): number | null {
  let weightedSum = 0;
  let totalMinutes = 0;
  for (const line of lines) {
    if (
      line.presentOperators === null ||
      line.presentOperators === undefined ||
      line.efficiencyPercent === null ||
      line.efficiencyPercent === undefined
    ) {
      continue;
    }
    const ops = Number(line.presentOperators);
    const mins = line.shiftMinutes === undefined || line.shiftMinutes === null ? 480 : Number(line.shiftMinutes);
    const eff = Number(line.efficiencyPercent);
    if (!Number.isFinite(ops) || !Number.isFinite(mins) || !Number.isFinite(eff) || ops < 0 || mins < 0 || eff < 0) {
      return null;
    }
    if (ops === 0 || mins === 0) {
      continue;
    }
    const weight = ops * mins;
    weightedSum += weight * eff;
    totalMinutes += weight;
  }
  if (totalMinutes <= 0) return null;
  return Math.round(weightedSum / totalMinutes);
}

export function formatCurrencyAmount(amount: number, currency?: string | null): string {
  if (!Number.isFinite(amount)) return '—';
  const normalizedCode = currency?.trim().toUpperCase();
  const formattedNumber = Number(amount).toLocaleString(
    normalizedCode === 'INR' ? 'en-IN' : undefined,
    { maximumFractionDigits: 2 },
  );
  if (!normalizedCode) {
    return formattedNumber;
  }
  const symbols: Record<string, string> = { INR: '₹', USD: '$', EUR: '€', GBP: '£' };
  const prefix = symbols[normalizedCode] ?? `${normalizedCode} `;
  return `${prefix}${formattedNumber}`;
}

export type FabricMeasurementUnit = 'piece' | 'millimeter' | 'meter' | 'yard' | 'gram' | 'kilogram';
export type FabricBaseUnit = 'piece' | 'millimeter' | 'gram';

const FABRIC_UNIT_DIMENSION: Record<FabricMeasurementUnit, FabricBaseUnit> = {
  piece: 'piece',
  millimeter: 'millimeter',
  meter: 'millimeter',
  yard: 'millimeter',
  gram: 'gram',
  kilogram: 'gram',
};

const FABRIC_UNIT_TO_BASE_RATIONAL: Record<FabricMeasurementUnit, { num: number; den: number }> = {
  piece: { num: 1, den: 1 },
  millimeter: { num: 1, den: 1 },
  meter: { num: 1000, den: 1 },
  yard: { num: 9144, den: 10 },
  gram: { num: 1, den: 1 },
  kilogram: { num: 1000, den: 1 },
};

export const MAX_FABRIC_SOURCE_DECIMALS = 3;

function hasAtMostDecimals(value: number, maxDecimals: number): boolean {
  if (!Number.isFinite(value)) return false;
  const scale = Math.pow(10, maxDecimals);
  const scaled = value * scale;
  return Math.abs(scaled - Math.round(scaled)) <= 1e-6;
}

/**
 * Exact 6-decimal integer-scaled conversion (1 base unit = 1,000,000 micro-units) matching
 * backend `toMicroBaseUnits` and PostgreSQL `convert_to_base_unit_qty`.
 */
export function toMicroBaseUnitsExact(
  quantity: number,
  fromUnit: string,
  targetBaseUnit: string,
): number | null {
  if (typeof quantity !== 'number' || !Number.isFinite(quantity) || quantity < 0 || !hasAtMostDecimals(quantity, 6)) {
    return null;
  }
  const fromKey = fromUnit.trim().toLowerCase() as FabricMeasurementUnit;
  const targetKey = targetBaseUnit.trim().toLowerCase() as FabricBaseUnit;
  const fromDim = FABRIC_UNIT_DIMENSION[fromKey];
  const targetDim = FABRIC_UNIT_DIMENSION[targetKey];
  if (!fromDim || !targetDim || targetDim !== targetKey || fromDim !== targetDim) return null;
  const qtyMicro = Math.round(quantity * 1_000_000);
  const { num, den } = FABRIC_UNIT_TO_BASE_RATIONAL[fromKey];
  return (qtyMicro * num) / den;
}

export function validateFabricLotAllocation(params: {
  issuedQty: number;
  baseUnit: string;
  existingAllocations: ReadonlyArray<{ quantity: number; unit: string }>;
  requestedQty: number;
  requestedUnit: string;
}): {
  valid: boolean;
  reason?: string;
  convertedRequestedBaseQty: number | null;
  remainingBaseQtyAfter: number | null;
} {
  if (!Number.isFinite(params.requestedQty) || params.requestedQty <= 0) {
    return { valid: false, reason: 'Allocation quantity must be positive', convertedRequestedBaseQty: null, remainingBaseQtyAfter: null };
  }
  if (!hasAtMostDecimals(params.requestedQty, MAX_FABRIC_SOURCE_DECIMALS)) {
    return {
      valid: false,
      reason: 'Allocation quantity supports at most 3 decimal places to match numeric(14,3) storage',
      convertedRequestedBaseQty: null,
      remainingBaseQtyAfter: null,
    };
  }
  const issuedMicro = toMicroBaseUnitsExact(params.issuedQty, params.baseUnit, params.baseUnit);
  const reqMicro = toMicroBaseUnitsExact(params.requestedQty, params.requestedUnit, params.baseUnit);
  if (issuedMicro === null || reqMicro === null) {
    return { valid: false, reason: 'Incompatible measurement units', convertedRequestedBaseQty: null, remainingBaseQtyAfter: null };
  }
  let usedMicro = 0;
  for (const alloc of params.existingAllocations) {
    if (!hasAtMostDecimals(alloc.quantity, MAX_FABRIC_SOURCE_DECIMALS)) {
      return {
        valid: false,
        reason: 'Existing allocation source quantity exceeds 3 decimal places',
        convertedRequestedBaseQty: null,
        remainingBaseQtyAfter: null,
      };
    }
    const micro = toMicroBaseUnitsExact(alloc.quantity, alloc.unit, params.baseUnit);
    if (micro === null) {
      return { valid: false, reason: 'Invalid existing allocation unit', convertedRequestedBaseQty: null, remainingBaseQtyAfter: null };
    }
    usedMicro += micro;
  }
  const remainingMicro = issuedMicro - usedMicro - reqMicro;
  return {
    valid: remainingMicro >= 0,
    ...(remainingMicro < 0 ? { reason: 'Allocation exceeds remaining issued material balance' } : {}),
    convertedRequestedBaseQty: reqMicro / 1_000_000,
    remainingBaseQtyAfter: remainingMicro / 1_000_000,
  };
}
