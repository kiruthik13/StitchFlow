import type { Bundle, Job } from '../../src/core/types';
import {
  computeDemoLineLoads,
  computeDemoWipAgingBands,
  computeLineCapacityScale,
  computeMdOrderBookCategories,
  computeOperatorBundleStats,
  computePackingReleaseStats,
  computeSafeRate,
  computeSamHourlyPace,
  computeStoreReadiness,
  computeWeightedLineEfficiency,
  filterJobsForScope,
  formatCurrencyAmount,
  getTargetDateWindow,
} from '../../src/features/operations/dashboardCalculations';

describe('Dashboard chart calculation verification', () => {
  it('handles zero denominators and uncapped percentages accurately', () => {
    expect(computeSafeRate(0, 0)).toEqual({ pct: null, barPct: 0, display: '—' });
    expect(computeSafeRate(25, 0)).toEqual({ pct: null, barPct: 0, display: '—' });
    expect(computeSafeRate(45, 100)).toEqual({ pct: 45, barPct: 45, display: '45%' });
    expect(computeSafeRate(112, 100)).toEqual({ pct: 112, barPct: 100, display: '112%' });
  });

  it('enforces identical assigned-bundle denominator and mutually exclusive operator piece distribution', () => {
    const bundles: Bundle[] = [
      {
        id: 'b1',
        bundleCode: 'BND-1001',
        jobId: 'j1',
        jobCode: 'JOB-1001',
        styleName: 'Polo',
        size: 'M',
        color: 'Navy',
        quantity: 100,
        status: 'qc-pending',
        lineId: 'l1',
        lineName: 'Line 1',
        cuttingDate: '2026-11-27',
        currentStage: 'QC',
        completedQty: 100,
        reworkQty: 0,
        rejectedQty: 0,
      },
      {
        id: 'b2',
        bundleCode: 'BND-1002',
        jobId: 'j1',
        jobCode: 'JOB-1001',
        styleName: 'Polo',
        size: 'M',
        color: 'White',
        quantity: 100,
        status: 'sewing',
        lineId: 'l1',
        lineName: 'Line 1',
        cuttingDate: '2026-11-27',
        currentStage: 'sewing-out',
        completedQty: 0,
        reworkQty: 0,
        rejectedQty: 0,
      },
      {
        id: 'b3',
        bundleCode: 'BND-1003',
        jobId: 'j2',
        jobCode: 'JOB-1002',
        styleName: 'Chino',
        size: '32',
        color: 'Khaki',
        quantity: 100,
        status: 'rework',
        lineId: 'l2',
        lineName: 'Line 2',
        cuttingDate: '2026-11-30',
        currentStage: 'ironing',
        completedQty: 98,
        reworkQty: 6,
        rejectedQty: 3,
      },
      {
        id: 'b4',
        bundleCode: 'BND-1004',
        jobId: 'j2',
        jobCode: 'JOB-1002',
        styleName: 'Chino',
        size: '34',
        color: 'Olive',
        quantity: 50,
        status: 'sewing',
        lineId: 'l2',
        lineName: 'Line 2',
        cuttingDate: '2026-11-30',
        currentStage: 'sewing-out',
        completedQty: 0,
        reworkQty: 0,
        rejectedQty: 0,
      },
    ];

    const stats = computeOperatorBundleStats(bundles);
    expect(stats.totalQty).toBe(350);
    expect(stats.completedQty).toBe(194);
    expect(stats.reworkQty).toBe(6);
    expect(stats.remainingQty).toBe(150);
    expect(stats.completedQty + stats.reworkQty + stats.remainingQty).toBe(stats.totalQty);
    expect(stats.completionRate.display).toBe('55%');

    const stageSum =
      stats.stageTotals.cutting +
      stats.stageTotals.sewing +
      stats.stageTotals.kaja +
      stats.stageTotals.ironing +
      stats.stageTotals.rework +
      stats.stageTotals.readyQc;
    expect(stageSum).toBe(stats.totalQty);

    const empty = computeOperatorBundleStats([]);
    expect(empty.totalQty).toBe(0);
    expect(empty.completionRate.display).toBe('—');
  });

  it('keeps Packed + Packable Balance equal to Released and isolates Quarantined stock', () => {
    const stats = computePackingReleaseStats({
      released: 120,
      packed: 51,
      rework: 9,
      rejected: 11,
    });

    expect(stats.packedWithinRelease + stats.packableBalance).toBe(stats.released);
    expect(stats.packedWithinRelease).toBe(51);
    expect(stats.packableBalance).toBe(69);
    expect(stats.overPackedAnomaly).toBe(0);
    expect(stats.quarantinedTotal).toBe(20);
    expect(stats.packProgressRate.display).toBe('43%');

    const anomaly = computePackingReleaseStats({ released: 100, packed: 108, rework: 4, rejected: 1 });
    expect(anomaly.packedWithinRelease + anomaly.packableBalance).toBe(100);
    expect(anomaly.packableBalance).toBe(0);
    expect(anomaly.overPackedAnomaly).toBe(8);
  });

  it('reconciles MD Order Book Health categories and target date windows to totalJobs', () => {
    const jobs: Job[] = [
      {
        id: '1',
        jobCode: 'J-1',
        factoryId: 'f1',
        factoryName: 'F1',
        buyerId: 'b1',
        buyerName: 'B1',
        styleId: 's1',
        styleName: 'S1',
        orderQuantity: 100,
        status: 'active',
        startDate: '2026-11-01',
        targetDate: '2026-12-10',
        lineId: 'l1',
        lineName: 'L1',
        colors: ['Navy'],
        sizes: ['M'],
        cuttingQty: 50,
        sewingOutQty: 40,
        packingQty: 20,
        reworkQty: 1,
        rejectedQty: 0,
        pendingQcQty: 10,
        efficiency: 80,
        samValue: 15,
      },
      {
        id: '2',
        jobCode: 'J-2',
        factoryId: 'f1',
        factoryName: 'F1',
        buyerId: 'b1',
        buyerName: 'B1',
        styleId: 's1',
        styleName: 'S1',
        orderQuantity: 100,
        status: 'active',
        startDate: '2026-11-01',
        targetDate: '2026-11-20',
        lineId: 'l1',
        lineName: 'L1',
        colors: ['Navy'],
        sizes: ['M'],
        cuttingQty: 50,
        sewingOutQty: 40,
        packingQty: 20,
        reworkQty: 1,
        rejectedQty: 0,
        pendingQcQty: 10,
        efficiency: 80,
        samValue: 15,
      },
      {
        id: '3',
        jobCode: 'J-3',
        factoryId: 'f1',
        factoryName: 'F1',
        buyerId: 'b1',
        buyerName: 'B1',
        styleId: 's1',
        styleName: 'S1',
        orderQuantity: 100,
        status: 'draft',
        startDate: '2026-11-01',
        targetDate: '2026-12-15',
        lineId: 'l1',
        lineName: 'L1',
        colors: ['Navy'],
        sizes: ['M'],
        cuttingQty: 0,
        sewingOutQty: 0,
        packingQty: 0,
        reworkQty: 0,
        rejectedQty: 0,
        pendingQcQty: 0,
        efficiency: 80,
        samValue: 15,
      },
      {
        id: '4',
        jobCode: 'J-4',
        factoryId: 'f2',
        factoryName: 'F2',
        buyerId: 'b1',
        buyerName: 'B1',
        styleId: 's1',
        styleName: 'S1',
        orderQuantity: 100,
        status: 'completed',
        startDate: '2026-10-01',
        targetDate: '2026-10-20',
        lineId: 'l2',
        lineName: 'L2',
        colors: ['Navy'],
        sizes: ['M'],
        cuttingQty: 100,
        sewingOutQty: 100,
        packingQty: 100,
        reworkQty: 0,
        rejectedQty: 0,
        pendingQcQty: 0,
        efficiency: 90,
        samValue: 15,
      },
    ];

    const categories = computeMdOrderBookCategories({
      metrics: { jobs: 4, activeJobs: 2, drafts: 1, pastTarget: 1 },
      jobs,
      referenceDate: '2026-12-02',
    });
    expect(categories).toEqual({
      totalJobs: 4,
      activeOnTrack: 1,
      highRisk: 1,
      draft: 1,
      other: 1,
    });
    expect(categories.activeOnTrack + categories.highRisk + categories.draft + categories.other).toBe(
      categories.totalJobs,
    );

    const fallback = computeMdOrderBookCategories({
      metrics: { jobs: 6, activeJobs: 3, drafts: 2, pastTarget: 2 },
    });
    expect(fallback.activeOnTrack + fallback.highRisk + fallback.draft + fallback.other).toBe(fallback.totalJobs);

    expect(getTargetDateWindow('7d', '2026-12-05')).toEqual({
      targetFrom: '2026-12-05',
      targetTo: '2026-12-12',
    });
    expect(filterJobsForScope(jobs, 'f1', '7d', '2026-12-05').map((j) => j.jobCode)).toEqual(['J-1']);
  });

  it('preserves overloaded line capacities above 100% without misleading caps', () => {
    const scaled = computeLineCapacityScale([
      {
        lineId: 'l1',
        lineName: 'Line 1 (Tops)',
        loadPercent: 42.3,
        status: 'spare_capacity',
        effectiveOperators: 3,
        presentOperators: 23,
        stoppedMachines: 0,
      },
      {
        lineId: 'l2',
        lineName: 'Line 2 (Bottoms)',
        loadPercent: 184.5,
        status: 'overloaded',
        effectiveOperators: 1,
        presentOperators: 22,
        stoppedMachines: 0,
      },
    ]);

    expect(scaled.hasOverload).toBe(true);
    expect(scaled.scaleMax).toBe(185);
    expect(scaled.items[1].loadPercent).toBe(184.5);
    expect(scaled.items[1].isOverloaded).toBe(true);

    const demoLoads = computeDemoLineLoads([
      {
        id: 'j1',
        jobCode: 'J-1',
        factoryId: 'f1',
        factoryName: 'F1',
        buyerId: 'b1',
        buyerName: 'B1',
        styleId: 's1',
        styleName: 'Polo',
        orderQuantity: 2000,
        status: 'active',
        startDate: '2026-11-01',
        targetDate: '2026-12-15',
        lineId: 'l1',
        lineName: 'Line 1',
        colors: ['Navy'],
        sizes: ['M'],
        cuttingQty: 1200,
        sewingOutQty: 800,
        packingQty: 500,
        reworkQty: 0,
        rejectedQty: 0,
        pendingQcQty: 0,
        efficiency: 70,
        samValue: 18,
      },
    ]);
    expect(demoLoads.scaleMax).toBeGreaterThan(100);
    expect(demoLoads.hasOverload).toBe(true);
  });

  it('handles empty carton readiness and deterministic demo WIP aging bands', () => {
    const emptyReadiness = computeStoreReadiness([]);
    expect(emptyReadiness.rate.display).toBe('—');
    expect(emptyReadiness.rate.pct).toBeNull();

    const partialReadiness = computeStoreReadiness([
      { approvedAt: '2026-12-01', dispatchedAt: null },
      { approvedAt: null, dispatchedAt: null },
    ]);
    expect(partialReadiness.rate.display).toBe('50%');

    const bands = computeDemoWipAgingBands(
      [
        {
          id: 'b1',
          bundleCode: 'BND-1',
          jobId: 'j1',
          jobCode: 'J1',
          styleName: 'S1',
          size: 'M',
          color: 'Navy',
          quantity: 24,
          status: 'sewing',
          lineId: 'l1',
          lineName: 'Line 1',
          cuttingDate: '2026-11-23',
          currentStage: 'Sewing',
          completedQty: 18,
          reworkQty: 0,
          rejectedQty: 0,
        },
      ],
      '2026-11-23',
    );
    expect(bands['4-12h']).toBe(6);
  });

  it('computes exact unrounded-intermediate SAM hourly pace, operator-weighted efficiency, and currency formatting', () => {
    expect(computeSamHourlyPace(0, 100)).toBeNull();
    expect(computeSamHourlyPace(-5, 85)).toBeNull();
    expect(computeSamHourlyPace(NaN, 100)).toBeNull();
    expect(computeSamHourlyPace(150, 100)).toBe(0.4);
    expect(computeSamHourlyPace(150, 85)).toBe(0.3);
    expect(computeSamHourlyPace(14.5, 85)).toBe(3.5);

    expect(computeWeightedLineEfficiency([])).toBeNull();
    expect(
      computeWeightedLineEfficiency([{ presentOperators: 0, shiftMinutes: 480, efficiencyPercent: 80 }]),
    ).toBeNull();
    expect(
      computeWeightedLineEfficiency([
        { presentOperators: 20, shiftMinutes: 480, efficiencyPercent: 90 },
        { presentOperators: 5, shiftMinutes: 480, efficiencyPercent: 60 },
      ]),
    ).toBe(84);
    expect(
      computeWeightedLineEfficiency([
        { presentOperators: 10, shiftMinutes: 480, efficiencyPercent: 90 },
        { presentOperators: 10, shiftMinutes: 240, efficiencyPercent: 60 },
      ]),
    ).toBe(80);

    expect(formatCurrencyAmount(600, 'INR')).toBe('₹600');
    expect(formatCurrencyAmount(125.5, 'usd')).toBe('$125.5');
    expect(formatCurrencyAmount(42, 'EUR')).toBe('€42');
    expect(formatCurrencyAmount(100, 'JPY')).toBe('JPY 100');
  });
});
