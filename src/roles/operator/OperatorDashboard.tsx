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
  DashboardSkeleton,
} from '../../design-system/components/dashboard';
import type { HorizontalBarItem, DistributionSegment } from '../../design-system/components/dashboard';
import { BottomScanAction } from '../../design-system/components/BottomScanAction';
import { AppText } from '../../design-system/components/AppText';
import { AppCard } from '../../design-system/components/AppCard';
import { StatusBadge } from '../../design-system/components/StatusBadge';
import { FilterBar } from '../../design-system/components/FilterBar';
import { EmptyState } from '../../design-system/components/EmptyState';
import { QuickOperationsGrid, QuickOperation } from '../../design-system/components/QuickOperationsGrid';
import { spacing } from '../../design-system/tokens/spacing';
import { REWORK_TASKS } from '../../fixtures/mockData';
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
      const assigned = demoBundles.filter((b) => b.operatorId === user?.id || b.lineId === 'line-1');
      return assigned.length > 0 ? assigned : demoBundles;
    }
    return live.bundles.data ?? [];
  }, [isDemoMode, demoBundles, user?.id, live.bundles.data]);

  const m = isDemoMode
    ? {
        activeJobs: 3,
        ordered: 320,
        cut: 267,
        rework: REWORK_TASKS.length,
      }
    : live.metrics.data;

  const openIssues = useMemo(
    () => (isDemoMode ? [] : (live.floorIssues.data ?? []).filter((issue) => issue.status !== 'resolved')),
    [isDemoMode, live.floorIssues.data],
  );

  const taskQueue = useMemo(() => {
    if (!isDemoMode) return live.taskInbox.data?.tasks ?? [];
    return activeBundles
      .filter((b) => b.completedQty < b.quantity || b.status === 'rework')
      .map((b, idx) => ({
        id: `demo-task-${b.id}`,
        category: b.status === 'rework' ? 'rework_required' : 'ready_for_operation',
        bundleId: b.id,
        bundleCode: b.bundleCode,
        jobId: b.jobId,
        jobCode: b.jobCode,
        operation: b.currentStage || b.status,
        availableQuantity: Math.max(0, b.quantity - b.completedQty) || b.quantity,
        waitingHours: 2 + idx * 3,
        location: b.lineName || 'Line 1',
        priority: (b.status === 'rework' ? 'critical' : idx === 0 ? 'high' : 'normal') as
          | 'critical'
          | 'high'
          | 'normal',
        priorityScore: b.status === 'rework' ? 85 : 50 - idx * 5,
        priorityReasons: [] as string[],
        actionRoute: `/(app)/bundles/${b.id}`,
      }));
  }, [isDemoMode, live.taskInbox.data, activeBundles]);

  const analytics = useMemo(() => {
    const totalQty = activeBundles.reduce((s, b) => s + Math.max(0, b.quantity), 0);
    const completedQty = activeBundles.reduce((s, b) => s + Math.min(b.quantity, Math.max(0, b.completedQty)), 0);
    const reworkQty = activeBundles.reduce((s, b) => s + Math.max(0, b.reworkQty), 0);
    const remainingQty = Math.max(0, totalQty - completedQty - reworkQty);

    const completionPct =
      totalQty > 0
        ? Math.min(100, Math.round((completedQty / totalQty) * 100))
        : m && m.ordered > 0
          ? Math.min(100, Math.round((m.cut / m.ordered) * 100))
          : 0;

    const stageTotals = { cutting: 0, sewing: 0, kaja: 0, ironing: 0, readyQc: 0 };
    for (const b of activeBundles) {
      const st = `${b.status} ${b.currentStage}`.toLowerCase();
      if (st.includes('cut')) stageTotals.cutting += b.quantity;
      else if (st.includes('kaja') || st.includes('button')) stageTotals.kaja += b.quantity;
      else if (st.includes('iron')) stageTotals.ironing += b.quantity;
      else if (st.includes('qc') || st.includes('pack')) stageTotals.readyQc += b.quantity;
      else stageTotals.sewing += b.quantity;
    }

    const bundleBars: HorizontalBarItem[] = [...activeBundles]
      .sort((a, b) => b.reworkQty - a.reworkQty || a.completedQty / Math.max(1, a.quantity) - b.completedQty / Math.max(1, b.quantity))
      .slice(0, 5)
      .map((b) => {
        const done = Math.min(b.quantity, Math.max(0, b.completedQty));
        const pct = b.quantity > 0 ? Math.round((done / b.quantity) * 100) : 0;
        const tone: HorizontalBarItem['tone'] =
          b.reworkQty > 0 || b.status === 'rework' ? 'danger' : pct >= 85 ? 'success' : 'brand';
        return {
          key: b.id,
          label: `${b.bundleCode} · ${b.styleName || b.jobCode}`,
          meta: `${b.currentStage} · ${b.size} ${b.color}`,
          value: done,
          maxValue: Math.max(1, b.quantity),
          displayValue: `${done}/${b.quantity} (${pct}%)`,
          badgeLabel: b.reworkQty > 0 ? `${b.reworkQty} RWK` : b.jobCode,
          tone,
          onPress: () => router.push(`/(app)/bundles/${b.id}`),
        };
      });

    const healthSegments: DistributionSegment[] = [
      { key: 'done', label: t('production:completedPieces'), value: completedQty, tone: 'success' },
      { key: 'rem', label: t('production:remainingPieces'), value: remainingQty, tone: 'brand' },
      {
        key: 'rwk',
        label: t('production:reworkHeld'),
        value: reworkQty > 0 ? reworkQty : (m?.rework ?? 0),
        tone: 'danger',
      },
    ];

    const urgentTasksCount = taskQueue.filter((tk) => tk.priority === 'critical' || tk.priority === 'high').length;
    const primaryBundle = activeBundles.find((b) => b.status === 'rework') ?? activeBundles[0];

    return {
      totalQty,
      completedQty,
      reworkQty,
      completionPct,
      stageTotals,
      bundleBars,
      healthSegments,
      urgentTasksCount,
      primaryBundle,
    };
  }, [activeBundles, m, taskQueue, router, t]);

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

  return (
    <View style={[styles.flex, { backgroundColor: tokens.background }]}>
      <DashboardHeader
        subtitle={`${t('common:roles.operator')} · ${user?.lineName ?? 'Line 1'}`}
        unreadCount={(m?.rework ?? 0) + openIssues.length + analytics.urgentTasksCount}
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
        <ShiftIndicator label={`${t('common:morning')} ${t('common:shift')}`} lineName={user?.lineName ?? 'Line 1'} />

        {!isDemoMode && live.metrics.isLoading ? (
          <DashboardSkeleton />
        ) : m ? (
          <>
            <View style={{ marginTop: spacing[3] }}>
              <PremiumKPICard
                label={t('production:operatorBundleCompletion')}
                value={`${analytics.completionPct}%`}
                unit={`${analytics.completedQty.toLocaleString()} / ${Math.max(analytics.totalQty, m.ordered).toLocaleString()} ${t('common:pieces')}`}
                badge={
                  analytics.urgentTasksCount > 0
                    ? `${analytics.urgentTasksCount} ${t('production:priorityTaskQueue')}`
                    : t('production:onTrack')
                }
                badgeVariant={analytics.urgentTasksCount > 0 ? 'warning' : 'success'}
                progress={analytics.completionPct}
                subtitle={`${activeBundles.length} ${t('production:totalBundles')} · ${m.activeJobs} ${t('production:activeJobs')}`}
                onPress={() => router.push('/(app)/tasks/inbox')}
              />
            </View>

            <View style={styles.grid}>
              <CompactMetricCard
                label={t('production:totalBundles')}
                value={activeBundles.length}
                subtitle={`${analytics.totalQty.toLocaleString()} ${t('common:pieces')}`}
                tone="brand"
                icon={<Layers size={15} color={tokens.brand} />}
                onPress={() => router.push('/(app)/(tabs)/work')}
              />
              <CompactMetricCard
                label={t('production:priorityTaskQueue')}
                value={taskQueue.length}
                tone={analytics.urgentTasksCount > 0 ? 'warning' : 'success'}
                icon={<ListTodo size={15} color={analytics.urgentTasksCount > 0 ? tokens.warningText : tokens.successText} />}
                onPress={() => router.push('/(app)/tasks/inbox')}
              />
              <CompactMetricCard
                label={t('production:myReworkTasks')}
                value={analytics.reworkQty > 0 ? analytics.reworkQty : m.rework}
                tone={m.rework > 0 || analytics.reworkQty > 0 ? 'danger' : 'success'}
                icon={
                  <RotateCcw
                    size={15}
                    color={m.rework > 0 || analytics.reworkQty > 0 ? tokens.dangerText : tokens.successText}
                  />
                }
                onPress={() => router.push('/(app)/tasks/inbox')}
              />
              <CompactMetricCard
                label={t('production:openMachineIssues')}
                value={openIssues.length}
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
              rightLabel={`${analytics.completionPct}%`}
              segments={analytics.healthSegments}
              unit={t('common:pieces')}
            />

            <DashboardSection title={t('production:stationStageWorkload')} />
            <StagePipeline
              maxTotal={Math.max(1, analytics.totalQty)}
              stages={[
                { key: 'cut', label: t('production:cutting'), quantity: analytics.stageTotals.cutting, tone: 'brand' },
                { key: 'sew', label: t('production:sewing'), quantity: analytics.stageTotals.sewing, tone: 'brand' },
                { key: 'kaja', label: t('production:kaja'), quantity: analytics.stageTotals.kaja, tone: 'warning' },
                { key: 'iron', label: t('production:ironing'), quantity: analytics.stageTotals.ironing, tone: 'warning' },
                { key: 'ready', label: t('quality:passed'), quantity: analytics.stageTotals.readyQc, tone: 'success' },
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
              title={t('production:myOutputToday')}
              subtitle={t('production:shiftTarget')}
              actual={m.cut}
              target={m.ordered}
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
        ) : null}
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
