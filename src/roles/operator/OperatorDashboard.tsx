import React, { useMemo, useState } from 'react';
import { View, ScrollView, StyleSheet, RefreshControl, TouchableOpacity, FlatList } from 'react-native';
import { useRouter } from 'expo-router';
import { useTranslation } from 'react-i18next';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import {
  Scissors,
  Cpu,
  CircleDot,
  Flame,
  CheckCircle2,
  RotateCcw,
  Layers,
  ListTodo,
  Wrench,
} from 'lucide-react-native';
import { LiveWorkPanel } from '../../features/operations/LiveWorkPanels';
import { OfflineSyncBanner } from '../../features/operations/OfflineSyncBanner';
import { useLiveDashboardData } from '../../features/operations/useLiveDashboardData';
import { useThemeStore } from '../../store/themeStore';
import { useAuthStore } from '../../store/authStore';
import { useDemoStore } from '../../store/demoStore';
import {
  DashboardHeader,
  DashboardSection,
  PremiumKPICard,
  ProductionProgressCard,
  CompactMetricCard,
  StagePipeline,
  HorizontalBarChart,
  StackedDistributionCard,
  PriorityActionCard,
  WorkOrderPreview,
  ActivityTimeline,
  ShiftIndicator,
  DashboardErrorCard,
  DashboardSkeleton,
} from '../../design-system/components/dashboard';
import type { HorizontalBarItem, DistributionSegment } from '../../design-system/components/dashboard';
import { computeOperatorBundleStats } from '../../features/operations/dashboardCalculations';
import { BottomScanAction } from '../../design-system/components/BottomScanAction';
import { AppText } from '../../design-system/components/AppText';
import { AppCard } from '../../design-system/components/AppCard';
import { StatusBadge } from '../../design-system/components/StatusBadge';
import { FilterBar } from '../../design-system/components/FilterBar';
import { EmptyState } from '../../design-system/components/EmptyState';
import { QuickOperationsGrid, QuickOperation } from '../../design-system/components/QuickOperationsGrid';
import { spacing } from '../../design-system/tokens/spacing';
import type { Bundle } from '../../core/types';

export function OperatorDashboard() {
  const { tokens } = useThemeStore();
  const { user, isDemoMode } = useAuthStore();
  const { bundles: demoBundles, recentScans } = useDemoStore();
  const router = useRouter();
  const insets = useSafeAreaInsets();
  const { t } = useTranslation(['production', 'common', 'quality']);

  const live = useLiveDashboardData({
    includeBundles: true,
    includeTaskInbox: true,
    includeFloorIssues: true,
  });

  const activeBundles: Bundle[] = useMemo(() => {
    if (isDemoMode) {
      return demoBundles.filter((b) => b.operatorId === user?.id || b.lineId === (user?.lineId ?? 'line-1'));
    }
    return live.bundles.data ?? [];
  }, [isDemoMode, demoBundles, user?.id, user?.lineId, live.bundles.data]);

  const personalJobCount = useMemo(
    () => new Set(activeBundles.map((b) => b.jobId || b.jobCode).filter(Boolean)).size,
    [activeBundles],
  );

  const openIssues = useMemo(
    () => (isDemoMode ? [] : (live.floorIssues.data ?? []).filter((issue) => issue.status !== 'resolved')),
    [isDemoMode, live.floorIssues.data],
  );

  const taskQueue = useMemo(() => {
    if (!isDemoMode) return live.taskInbox.data?.tasks ?? [];
    return activeBundles
      .filter((b) => b.completedQty < b.quantity || b.status === 'rework' || b.reworkQty > 0)
      .map((b, idx) => ({
        id: `demo-task-${b.id}`,
        category: b.status === 'rework' || b.reworkQty > 0 ? 'rework_required' : 'ready_for_operation',
        bundleId: b.id,
        bundleCode: b.bundleCode,
        jobId: b.jobId,
        jobCode: b.jobCode,
        operation: b.currentStage || b.status,
        availableQuantity: Math.max(0, b.quantity - b.completedQty) || b.reworkQty || b.quantity,
        waitingHours: 2 + idx * 3,
        location: b.lineName || 'Line 1',
        priority: (b.status === 'rework' || b.reworkQty > 0 ? 'critical' : idx === 0 ? 'high' : 'normal') as
          | 'critical'
          | 'high'
          | 'normal',
        priorityScore: b.status === 'rework' || b.reworkQty > 0 ? 85 : 50 - idx * 5,
        priorityReasons: [] as string[],
        actionRoute: `/(app)/bundles/${b.id}`,
      }));
  }, [isDemoMode, live.taskInbox.data, activeBundles]);

  const analytics = useMemo(() => {
    const stats = computeOperatorBundleStats(activeBundles);

    const bundleBars: HorizontalBarItem[] = [...stats.bundleBreakdowns]
      .sort((a, b) => b.rework - a.rework || (a.pct ?? 0) - (b.pct ?? 0))
      .slice(0, 5)
      .map((b) => {
        const tone: HorizontalBarItem['tone'] =
          b.rework > 0 ? 'danger' : (b.pct ?? 0) >= 85 ? 'success' : 'brand';
        return {
          key: b.id,
          label: `${b.bundleCode} · ${b.styleName}`,
          meta: `${b.currentStage} · ${b.size} ${b.color}`.trim(),
          value: b.completed,
          maxValue: Math.max(1, b.qty),
          displayValue: `${b.completed}/${b.qty} (${b.pctDisplay})`,
          badgeLabel: b.rework > 0 ? `${b.rework} RWK` : b.jobCode,
          tone,
          onPress: () => router.push(`/(app)/bundles/${b.id}`),
        };
      });

    const healthSegments: DistributionSegment[] = [
      { key: 'done', label: t('production:completedPieces'), value: stats.completedQty, tone: 'success' },
      { key: 'rem', label: t('production:remainingPieces'), value: stats.remainingQty, tone: 'brand' },
      { key: 'rwk', label: t('production:reworkHeld'), value: stats.reworkQty, tone: 'danger' },
    ];

    const urgentTasksCount = taskQueue.filter((tk) => tk.priority === 'critical' || tk.priority === 'high').length;
    const primaryBundle = activeBundles.find((b) => b.status === 'rework' || b.reworkQty > 0) ?? activeBundles[0];

    return {
      stats,
      bundleBars,
      healthSegments,
      urgentTasksCount,
      primaryBundle,
    };
  }, [activeBundles, taskQueue, router, t]);

  const operatorOps: QuickOperation[] = [
    {
      id: 'cutting',
      icon: <Scissors size={20} color={tokens.brand} strokeWidth={2.2} />,
      label: t('production:cuttingEntry'),
      onPress: () => router.push('/(app)/operations/cutting-entry'),
    },
    {
      id: 'sewing',
      icon: <Cpu size={20} color={tokens.brand} strokeWidth={2.2} />,
      label: t('production:sewingEntry'),
      onPress: () => router.push('/(app)/operations/sewing-entry'),
    },
    {
      id: 'kaja',
      icon: <CircleDot size={20} color={tokens.brand} strokeWidth={2.2} />,
      label: t('production:kajaEntry'),
      onPress: () => router.push('/(app)/operations/kaja-entry'),
    },
    {
      id: 'ironing',
      icon: <Flame size={20} color={tokens.brand} strokeWidth={2.2} />,
      label: t('production:ironingEntry'),
      onPress: () => router.push('/(app)/operations/ironing-entry'),
    },
    {
      id: 'task-inbox',
      icon: <ListTodo size={20} color={tokens.brand} strokeWidth={2.2} />,
      label: t('production:smartTaskInbox', { defaultValue: 'Task Inbox' }),
      badge: taskQueue.length,
      onPress: () => router.push('/(app)/tasks/inbox'),
    },
    {
      id: 'shift-handover',
      icon: <RotateCcw size={20} color={tokens.brand} strokeWidth={2.2} />,
      label: t('production:shiftHandover', { defaultValue: 'Shift Handover' }),
      onPress: () => router.push('/(app)/operations/shift-handover'),
    },
    {
      id: 'machine-maint',
      icon: <Wrench size={20} color={tokens.warningText} strokeWidth={2.2} />,
      label: t('production:machineMaintenance', { defaultValue: 'Machine Status' }),
      badge: openIssues.length,
      onPress: () => router.push('/(app)/operations/machine-maintenance'),
    },
  ];

  const isRefreshing =
    live.metrics.isRefetching ||
    live.bundles.isRefetching ||
    live.taskInbox.isRefetching ||
    live.floorIssues.isRefetching;

  const handleRefresh = () => {
    void live.metrics.refetch();
    void live.bundles.refetch();
    void live.taskInbox.refetch();
    void live.floorIssues.refetch();
  };

  const hasPrimaryError = !isDemoMode && live.bundles.isError;
  const hasSecondaryError = !isDemoMode && (live.taskInbox.isError || live.floorIssues.isError);

  return (
    <View style={[styles.flex, { backgroundColor: tokens.background }]}>
      <DashboardHeader
        subtitle={`${t('common:roles.operator')} · ${user?.lineName ?? 'Line 1'}`}
        unreadCount={analytics.stats.reworkQty + openIssues.length + analytics.urgentTasksCount}
      />

      <ScrollView
        contentContainerStyle={[styles.scroll, { paddingBottom: insets.bottom + 100 }]}
        showsVerticalScrollIndicator={false}
        refreshControl={
          !isDemoMode ? (
            <RefreshControl refreshing={isRefreshing} onRefresh={handleRefresh} tintColor={tokens.brand} />
          ) : undefined
        }
      >
        {!isDemoMode && <OfflineSyncBanner />}
        <ShiftIndicator
          label={
            user?.shiftType
              ? `${t(`common:${user.shiftType}`, { defaultValue: user.shiftType })} ${t('common:shift')}`
              : t('common:shift')
          }
          lineName={user?.lineName ?? (isDemoMode ? 'Line 1' : t('common:line'))}
        />

        {!isDemoMode && live.bundles.isLoading ? (
          <DashboardSkeleton />
        ) : hasPrimaryError ? (
          <DashboardErrorCard
            title={t('common:dashboardLoadErrorTitle')}
            message={t('common:dashboardLoadErrorSub')}
            retryLabel={t('common:retry')}
            onRetry={handleRefresh}
          />
        ) : (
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

            <View style={{ marginTop: spacing[3] }}>
              <PremiumKPICard
                label={t('production:operatorBundleCompletion')}
                value={analytics.stats.completionRate.display}
                unit={`${analytics.stats.completedQty.toLocaleString()} / ${analytics.stats.totalQty.toLocaleString()} ${t('common:pieces')}`}
                badge={
                  analytics.urgentTasksCount > 0
                    ? `${analytics.urgentTasksCount} ${t('production:priorityTaskQueue')}`
                    : t('production:onTrack')
                }
                badgeVariant={analytics.urgentTasksCount > 0 ? 'warning' : 'success'}
                progress={analytics.stats.completionRate.barPct}
                subtitle={
                  !isDemoMode && analytics.stats.personalCompletedQty !== analytics.stats.completedQty
                    ? `${activeBundles.length} ${t('production:totalBundles')} · ${personalJobCount} ${t('production:activeJobs')} · ${t('production:myOutput', { defaultValue: 'My output' })}: ${analytics.stats.personalCompletedQty.toLocaleString()}`
                    : `${activeBundles.length} ${t('production:totalBundles')} · ${personalJobCount} ${t('production:activeJobs')}`
                }
                onPress={() => router.push('/(app)/tasks/inbox')}
              />
            </View>

            <View style={styles.grid}>
              <CompactMetricCard
                label={t('production:totalBundles')}
                value={activeBundles.length}
                subtitle={`${analytics.stats.totalQty.toLocaleString()} ${t('common:pieces')}`}
                tone="brand"
                icon={<Layers size={15} color={tokens.brand} />}
                onPress={() => router.push('/(app)/(tabs)/work')}
              />
              <CompactMetricCard
                label={t('production:priorityTaskQueue')}
                value={live.taskInbox.isError ? '—' : taskQueue.length}
                tone={analytics.urgentTasksCount > 0 ? 'warning' : 'success'}
                icon={<ListTodo size={15} color={analytics.urgentTasksCount > 0 ? tokens.warningText : tokens.successText} />}
                onPress={() => router.push('/(app)/tasks/inbox')}
              />
              <CompactMetricCard
                label={t('production:myReworkTasks')}
                value={analytics.stats.reworkQty}
                tone={analytics.stats.reworkQty > 0 ? 'danger' : 'success'}
                icon={
                  <RotateCcw
                    size={15}
                    color={analytics.stats.reworkQty > 0 ? tokens.dangerText : tokens.successText}
                  />
                }
                onPress={() => router.push('/(app)/tasks/inbox')}
              />
              <CompactMetricCard
                label={t('production:openMachineIssues')}
                value={live.floorIssues.isError ? '—' : openIssues.length}
                tone={openIssues.length > 0 ? 'danger' : 'success'}
                icon={<Wrench size={15} color={openIssues.length > 0 ? tokens.dangerText : tokens.successText} />}
                onPress={() => router.push('/(app)/operations/machine-maintenance')}
              />
            </View>

            {openIssues.length > 0 && (
              <View style={{ marginTop: spacing[3] }}>
                <PriorityActionCard
                  title={t('production:openMachineIssues')}
                  subtitle={t('production:machineIssuesOpenSub', { count: openIssues.length })}
                  count={openIssues.length}
                  tone="danger"
                  onPress={() => router.push('/(app)/operations/machine-maintenance')}
                />
              </View>
            )}

            <DashboardSection title={t('production:pieceThroughputHealth')} />
            <StackedDistributionCard
              title={t('production:myOutputToday')}
              rightLabel={`${analytics.stats.totalQty.toLocaleString()} ${t('common:pieces')}`}
              segments={analytics.healthSegments}
              unit={t('common:pieces')}
            />

            <DashboardSection title={t('production:stationStageWorkload')} />
            <StagePipeline
              maxTotal={Math.max(1, analytics.stats.totalQty)}
              stages={[
                { key: 'cut', label: t('production:cutting'), quantity: analytics.stats.stageTotals.cutting, tone: 'brand' },
                { key: 'sew', label: t('production:sewing'), quantity: analytics.stats.stageTotals.sewing, tone: 'brand' },
                { key: 'kaja', label: t('production:kaja'), quantity: analytics.stats.stageTotals.kaja, tone: 'warning' },
                { key: 'iron', label: t('production:ironing'), quantity: analytics.stats.stageTotals.ironing, tone: 'warning' },
                { key: 'rwk', label: t('production:reworkStageLabel'), quantity: analytics.stats.stageTotals.rework, tone: 'danger' },
                { key: 'ready', label: t('quality:passed'), quantity: analytics.stats.stageTotals.readyQc, tone: 'success' },
              ]}
            />

            <DashboardSection
              title={t('production:bundleCompletionBreakdown')}
              count={activeBundles.length}
              actionLabel={t('common:viewAll')}
              onAction={() => router.push('/(app)/(tabs)/work')}
            />
            <HorizontalBarChart items={analytics.bundleBars} emptyLabel={t('production:noPendingItems')} />

            <DashboardSection title={t('production:myOutputToday')} />
            <ProductionProgressCard
              title={t('production:operatorBundleCompletion')}
              subtitle={t('production:shiftTarget')}
              actual={analytics.stats.completedQty}
              target={analytics.stats.totalQty}
            />

            {taskQueue.length > 0 ? (
              <>
                <DashboardSection
                  title={t('production:priorityTaskQueue')}
                  count={taskQueue.length}
                  actionLabel={t('common:viewAll')}
                  onAction={() => router.push('/(app)/tasks/inbox')}
                />
                <View style={{ gap: spacing[2] }}>
                  {taskQueue.slice(0, 3).map((task) => (
                    <WorkOrderPreview
                      key={task.id}
                      code={task.bundleCode}
                      title={`${task.operation} · ${task.jobCode}`}
                      subtitle={`${task.availableQuantity} ${t('common:pieces')} · ${task.location} · ${task.waitingHours}h`}
                      statusLabel={task.priority.toUpperCase()}
                      statusVariant={task.priority === 'critical' ? 'danger' : task.priority === 'high' ? 'warning' : 'info'}
                      onPress={() => router.push(`/(app)/bundles/${task.bundleId}`)}
                    />
                  ))}
                </View>
              </>
            ) : analytics.primaryBundle ? (
              <>
                <DashboardSection title={t('production:currentAssignment')} />
                <WorkOrderPreview
                  code={analytics.primaryBundle.bundleCode}
                  title={analytics.primaryBundle.styleName || analytics.primaryBundle.jobCode}
                  subtitle={`${analytics.primaryBundle.color} ${analytics.primaryBundle.size} · ${analytics.primaryBundle.quantity} ${t('common:pieces')}`}
                  statusLabel={String(analytics.primaryBundle.currentStage || analytics.primaryBundle.status).toUpperCase()}
                  statusVariant={analytics.primaryBundle.status === 'rework' ? 'danger' : 'info'}
                  progressPct={
                    analytics.primaryBundle.quantity > 0
                      ? Math.round((analytics.primaryBundle.completedQty / analytics.primaryBundle.quantity) * 100)
                      : 0
                  }
                  onPress={() => router.push(`/(app)/bundles/${analytics.primaryBundle!.id}`)}
                />
              </>
            ) : null}

            <DashboardSection title={t('production:stationOperations')} />
            <QuickOperationsGrid operations={operatorOps} columns={2} />

            <View style={{ marginTop: spacing[3] }}>
              <PriorityActionCard
                title={t('production:reportMachineStoppage')}
                subtitle={t('production:alertSupervisorImmediately')}
                tone="danger"
                onPress={() => router.push('/(app)/operations/report-issue')}
              />
            </View>

            {recentScans.length > 0 && (
              <>
                <DashboardSection title={t('common:scanBarcode')} count={recentScans.length} />
                <ActivityTimeline
                  items={recentScans.slice(0, 4).map((code, i) => ({
                    id: `scan-${i}`,
                    title: code,
                    subtitle: t('common:completed'),
                    tone: 'success',
                  }))}
                />
              </>
            )}
          </>
        )}
      </ScrollView>

      <BottomScanAction
        onPress={() => router.push('/(app)/(tabs)/scan')}
        label={t('common:scanBarcode')}
      />
    </View>
  );
}

export function OperatorWork() {
  const { tokens } = useThemeStore();
  const { user, isDemoMode } = useAuthStore();
  const { bundles } = useDemoStore();
  const router = useRouter();
  const insets = useSafeAreaInsets();
  const [filter, setFilter] = useState('all');

  if (!isDemoMode) return <LiveWorkPanel mode="operator" />;

  const BUNDLE_FILTERS = [
    { key: 'all', label: 'All' },
    { key: 'in-progress', label: 'In Progress' },
    { key: 'completed', label: 'Completed' },
  ];

  const myBundles = bundles.filter((b) => b.operatorId === user?.id || b.lineId === 'line-1');
  const filtered =
    filter === 'all'
      ? myBundles
      : filter === 'in-progress'
      ? myBundles.filter((b) => ['sewing', 'kaja', 'ironing', 'cutting'].includes(b.status))
      : myBundles.filter((b) => ['packed', 'qc-passed', 'packing'].includes(b.status));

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
          My Assigned Work
        </AppText>
      </View>
      <View style={{ paddingHorizontal: spacing[4], paddingTop: spacing[3], paddingBottom: spacing[2] }}>
        <FilterBar options={BUNDLE_FILTERS} selected={filter} onSelect={setFilter} />
      </View>
      <FlatList
        data={filtered}
        keyExtractor={(b) => b.id}
        contentContainerStyle={[styles.scroll, { paddingTop: 0 }]}
        ListEmptyComponent={<EmptyState title="No bundles assigned" message="Scan a barcode to get started." />}
        ItemSeparatorComponent={() => <View style={{ height: spacing[2] }} />}
        renderItem={({ item: b }) => (
          <TouchableOpacity onPress={() => router.push(`/(app)/bundles/${b.id}`)} activeOpacity={0.8}>
            <AppCard padding={spacing[3.5]}>
              <View style={styles.jobCompact}>
                <View style={{ flex: 1 }}>
                  <AppText variant="code" mono bold style={{ color: tokens.textPrimary }}>
                    {b.bundleCode}
                  </AppText>
                  <AppText variant="caption" color="secondary" style={{ marginTop: 2 }}>
                    {b.jobCode} · {b.color} · Size {b.size} · {b.quantity} pcs
                  </AppText>
                  <AppText variant="caption" color="secondary">
                    Stage: {b.currentStage}
                  </AppText>
                </View>
                <StatusBadge
                  label={b.status.replace('-', ' ').toUpperCase()}
                  variant={
                    b.status === 'rework'
                      ? 'danger'
                      : b.status === 'packed' || b.status === 'qc-passed'
                      ? 'success'
                      : 'info'
                  }
                  size="sm"
                  dot
                />
              </View>
            </AppCard>
          </TouchableOpacity>
        )}
      />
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
