import { LiveWorkPanel } from '../../features/operations/LiveWorkPanels';
import { useLiveDashboardData } from '../../features/operations/useLiveDashboardData';
import React from 'react';
import { View, ScrollView, StyleSheet, RefreshControl } from 'react-native';
import { useRouter } from 'expo-router';
import { useTranslation } from 'react-i18next';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { useThemeStore } from '../../store/themeStore';
import { useAuthStore } from '../../store/authStore';
import { useDemoStore } from '../../store/demoStore';
import {
  DashboardHeader,
  DashboardSection,
  PremiumKPICard,
  QualitySummaryCard,
  StagePipeline,
  HorizontalBarChart,
  PriorityActionCard,
  WorkOrderPreview,
  DashboardErrorCard,
  DashboardSkeleton,
} from '../../design-system/components/dashboard';
import type { HorizontalBarItem } from '../../design-system/components/dashboard';
import { computeSafeRate } from '../../features/operations/dashboardCalculations';
import { BottomScanAction } from '../../design-system/components/BottomScanAction';
import { AppText } from '../../design-system/components/AppText';
import { AppCard } from '../../design-system/components/AppCard';
import { StatusBadge } from '../../design-system/components/StatusBadge';
import { EmptyState } from '../../design-system/components/EmptyState';
import { QuickOperationsGrid, QuickOperation } from '../../design-system/components/QuickOperationsGrid';
import { spacing } from '../../design-system/tokens/spacing';
import { radii } from '../../design-system/tokens/radii';
import { TouchableOpacity } from 'react-native';
import { QC_INSPECTIONS, JOBS } from '../../fixtures/mockData';
import {
  Search,
  Target,
  Ruler,
  Camera,
  RefreshCw,
} from 'lucide-react-native';

export function QCDashboard() {
  const { tokens } = useThemeStore();
  const { user, isDemoMode } = useAuthStore();
  const { bundles: demoBundles } = useDemoStore();
  const router = useRouter();
  const insets = useSafeAreaInsets();
  const { t } = useTranslation(['quality', 'common', 'production']);

  const live = useLiveDashboardData({ includeQuality: true, includeDefectHeatmap: true });
  const qualityList = live.qualityBundles.data ?? [];
  const pendingBundles = isDemoMode
    ? demoBundles.filter((b) => b.status === 'qc-pending')
    : qualityList.filter((b) => (b.inspected ?? 0) < (b.quantity ?? 0));

  const liveQualityTotals = qualityList.reduce<{
    inspected: number;
    passed: number;
    rework: number;
    reworked: number;
    rejected: number;
    released: number;
  }>(
    (acc, b) => ({
      inspected: acc.inspected + Number(b.inspected ?? 0),
      passed: acc.passed + Number(b.passed ?? 0),
      rework: acc.rework + Number(b.rework ?? 0),
      reworked: acc.reworked + Number(b.reworked ?? 0),
      rejected: acc.rejected + Number(b.rejected ?? 0),
      released: acc.released + Number(b.released ?? 0),
    }),
    { inspected: 0, passed: 0, rework: 0, reworked: 0, rejected: 0, released: 0 },
  );

  const completedInspection = QC_INSPECTIONS.find((q) => q.status === 'passed');
  const m = isDemoMode
    ? {
        inspected: completedInspection?.inspectedQty ?? 200,
        passed: completedInspection?.passedQty ?? 180,
        rework: completedInspection?.reworkQty ?? 15,
        reworked: 15,
        rejected: completedInspection?.rejectedQty ?? 5,
        released: completedInspection?.releasedQty ?? 180,
      }
    : qualityList.length > 0
      ? liveQualityTotals
      : live.metrics.data
      ? {
          inspected: live.metrics.data.inspected,
          passed: Math.max(0, live.metrics.data.inspected - live.metrics.data.rework - live.metrics.data.rejected),
          rework: live.metrics.data.rework,
          reworked: 0,
          rejected: live.metrics.data.rejected,
          released: live.metrics.data.released,
        }
      : undefined;

  const qcOps: QuickOperation[] = [
    { id: 'inline', icon: <Search size={20} color={tokens.brand} strokeWidth={2.2} />, label: t('quality:inlineQC'), onPress: () => router.push('/(app)/inspections/inline') },
    { id: 'endline', icon: <Target size={20} color={tokens.brand} strokeWidth={2.2} />, label: t('quality:endlineQC'), onPress: () => router.push('/(app)/inspections/endline') },
    { id: 'measurement', icon: <Ruler size={20} color={tokens.brand} strokeWidth={2.2} />, label: t('quality:measurementCheck'), onPress: () => router.push('/(app)/inspections/measurement') },
    { id: 'evidence', icon: <Camera size={20} color={tokens.brand} strokeWidth={2.2} />, label: t('quality:photoEvidence'), onPress: () => router.push('/(app)/inspections/photo-evidence') },
    { id: 'reinspection', icon: <RefreshCw size={20} color={tokens.brand} strokeWidth={2.2} />, label: t('quality:reinspection'), onPress: () => router.push('/(app)/inspections/reinspection') },
    { id: 'defect-heatmap', icon: <Target size={20} color={tokens.brand} strokeWidth={2.2} />, label: t('quality:defectHeatmap', { defaultValue: 'Defect Heatmap' }), onPress: () => router.push('/(app)/inspections/defect-heatmap') },
    { id: 'task-inbox', icon: <Search size={20} color={tokens.brand} strokeWidth={2.2} />, label: t('production:smartTaskInbox', { defaultValue: 'Task Inbox' }), onPress: () => router.push('/(app)/tasks/inbox') },
    { id: 'shift-handover', icon: <RefreshCw size={20} color={tokens.brand} strokeWidth={2.2} />, label: t('production:shiftHandover', { defaultValue: 'Shift Handover' }), onPress: () => router.push('/(app)/operations/shift-handover') },
  ];

  const handleRefresh = () => {
    void live.metrics.refetch();
    void live.qualityBundles.refetch();
    void live.defectHeatmap.refetch();
  };
  const hasPrimaryError = !isDemoMode && live.metrics.isError && live.qualityBundles.isError;
  const hasSecondaryError = !isDemoMode && (live.qualityBundles.isError || live.defectHeatmap.isError);

  return (
    <View style={[styles.flex, { backgroundColor: tokens.background }]}>
      <DashboardHeader
        subtitle={`${t('common:roles.qc-inspector')} · ${user?.factoryName ?? 'QC Floor'}`}
        unreadCount={pendingBundles.length}
      />

      <ScrollView
        contentContainerStyle={[styles.scroll, { paddingBottom: insets.bottom + 100 }]}
        showsVerticalScrollIndicator={false}
        refreshControl={
          !isDemoMode ? (
            <RefreshControl
              refreshing={live.metrics.isRefetching || live.qualityBundles.isRefetching || live.defectHeatmap.isRefetching}
              onRefresh={handleRefresh}
              tintColor={tokens.brand}
            />
          ) : undefined
        }
      >
        {!isDemoMode && live.metrics.isLoading && live.qualityBundles.isLoading ? (
          <DashboardSkeleton />
        ) : hasPrimaryError ? (
          <DashboardErrorCard
            title={t('common:dashboardLoadErrorTitle')}
            message={t('common:dashboardLoadErrorSub')}
            retryLabel={t('common:retry')}
            onRetry={handleRefresh}
          />
        ) : m ? (
          <>
            {hasSecondaryError && (
              <DashboardErrorCard
                title={t('common:partialSyncWarningTitle')}
                message={t('common:partialSyncWarningSub')}
                retryLabel={t('common:retry')}
                tone="warning"
                onRetry={handleRefresh}
              />
            )}

            <DashboardSection title={t('quality:inspectionQueue') || 'Inspection Queue'} />
            <PremiumKPICard
              label={t('quality:bundlesAwaitingVerification')}
              value={pendingBundles.length}
              unit={t('common:bundles') || 'bundles'}
              subtitle={t('quality:dynamicStrictIndustrialRule', {
                total: m.rework + m.rejected,
                rework: m.rework,
                rejected: m.rejected,
              })}
              badge={pendingBundles.length > 0 ? t('quality:startScan') : 'CLEAR'}
              badgeVariant={pendingBundles.length > 0 ? 'warning' : 'success'}
              accentColor={pendingBundles.length > 0 ? tokens.warning : tokens.success}
              onPress={() => router.push('/(app)/(tabs)/scan')}
            />

            <DashboardSection title={t('quality:qualityBalanceEquation')} />
            <QualitySummaryCard
              inspected={m.inspected}
              passed={m.passed}
              rework={m.rework}
              rejected={m.rejected}
              released={m.released}
              labels={{
                passed: t('quality:passed'),
                rework: t('quality:rework'),
                rejected: t('quality:rejected'),
                released: t('quality:releasedToPackingQty', { qty: m.released }),
                passRate: t('quality:inspected'),
              }}
            />

            <DashboardSection title={t('quality:qcDispositionPipeline')} />
            <StagePipeline
              maxTotal={Math.max(1, m.inspected)}
              stages={[
                { key: 'inspected', label: t('quality:inspected'), quantity: m.inspected, tone: 'brand' },
                { key: 'passed', label: t('quality:passed'), quantity: m.passed, tone: 'success' },
                { key: 'released', label: t('quality:releasedToPacking'), quantity: m.released, tone: 'success' },
                { key: 'rework', label: t('quality:rework'), quantity: m.rework, tone: 'warning' },
                { key: 'rejected', label: t('quality:rejected'), quantity: m.rejected, tone: 'danger' },
              ]}
            />

            {(() => {
              const hotspotBars: HorizontalBarItem[] = isDemoMode
                ? JOBS.slice(0, 4).map((job) => {
                    const defective = job.reworkQty + job.rejectedQty;
                    const inspectedEst = job.packingQty + defective;
                    const rate = computeSafeRate(defective, inspectedEst);
                    const pctVal = rate.pct ?? 0;
                    return {
                      key: job.id,
                      label: `${job.lineName} · ${job.styleName}`,
                      meta: `${job.reworkQty} ${t('quality:rework')} · ${job.rejectedQty} ${t('quality:rejected')}`,
                      value: pctVal,
                      maxValue: 25,
                      displayValue: rate.display,
                      badgeLabel: `${defective} pcs`,
                      tone: pctVal >= 10 ? 'danger' : pctVal >= 5 ? 'warning' : 'success',
                      onPress: () => router.push('/(app)/inspections/defect-heatmap'),
                    };
                  })
                : (live.defectHeatmap.data?.cells ?? [])
                    .filter((c) => c.inspectedUnits > 0)
                    .slice(0, 4)
                    .map((cell, idx) => {
                      const pctVal = Number((cell.defectivePiecePercent ?? 0).toFixed(1));
                      return {
                        key: `${cell.lineName}-${cell.styleName}-${idx}`,
                        label: `${cell.lineName} · ${cell.styleName}`,
                        meta: `${cell.reworkUnits} ${t('quality:rework')} · ${cell.rejectedUnits} ${t('quality:rejected')}`,
                        value: pctVal,
                        maxValue: 25,
                        displayValue: `${pctVal}%`,
                        badgeLabel:
                          cell.firstPassYieldPercent !== null
                            ? `${t('quality:firstPassYield')} ${cell.firstPassYieldPercent.toFixed(0)}%`
                            : undefined,
                        tone: pctVal >= 10 ? 'danger' : pctVal >= 5 ? 'warning' : 'success',
                        onPress: () => router.push('/(app)/inspections/defect-heatmap'),
                      };
                    });
              if (hotspotBars.length === 0) return null;
              const maxDefect = Math.max(25, ...hotspotBars.map((h) => h.value));
              return (
                <>
                  <DashboardSection
                    title={t('quality:defectHotspots')}
                    actionLabel={t('common:viewAll')}
                    onAction={() => router.push('/(app)/inspections/defect-heatmap')}
                  />
                  <HorizontalBarChart items={hotspotBars.map((h) => ({ ...h, maxValue: maxDefect }))} />
                </>
              );
            })()}

            {pendingBundles.length > 0 && (
              <>
                <DashboardSection title={t('quality:bundleInspectionCoverage')} count={pendingBundles.length} />
                <HorizontalBarChart
                  items={pendingBundles.slice(0, 4).map((b) => {
                    const qty = Math.max(0, Number(b.quantity ?? 0));
                    const demoQc = isDemoMode ? QC_INSPECTIONS.find((q) => q.bundleId === b.id) : undefined;
                    const inspected = 'inspected' in b ? Number(b.inspected ?? 0) : Number(demoQc?.inspectedQty ?? 0);
                    const rate = computeSafeRate(inspected, qty);
                    const bid = 'bundleId' in b && b.bundleId ? b.bundleId : b.id;
                    return {
                      key: String(bid ?? b.bundleCode),
                      label: `${b.bundleCode ?? 'BUNDLE'} · ${b.jobCode ?? ''}`,
                      meta: `${inspected}/${qty} ${t('common:pieces')}`,
                      value: inspected,
                      maxValue: Math.max(1, qty),
                      displayValue: rate.display,
                      tone: ((rate.pct ?? 0) >= 75 ? 'success' : 'warning') as HorizontalBarItem['tone'],
                      onPress: () => router.push(`/(app)/inspections/${bid}`),
                    };
                  })}
                />
              </>
            )}

            {(m.reworked > 0 || m.rework > 0) && (
              <>
                <DashboardSection title={t('quality:activeReworkTracking')} />
                <PriorityActionCard
                  title={t('quality:reinspection')}
                  subtitle={
                    m.reworked > 0
                      ? `${m.reworked} pcs rectified & ready for reinspection`
                      : `${m.rework} pcs pending operator rework`
                  }
                  count={m.reworked > 0 ? m.reworked : m.rework}
                  tone="warning"
                  onPress={() => router.push('/(app)/inspections/reinspection')}
                />
              </>
            )}

            <DashboardSection title={t('quality:specializedForms')} />
            <QuickOperationsGrid operations={qcOps} columns={3} />

            {pendingBundles.length > 0 && (
              <>
                <DashboardSection title={t('quality:inspectionQueue') || 'Pending Bundles'} count={pendingBundles.length} />
                <View style={{ gap: spacing[2] }}>
                  {pendingBundles.slice(0, 4).map((b: any) => (
                    <WorkOrderPreview
                      key={b.id ?? b.bundleId}
                      code={b.bundleCode ?? 'BUNDLE'}
                      title={b.jobCode ?? b.styleName ?? ''}
                      subtitle={`${b.quantity ?? 0} ${t('common:pieces')}`}
                      statusLabel="QC PENDING"
                      statusVariant="warning"
                      onPress={() => router.push(`/(app)/inspections/${b.id ?? b.bundleId}`)}
                    />
                  ))}
                </View>
              </>
            )}
          </>
        ) : null}
      </ScrollView>

      <BottomScanAction
        onPress={() => router.push('/(app)/(tabs)/scan')}
        label={t('quality:scanBundleInspection')}
      />
    </View>
  );
}

export function QCWork() {
  const { tokens } = useThemeStore();
  const isDemoMode = useAuthStore((state) => state.isDemoMode);
  const { bundles } = useDemoStore();
  const router = useRouter();
  const insets = useSafeAreaInsets();
  const { t } = useTranslation(['quality', 'common']);
  if (!isDemoMode) return <LiveWorkPanel mode="qc" />;
  const pending = bundles.filter((b) => b.status === 'qc-pending');

  return (
    <View style={[styles.flex, { backgroundColor: tokens.background }]}>
      <View
        style={[
          styles.dashHeader,
          {
            backgroundColor: tokens.surface,
            borderBottomColor: tokens.border,
            paddingTop: insets.top + spacing[3],
          },
        ]}
      >
        <AppText variant="h3" bold style={{ color: tokens.textPrimary }}>
          {t('quality:pendingInspectionQueue')}
        </AppText>
      </View>
      <ScrollView contentContainerStyle={styles.scroll}>
        {pending.length === 0 ? (
          <EmptyState title={t('quality:queueEmpty')} message={t('quality:allBundlesInspected')} />
        ) : (
          pending.map((b) => (
            <TouchableOpacity
              key={b.id}
              onPress={() => router.push(`/(app)/inspections/${b.id}`)}
              activeOpacity={0.8}
              style={{ marginBottom: spacing[2] }}
            >
              <AppCard padding={spacing[3.5]}>
                <View style={styles.jobCompact}>
                  <View style={{ flex: 1 }}>
                    <AppText variant="code" mono bold style={{ color: tokens.textPrimary }}>
                      {b.bundleCode}
                    </AppText>
                    <AppText variant="caption" color="secondary" style={{ marginTop: 2 }}>
                      {b.styleName} · {b.color} · Size {b.size} · {b.quantity} pcs
                    </AppText>
                  </View>
                  <StatusBadge label="PENDING" variant="warning" size="sm" dot />
                </View>
              </AppCard>
            </TouchableOpacity>
          ))
        )}
      </ScrollView>
    </View>
  );
}

const styles = StyleSheet.create({
  flex: { flex: 1 },
  scroll: { padding: spacing[4] },
  dashHeader: {
    flexDirection: 'row',
    alignItems: 'center',
    paddingHorizontal: spacing[4],
    paddingBottom: spacing[3],
    borderBottomWidth: 1,
  },
  sectionTitle: {
    letterSpacing: 0.8,
    marginBottom: spacing[2],
    marginTop: spacing[3.5],
  },
  qcQueueHeader: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
  },
  qcStats: {
    flexDirection: 'row',
    justifyContent: 'space-around',
    marginBottom: spacing[3],
  },
  barContainer: {
    height: 8,
    borderRadius: radii.full,
    flexDirection: 'row',
    overflow: 'hidden',
  },
  barSegment: {
    height: '100%',
  },
  releaseNote: {
    borderWidth: 1,
    borderRadius: radii.md,
    padding: spacing[3],
  },
  releaseHeader: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing[1.5],
  },
  riskRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing[2],
  },
  jobCompact: {
    flexDirection: 'row',
    alignItems: 'flex-start',
    justifyContent: 'space-between',
  },
});
