import { LiveWorkPanel } from '../../features/operations/LiveWorkPanels';
import { OfflineSyncBanner } from '../../features/operations/OfflineSyncBanner';
import { useLiveDashboardData } from '../../features/operations/useLiveDashboardData';
import React from 'react';
import { View, ScrollView, StyleSheet, RefreshControl, TouchableOpacity } from 'react-native';
import { useRouter } from 'expo-router';
import { useTranslation } from 'react-i18next';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { useThemeStore } from '../../store/themeStore';
import { useAuthStore } from '../../store/authStore';
import { useDemoStore } from '../../store/demoStore';
import {
  DashboardHeader,
  DashboardSection,
  ProductionProgressCard,
  CompactMetricCard,
  StagePipeline,
  ProductionTrendChart,
  HorizontalBarChart,
  StackedDistributionCard,
  PriorityActionCard,
  WorkOrderPreview,
  ShiftIndicator,
  DashboardErrorCard,
  DashboardSkeleton,
} from '../../design-system/components/dashboard';
import type { HorizontalBarItem } from '../../design-system/components/dashboard';
import {
  computeDemoLineLoads,
  computeDemoWipAgingBands,
  computeLineCapacityScale,
  computeSafeRate,
} from '../../features/operations/dashboardCalculations';
import { BUNDLES } from '../../fixtures/mockData';
import { AppText } from '../../design-system/components/AppText';
import { AppCard } from '../../design-system/components/AppCard';
import { StatusBadge } from '../../design-system/components/StatusBadge';
import { QuickOperationsGrid, QuickOperation } from '../../design-system/components/QuickOperationsGrid';
import { spacing } from '../../design-system/tokens/spacing';
import { radii } from '../../design-system/tokens/radii';
import {
  ClipboardList,
  Users,
  Timer,
  Tag,
  AlertTriangle,
  Layers,
  Scissors,
  ScanLine,
} from 'lucide-react-native';

export function SupervisorDashboard() {
  const { tokens } = useThemeStore();
  const { user, isDemoMode } = useAuthStore();
  const { jobs: demoJobs } = useDemoStore();
  const router = useRouter();
  const insets = useSafeAreaInsets();
  const { t } = useTranslation(['production', 'common', 'quality']);

  const live = useLiveDashboardData({
    includeJobs: true,
    includeWipAging: true,
    includeLineBalance: true,
    includeDefectHeatmap: true,
    includeFloorIssues: true,
  });
  const activeJobsList = isDemoMode ? demoJobs : (live.jobs.data ?? []);
  const openIssues = isDemoMode ? [] : (live.floorIssues.data ?? []).filter((i) => i.status !== 'resolved');

  const m = isDemoMode
    ? {
        activeJobs: demoJobs.filter((j) => j.status === 'active').length,
        ordered: demoJobs.reduce((s, j) => s + j.orderQuantity, 0),
        cut: demoJobs.reduce((s, j) => s + j.cuttingQty, 0),
        inspected: demoJobs.reduce((s, j) => s + j.packingQty + j.reworkQty, 0),
        rework: demoJobs.reduce((s, j) => s + j.reworkQty, 0),
        released: demoJobs.reduce((s, j) => s + j.packingQty, 0),
        packed: demoJobs.reduce((s, j) => s + j.packingQty, 0),
      }
    : live.metrics.data;

  const supervisorOps: QuickOperation[] = [
    { id: 'assignment', icon: <ClipboardList size={20} color={tokens.brand} strokeWidth={2.2} />, label: t('production:workAssignment'), onPress: () => router.push('/(app)/operations/work-assignment') },
    { id: 'registrations', icon: <Users size={20} color={tokens.brand} strokeWidth={2.2} />, label: t('production:registrationApprovals'), onPress: () => router.push('/(app)/management/users') },
    { id: 'tailor-map', icon: <Users size={20} color={tokens.brand} strokeWidth={2.2} />, label: t('production:tailorMapping'), onPress: () => router.push('/(app)/operations/tailor-mapping') },
    { id: 'sam-monitor', icon: <Timer size={20} color={tokens.brand} strokeWidth={2.2} />, label: t('production:samMonitor'), onPress: () => router.push('/(app)/operations/sam-monitor') },
    { id: 'tag-reprint', icon: <Tag size={20} color={tokens.brand} strokeWidth={2.2} />, label: t('production:tagReprints'), onPress: () => router.push('/(app)/operations/tag-reprint') },
    { id: 'report-issue', icon: <AlertTriangle size={20} color={tokens.warningText} strokeWidth={2.2} />, label: t('production:reportMachineStoppage') || 'Report Issue', onPress: () => router.push('/(app)/operations/report-issue') },
    { id: 'scan-floor', icon: <ScanLine size={20} color={tokens.brand} strokeWidth={2.2} />, label: t('common:scanBarcode'), onPress: () => router.push('/(app)/(tabs)/scan') },
    { id: 'task-inbox', icon: <Layers size={20} color={tokens.brand} strokeWidth={2.2} />, label: t('production:smartTaskInbox', { defaultValue: 'Task Inbox' }), onPress: () => router.push('/(app)/tasks/inbox') },
    { id: 'exceptions', icon: <AlertTriangle size={20} color={tokens.warningText} strokeWidth={2.2} />, label: t('production:exceptionCenter', { defaultValue: 'Exceptions' }), onPress: () => router.push('/(app)/exceptions') },
    { id: 'shift-handover', icon: <Scissors size={20} color={tokens.brand} strokeWidth={2.2} />, label: t('production:shiftHandover', { defaultValue: 'Shift Handover' }), onPress: () => router.push('/(app)/operations/shift-handover') },
    { id: 'machine-maint', icon: <AlertTriangle size={20} color={tokens.brand} strokeWidth={2.2} />, label: t('production:machineMaintenance', { defaultValue: 'Machine Maint.' }), onPress: () => router.push('/(app)/operations/machine-maintenance') },
    { id: 'wip-aging', icon: <Timer size={20} color={tokens.brand} strokeWidth={2.2} />, label: t('production:wipAging', { defaultValue: 'WIP Aging' }), onPress: () => router.push('/(app)/planning/wip-aging') },
    { id: 'line-balancing', icon: <Layers size={20} color={tokens.brand} strokeWidth={2.2} />, label: t('production:lineBalancing', { defaultValue: 'Line Balance' }), onPress: () => router.push('/(app)/planning/line-balancing') },
    { id: 'skills', icon: <Users size={20} color={tokens.brand} strokeWidth={2.2} />, label: t('production:skillMatrix', { defaultValue: 'Skill Matrix' }), onPress: () => router.push('/(app)/planning/skills') },
    { id: 'daily-digest', icon: <ClipboardList size={20} color={tokens.brand} strokeWidth={2.2} />, label: t('production:dailyDigest', { defaultValue: 'Daily Digest' }), onPress: () => router.push('/(app)/reports/daily-digest') },
  ];

  const handleRefresh = () => {
    void live.metrics.refetch();
    void live.jobs.refetch();
    void live.wipAging.refetch();
    void live.lineBalance.refetch();
    void live.defectHeatmap.refetch();
    void live.floorIssues.refetch();
  };
  const hasPrimaryError = !isDemoMode && live.metrics.isError;
  const hasSecondaryError =
    !isDemoMode &&
    (live.jobs.isError || live.wipAging.isError || live.lineBalance.isError || live.defectHeatmap.isError);

  return (
    <View style={[styles.flex, { backgroundColor: tokens.background }]}>
      <DashboardHeader
        subtitle={`${user?.lineName ?? (isDemoMode ? 'Line 1' : t('common:line'))} · ${user?.factoryName ?? t('common:factory')}`}
      />

      <ScrollView
        contentContainerStyle={[styles.scroll, { paddingBottom: insets.bottom + spacing[8] }]}
        showsVerticalScrollIndicator={false}
        refreshControl={
          !isDemoMode ? (
            <RefreshControl
              refreshing={
                live.metrics.isRefetching ||
                live.jobs.isRefetching ||
                live.wipAging.isRefetching ||
                live.lineBalance.isRefetching ||
                live.defectHeatmap.isRefetching
              }
              onRefresh={handleRefresh}
              tintColor={tokens.brand}
            />
          ) : undefined
        }
      >
        {!isDemoMode && <OfflineSyncBanner />}
        <ShiftIndicator label={`${t('common:roles.supervisor')}`} lineName={user?.lineName ?? (isDemoMode ? 'Line 1' : t('common:line'))} />

        {!isDemoMode && live.metrics.isLoading ? (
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
            <DashboardSection title={t('production:lineKPIs')} />
            <ProductionProgressCard
              title={t('production:floorOutputProgress')}
              subtitle={t('production:shiftOutputVsTarget')}
              actual={m.cut}
              target={m.ordered}
            />

            <View style={styles.grid}>
              <CompactMetricCard
                label={t('production:activeJobs')}
                value={m.activeJobs}
                tone="brand"
                icon={<Layers size={15} color={tokens.brand} />}
                onPress={() => router.push('/(app)/jobs')}
              />
              <CompactMetricCard
                label={t('production:cuttingPieces')}
                value={m.cut}
                tone="default"
                icon={<Scissors size={15} color={tokens.textPrimary} />}
              />
              <CompactMetricCard
                label={t('production:actualInspected')}
                value={m.inspected}
                tone="success"
                icon={<ClipboardList size={15} color={tokens.successText} />}
              />
              <CompactMetricCard
                label={t('quality:reworkQueue')}
                value={m.rework}
                tone={m.rework > 0 ? 'danger' : 'success'}
                icon={<AlertTriangle size={15} color={m.rework > 0 ? tokens.dangerText : tokens.successText} />}
              />
            </View>

            <DashboardSection title={t('production:activeStages')} />
            <StagePipeline
              maxTotal={Math.max(1, m.ordered)}
              stages={[
                { key: 'cut', label: t('production:cuttingPieces'), quantity: m.cut, tone: 'brand' },
                { key: 'insp', label: t('production:actualInspected'), quantity: m.inspected, tone: 'brand' },
                { key: 'rel', label: t('production:bundleWorkflow_release'), quantity: m.released, tone: 'success' },
                { key: 'pack', label: t('production:packingPieces'), quantity: m.packed, tone: 'success' },
              ]}
            />

            <DashboardSection title={t('production:stageSummary')} />
            <ProductionTrendChart
              bars={[
                { label: 'Ord', value: m.ordered, tone: 'brand' },
                { label: 'Cut', value: m.cut, tone: 'brand' },
                { label: 'QC', value: m.inspected, tone: 'warning' },
                { label: 'Rel', value: m.released, tone: 'success' },
                { label: 'Pack', value: m.packed, tone: 'success' },
              ]}
            />

            {(() => {
              const wip = live.wipAging.data;
              const bands = isDemoMode ? computeDemoWipAgingBands(BUNDLES) : wip?.ageBands;
              if (!bands) return null;
              return (
                <>
                  <DashboardSection
                    title={t('production:wipAgingDistribution')}
                    actionLabel={t('common:viewAll')}
                    onAction={() => router.push('/(app)/planning/wip-aging')}
                  />
                  <StackedDistributionCard
                    title={t('production:wipPieces')}
                    rightLabel={`${(wip?.totalWipPieces ?? Object.values(bands).reduce((a, b) => a + b, 0)).toLocaleString()} ${t('common:pieces')}`}
                    segments={[
                      { key: 'fresh', label: t('production:ageFresh'), value: bands['<4h'], tone: 'success' },
                      { key: 'mod', label: t('production:ageModerate'), value: bands['4-12h'], tone: 'brand' },
                      { key: 'warn', label: t('production:ageWarning'), value: bands['12-24h'], tone: 'warning' },
                      { key: 'crit', label: t('production:ageCritical'), value: bands['>24h'], tone: 'danger' },
                    ]}
                  />
                </>
              );
            })()}

            {(() => {
              const scale = isDemoMode
                ? computeDemoLineLoads(activeJobsList)
                : computeLineCapacityScale(live.lineBalance.data?.lines ?? []);
              const lineBars: HorizontalBarItem[] = scale.items.slice(0, 4).map((line) => ({
                key: line.lineId,
                label: line.lineName,
                meta: `${line.effectiveOperators} ops · ${line.stoppedMachines} ${t('production:openMachineIssues')}`,
                value: Number(line.loadPercent.toFixed(1)),
                maxValue: scale.scaleMax,
                thresholdValue: 100,
                displayValue: `${Math.round(line.loadPercent)}%`,
                badgeLabel:
                  line.status === 'overloaded'
                    ? t('production:lineOverloaded')
                    : line.status === 'spare_capacity'
                      ? t('production:lineSpare')
                      : t('production:lineBalanced'),
                tone: line.status === 'overloaded' ? 'danger' : line.status === 'spare_capacity' ? 'warning' : 'success',
                onPress: () => router.push('/(app)/planning/line-balancing'),
              }));
              if (lineBars.length === 0) return null;
              return (
                <>
                  <DashboardSection
                    title={t('production:lineCapacityLoad')}
                    actionLabel={t('common:viewAll')}
                    onAction={() => router.push('/(app)/planning/line-balancing')}
                  />
                  <HorizontalBarChart items={lineBars} />
                </>
              );
            })()}

            {(() => {
              const defectBars: HorizontalBarItem[] = isDemoMode
                ? activeJobsList.slice(0, 4).map((job) => {
                    const defective = job.reworkQty + job.rejectedQty;
                    const inspectedEst = job.packingQty + defective;
                    const rate = computeSafeRate(defective, inspectedEst);
                    const pctVal = rate.pct ?? 0;
                    return {
                      key: `def-${job.id}`,
                      label: `${job.lineName || 'Line'} · ${job.styleName || job.jobCode}`,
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
                        badgeLabel: cell.dhu !== null ? `DHU ${cell.dhu.toFixed(1)}` : undefined,
                        tone: pctVal >= 10 ? 'danger' : pctVal >= 5 ? 'warning' : 'success',
                        onPress: () => router.push('/(app)/inspections/defect-heatmap'),
                      };
                    });
              if (defectBars.length === 0) return null;
              const maxDefect = Math.max(25, ...defectBars.map((d) => d.value));
              return (
                <>
                  <DashboardSection
                    title={t('production:defectHotspots')}
                    actionLabel={t('common:viewAll')}
                    onAction={() => router.push('/(app)/inspections/defect-heatmap')}
                  />
                  <HorizontalBarChart items={defectBars.map((d) => ({ ...d, maxValue: maxDefect }))} />
                </>
              );
            })()}

            {(m.rework > 0 || openIssues.length > 0) && (
              <>
                <DashboardSection title={t('production:bottleneckAlertIroning') || 'Floor Attention'} />
                <View style={{ gap: spacing[2] }}>
                  {openIssues.length > 0 && (
                    <PriorityActionCard
                      title={t('production:openMachineIssues')}
                      subtitle={t('production:machineIssuesOpenSub', { count: openIssues.length })}
                      count={openIssues.length}
                      tone="danger"
                      onPress={() => router.push('/(app)/operations/machine-maintenance')}
                    />
                  )}
                  {m.rework > 0 && (
                    <PriorityActionCard
                      title={t('quality:reworkQueue')}
                      subtitle={t('production:bottleneckAlertSub')}
                      count={m.rework}
                      tone="danger"
                      onPress={() => router.push('/(app)/operations/sam-monitor')}
                    />
                  )}
                </View>
              </>
            )}

            <DashboardSection title={t('production:supervisorActions')} />
            <QuickOperationsGrid operations={supervisorOps} columns={3} />

            <DashboardSection
              title={t('production:lineJobsAndOrders')}
              count={activeJobsList.length}
              actionLabel={t('common:viewAll')}
              onAction={() => router.push('/(app)/jobs')}
            />
            <View style={{ gap: spacing[2] }}>
              {activeJobsList.slice(0, 4).map((job) => (
                <WorkOrderPreview
                  key={job.id}
                  code={job.jobCode}
                  title={job.styleName || job.buyerName}
                  subtitle={`${job.lineName || 'Line'} · ${job.orderQuantity.toLocaleString()} ${t('common:pieces')}`}
                  statusLabel={job.status.toUpperCase()}
                  statusVariant={job.status === 'active' ? 'success' : 'warning'}
                  progressPct={job.orderQuantity > 0 ? Math.round((job.cuttingQty / job.orderQuantity) * 100) : 0}
                  onPress={() => router.push(`/(app)/jobs/${job.id}`)}
                />
              ))}
            </View>
          </>
        ) : null}
      </ScrollView>
    </View>
  );
}

export function SupervisorWork() {
  const { tokens } = useThemeStore();
  const isDemoMode = useAuthStore((state) => state.isDemoMode);
  const { bundles } = useDemoStore();
  const router = useRouter();
  const insets = useSafeAreaInsets();
  const { t } = useTranslation(['production', 'common']);

  if (!isDemoMode) return <LiveWorkPanel mode="supervisor" />;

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
          {t('production:lineBundlesWIP')}
        </AppText>
      </View>
      <ScrollView contentContainerStyle={styles.scroll}>
        <AppText variant="caption" color="secondary" uppercase bold style={{ marginBottom: spacing[2] }}>
          {t('production:line1Bundles')}
        </AppText>
        {bundles
          .filter((b) => b.lineId === 'line-1')
          .map((b) => (
            <TouchableOpacity
              key={b.id}
              onPress={() => router.push(`/(app)/bundles/${b.id}`)}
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
                      {b.jobCode} · {b.styleName} · {b.color} · Size {b.size}
                    </AppText>
                    <AppText variant="caption" color="secondary">
                      {t('production:stage')}: {b.currentStage} · {t('common:quantity')}: {b.quantity} {t('common:pieces')}
                    </AppText>
                  </View>
                  <StatusBadge
                    label={b.status.replace('-', ' ').toUpperCase()}
                    variant={
                      b.status === 'qc-pending'
                        ? 'warning'
                        : b.status === 'packed'
                        ? 'success'
                        : b.status === 'rework'
                        ? 'danger'
                        : 'info'
                    }
                    size="sm"
                    dot
                  />
                </View>
              </AppCard>
            </TouchableOpacity>
          ))}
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
  kpiGrid: {
    flexDirection: 'row',
    gap: spacing[2.5],
    marginBottom: spacing[1],
  },
  kpiCol: {
    flex: 1,
    gap: spacing[2.5],
  },
  bottleneckBanner: {
    flexDirection: 'row',
    alignItems: 'center',
    borderWidth: 1,
    borderRadius: radii.xl,
    padding: spacing[3],
    gap: spacing[2.5],
  },
  jobCompact: {
    flexDirection: 'row',
    alignItems: 'flex-start',
    justifyContent: 'space-between',
  },
  grid: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    justifyContent: 'space-between',
    gap: spacing[2.5],
    marginTop: spacing[2.5],
  },
});
