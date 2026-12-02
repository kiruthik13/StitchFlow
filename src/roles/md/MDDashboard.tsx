import React, { useState } from 'react';
import { View, ScrollView, StyleSheet, RefreshControl, TouchableOpacity } from 'react-native';
import { useQuery } from '@tanstack/react-query';
import { masterRepository } from '../../services/repositories/masterRepository';
import { useLiveDashboardData } from '../../features/operations/useLiveDashboardData';
import { useRouter } from 'expo-router';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { useTranslation } from 'react-i18next';
import { useThemeStore } from '../../store/themeStore';
import { useAuthStore } from '../../store/authStore';
import { useDemoStore } from '../../store/demoStore';
import {
  DashboardHeader,
  DashboardSection,
  PremiumKPICard,
  CompactMetricCard,
  StagePipeline,
  QualitySummaryCard,
  ProductionTrendChart,
  HorizontalBarChart,
  StackedDistributionCard,
  PriorityActionCard,
  DashboardQuickAction,
  FactorySelector,
  DashboardErrorCard,
  DashboardSkeleton,
} from '../../design-system/components/dashboard';
import type { HorizontalBarItem } from '../../design-system/components/dashboard';
import {
  computeLineCapacityScale,
  computeMdOrderBookCategories,
  computeSafeRate,
  DashboardDateRange,
  filterJobsForScope,
  getTargetDateWindow,
} from '../../features/operations/dashboardCalculations';
import { AppCard } from '../../design-system/components/AppCard';
import { AppButton } from '../../design-system/components/AppButton';
import { AppText } from '../../design-system/components/AppText';
import { StatusBadge } from '../../design-system/components/StatusBadge';
import { SearchField } from '../../design-system/components/SearchField';
import { EmptyState } from '../../design-system/components/EmptyState';
import { spacing } from '../../design-system/tokens/spacing';
import { radii } from '../../design-system/tokens/radii';
import { FACTORIES, ALERTS } from '../../fixtures/mockData';
import {
  Zap,
  TrendingUp,
  AlertTriangle,
  Scissors,
  PackageCheck,
  Truck,
  ClipboardList,
  BarChart3,
  Building2,
  ChevronRight,
  Users,
} from 'lucide-react-native';

export function MDDashboard() {
  const { tokens } = useThemeStore();
  const { user, isDemoMode } = useAuthStore();
  const { jobs: demoJobs } = useDemoStore();
  const router = useRouter();
  const insets = useSafeAreaInsets();
  const { t } = useTranslation(['production', 'common', 'reports', 'quality']);

  const [selectedFactory, setSelectedFactory] = useState<string>('all');
  const [dateRange, setDateRange] = useState<DashboardDateRange>('all');

  const dateWindow = getTargetDateWindow(dateRange);
  const live = useLiveDashboardData({
    includeFactories: true,
    includeJobs: true,
    includeLineBalance: selectedFactory !== 'all',
    factoryId: selectedFactory === 'all' ? undefined : selectedFactory,
    targetFrom: dateWindow.targetFrom,
    targetTo: dateWindow.targetTo,
  });

  const factoryItems = isDemoMode
    ? [{ id: 'all', label: t('common:all') || 'All' }, ...FACTORIES.map((f) => ({ id: f.id, label: f.name }))]
    : [
        { id: 'all', label: t('common:all') || 'All' },
        ...(live.factories.data ?? []).map((f) => ({ id: f.id, label: f.name })),
      ];

  const scopedJobs = isDemoMode
    ? filterJobsForScope(demoJobs, selectedFactory, dateRange)
    : filterJobsForScope(live.jobs.data ?? [], selectedFactory, dateRange);

  const m = isDemoMode
    ? {
        jobs: scopedJobs.filter((j) => j.status !== 'cancelled').length,
        activeJobs: scopedJobs.filter((j) => j.status === 'active').length,
        drafts: scopedJobs.filter((j) => j.status === 'draft').length,
        pastTarget: scopedJobs.filter((j) => j.status === 'on-hold').length,
        ordered: scopedJobs.reduce((s, j) => s + j.orderQuantity, 0),
        cut: scopedJobs.reduce((s, j) => s + j.cuttingQty, 0),
        inspected: scopedJobs.reduce((s, j) => s + j.packingQty + j.reworkQty + j.rejectedQty, 0),
        rework: scopedJobs.reduce((s, j) => s + j.reworkQty, 0),
        rejected: scopedJobs.reduce((s, j) => s + j.rejectedQty, 0),
        released: scopedJobs.reduce((s, j) => s + j.packingQty, 0),
        packed: scopedJobs.reduce((s, j) => s + j.packingQty, 0),
        dispatched: scopedJobs.reduce((s, j) => s + Math.floor(j.packingQty * 0.6), 0),
        pendingShipments: 2,
        incomingTransfers: 1,
      }
    : live.metrics.data;

  const passedQty = m ? Math.max(0, m.inspected - m.rework - m.rejected) : 0;
  const completionRate = computeSafeRate(m?.packed ?? 0, m?.ordered ?? 0);
  const cutRate = computeSafeRate(m?.cut ?? 0, m?.ordered ?? 0);
  const qcPassRate = computeSafeRate(passedQty, m?.inspected ?? 0);
  const packYieldRate = computeSafeRate(m?.packed ?? 0, m?.released ?? 0);
  const dispYieldRate = computeSafeRate(m?.dispatched ?? 0, m?.packed ?? 0);

  const orderBook = m
    ? computeMdOrderBookCategories({
        metrics: m,
        jobs: scopedJobs.length > 0 ? scopedJobs : undefined,
      })
    : null;

  const lineScale = computeLineCapacityScale(live.lineBalance.data?.lines ?? []);
  const lineLoadBars: HorizontalBarItem[] = isDemoMode
    ? []
    : lineScale.items.slice(0, 5).map((line) => ({
        key: line.lineId,
        label: line.lineName,
        meta: `${line.effectiveOperators} ${t('production:lineStrength')} · ${line.stoppedMachines} ${t('production:openMachineIssues')}`,
        value: Number(line.loadPercent.toFixed(1)),
        maxValue: lineScale.scaleMax,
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

  const handleRefresh = () => {
    void live.metrics.refetch();
    void live.factories.refetch();
    void live.jobs.refetch();
    void live.lineBalance.refetch();
  };
  const hasPrimaryError = !isDemoMode && live.metrics.isError;
  const hasSecondaryError =
    !isDemoMode && (live.factories.isError || live.jobs.isError || (selectedFactory !== 'all' && live.lineBalance.isError));

  return (
    <View style={[styles.flex, { backgroundColor: tokens.background }]}>
      <DashboardHeader
        subtitle={`${t('production:executiveGroupOverview')} · ${t('common:roles.md')}`}
        unreadCount={m ? m.pastTarget + m.drafts : 0}
      />

      <ScrollView
        contentContainerStyle={[styles.scroll, { paddingBottom: insets.bottom + spacing[8] }]}
        showsVerticalScrollIndicator={false}
        refreshControl={
          !isDemoMode ? (
            <RefreshControl
              refreshing={live.metrics.isRefetching || live.lineBalance.isRefetching || live.jobs.isRefetching}
              onRefresh={handleRefresh}
              tintColor={tokens.brand}
            />
          ) : undefined
        }
      >
        {/* Factory & Date Range Controls */}
        <FactorySelector items={factoryItems} selectedId={selectedFactory} onSelect={setSelectedFactory} />
        <View style={styles.rangeRow}>
          {(['all', 'today', '7d', '30d'] as const).map((r) => {
            const active = dateRange === r;
            return (
              <AppCard
                key={r}
                padding={spacing[1.5]}
                style={[
                  styles.rangeChip,
                  {
                    backgroundColor: active ? tokens.brandLight : tokens.surface,
                    borderColor: active ? tokens.brand : tokens.border,
                  },
                ]}
              >
                <AppText
                  variant="caption"
                  bold
                  onPress={() => setDateRange(r)}
                  style={{ color: active ? tokens.brand : tokens.textSecondary, textAlign: 'center' }}
                >
                  {r === 'all' ? (t('common:all') || 'ALL').toUpperCase() : r.toUpperCase()}
                </AppText>
              </AppCard>
            );
          })}
        </View>

        {!isDemoMode && live.metrics.isLoading ? (
          <DashboardSkeleton />
        ) : hasPrimaryError ? (
          <DashboardErrorCard
            title={t('common:dashboardLoadErrorTitle')}
            message={t('common:dashboardLoadErrorSub')}
            retryLabel={t('common:retry')}
            onRetry={handleRefresh}
          />
        ) : m && orderBook ? (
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

            {/* Executive Hero KPI */}
            <DashboardSection title={t('production:manufacturingGroupSummary')} />
            <PremiumKPICard
              label={t('production:totalJobs')}
              value={m.jobs}
              unit={`${m.activeJobs} ${t('production:activeJobs')}`}
              subtitle={`${m.ordered.toLocaleString()} ${t('common:pieces')} · ${completionRate.display} ${t('production:packingPieces')}`}
              badge={m.pastTarget > 0 ? `${m.pastTarget} ${t('production:highRiskOrders')}` : `${m.activeJobs} ACTIVE`}
              badgeVariant={m.pastTarget > 0 ? 'danger' : 'success'}
              progress={completionRate.barPct}
              accentColor={tokens.brand}
              onPress={() => router.push('/(app)/jobs')}
            />

            {/* Asymmetric 2x2 Operational KPIs */}
            <View style={styles.grid}>
              <CompactMetricCard
                label={t('production:highRiskOrders')}
                value={m.pastTarget}
                tone={m.pastTarget > 0 ? 'danger' : 'success'}
                icon={<AlertTriangle size={15} color={m.pastTarget > 0 ? tokens.dangerText : tokens.successText} />}
                onPress={() => router.push('/(app)/jobs?filter=high-risk' as never)}
              />
              <CompactMetricCard
                label={t('production:cuttingPieces')}
                value={m.cut}
                tone="brand"
                icon={<Scissors size={15} color={tokens.brand} />}
                onPress={() => router.push('/(app)/jobs')}
              />
              <CompactMetricCard
                label={t('production:packingPieces')}
                value={m.packed}
                tone="success"
                icon={<PackageCheck size={15} color={tokens.successText} />}
                onPress={() => router.push('/(app)/(tabs)/reports')}
              />
              <CompactMetricCard
                label={t('production:actualDispatched')}
                value={m.dispatched}
                tone="default"
                icon={<Truck size={15} color={tokens.textPrimary} />}
                onPress={() => router.push('/(app)/store/dispatch')}
              />
            </View>

            {/* Stage-Wise Production Pipeline */}
            <DashboardSection title={t('production:activeStages')} />
            <StagePipeline
              maxTotal={Math.max(1, m.ordered)}
              stages={[
                { key: 'cut', label: t('production:cuttingPieces'), quantity: m.cut, tone: 'brand' },
                { key: 'insp', label: t('production:actualInspected'), quantity: m.inspected, tone: 'brand' },
                { key: 'rel', label: t('production:bundleWorkflow_release'), quantity: m.released, tone: 'success' },
                { key: 'pack', label: t('production:packingPieces'), quantity: m.packed, tone: 'success' },
                { key: 'disp', label: t('production:actualDispatched'), quantity: m.dispatched, tone: 'brand' },
              ]}
            />

            {/* Quality Distribution */}
            <DashboardSection title={t('quality:qcSummary') || 'Quality & Rework Summary'} />
            <QualitySummaryCard
              inspected={m.inspected}
              passed={passedQty}
              rework={m.rework}
              rejected={m.rejected}
              released={m.released}
              labels={{
                passed: t('quality:passed') || 'Passed',
                rework: t('quality:rework') || 'Rework',
                rejected: t('quality:rejected') || 'Rejected',
                released: t('production:bundleWorkflow_release'),
                passRate: t('quality:passRate') || 'Pass Rate',
              }}
            />

            {/* Stage Throughput Chart */}
            <DashboardSection title={t('production:executiveAnalytics')} />
            <ProductionTrendChart
              bars={[
                { label: 'Cut', value: m.cut, tone: 'brand' },
                { label: 'QC', value: m.inspected, tone: 'brand' },
                { label: 'Pass', value: passedQty, tone: 'success' },
                { label: 'Pack', value: m.packed, tone: 'success' },
                { label: 'Ship', value: m.dispatched, tone: 'warning' },
              ]}
            />

            {/* Order Book Health & Conversion Yield */}
            <DashboardSection title={t('production:orderBookHealth')} />
            <StackedDistributionCard
              title={t('production:totalJobs')}
              rightLabel={`${orderBook.totalJobs}`}
              segments={[
                {
                  key: 'ontrack',
                  label: t('production:activeOnTrack'),
                  value: orderBook.activeOnTrack,
                  tone: 'success',
                },
                { key: 'draft', label: t('production:approvals'), value: orderBook.draft, tone: 'warning' },
                { key: 'risk', label: t('production:highRiskOrders'), value: orderBook.highRisk, tone: 'danger' },
                ...(orderBook.other > 0
                  ? [{ key: 'other', label: t('production:otherOrders'), value: orderBook.other, tone: 'neutral' as const }]
                  : []),
              ]}
            />

            <DashboardSection title={t('production:orderToDispatchYield')} />
            <HorizontalBarChart
              items={[
                {
                  key: 'cut-yield',
                  label: t('production:cuttingPieces'),
                  meta: `${m.cut.toLocaleString()} / ${m.ordered.toLocaleString()}`,
                  value: cutRate.barPct,
                  maxValue: 100,
                  displayValue: cutRate.display,
                  tone: (cutRate.pct ?? 0) >= 75 ? 'success' : 'brand',
                },
                {
                  key: 'qc-pass',
                  label: t('quality:passRate') || 'Pass Rate',
                  meta: `${passedQty.toLocaleString()} / ${m.inspected.toLocaleString()}`,
                  value: qcPassRate.barPct,
                  maxValue: 100,
                  displayValue: qcPassRate.display,
                  tone: qcPassRate.pct === null ? 'brand' : qcPassRate.pct >= 90 ? 'success' : qcPassRate.pct >= 75 ? 'warning' : 'danger',
                },
                {
                  key: 'pack-yield',
                  label: t('production:packingPieces'),
                  meta: `${m.packed.toLocaleString()} / ${m.released.toLocaleString()}`,
                  value: packYieldRate.barPct,
                  maxValue: 100,
                  displayValue: packYieldRate.display,
                  tone: (packYieldRate.pct ?? 0) >= 80 ? 'success' : 'brand',
                },
                {
                  key: 'disp-yield',
                  label: t('production:actualDispatched'),
                  meta: `${m.dispatched.toLocaleString()} / ${m.packed.toLocaleString()}`,
                  value: dispYieldRate.barPct,
                  maxValue: 100,
                  displayValue: dispYieldRate.display,
                  tone: dispYieldRate.pct === null ? 'brand' : dispYieldRate.pct >= 75 ? 'success' : 'warning',
                },
              ]}
            />

            {lineLoadBars.length > 0 && (
              <>
                <DashboardSection
                  title={t('production:lineCapacityLoad')}
                  actionLabel={t('common:viewAll')}
                  onAction={() => router.push('/(app)/planning/line-balancing')}
                />
                <HorizontalBarChart items={lineLoadBars} />
              </>
            )}

            {/* Critical Alerts & Insights */}
            {(m.pastTarget > 0 || m.pendingShipments > 0 || isDemoMode) && (
              <>
                <DashboardSection title={t('production:criticalAlerts')} />
                <View style={{ gap: spacing[2] }}>
                  {m.pastTarget > 0 && (
                    <PriorityActionCard
                      title={t('production:highRiskOrders')}
                      subtitle={t('production:delayBufferAlerts')}
                      count={m.pastTarget}
                      tone="danger"
                      onPress={() => router.push('/(app)/md/bottlenecks')}
                    />
                  )}
                  {m.pendingShipments > 0 && (
                    <PriorityActionCard
                      title={t('inventory:dispatchManifest') || 'Pending Shipments'}
                      subtitle={t('production:approvals')}
                      count={m.pendingShipments}
                      tone="warning"
                      onPress={() => router.push('/(app)/store/dispatch')}
                    />
                  )}
                  {isDemoMode &&
                    ALERTS.filter((a) => !a.isRead).slice(0, 1).map((a) => (
                      <PriorityActionCard
                        key={a.id}
                        title={a.title}
                        subtitle={a.message}
                        tone={a.severity === 'critical' ? 'danger' : 'warning'}
                        onPress={() => router.push('/(app)/md/bottlenecks')}
                      />
                    ))}
                </View>
              </>
            )}

            {/* Executive Shortcuts */}
            <DashboardSection title={t('production:factoryOperations')} />
            <View style={styles.grid}>
              <DashboardQuickAction
                icon={<Users size={18} color={tokens.brand} />}
                label={t('production:usersAndRoster', { defaultValue: 'Users & Roster' })}
                onPress={() => router.push('/(app)/management/users')}
              />
              <DashboardQuickAction
                icon={<Zap size={18} color={tokens.brand} />}
                label={t('production:bottleneckAnalytics')}
                onPress={() => router.push('/(app)/md/bottlenecks')}
              />
              <DashboardQuickAction
                icon={<TrendingUp size={18} color={tokens.brand} />}
                label={t('production:samEfficiency')}
                onPress={() => router.push('/(app)/md/sam-efficiency')}
              />
              <DashboardQuickAction
                icon={<BarChart3 size={18} color={tokens.brand} />}
                label={t('reports:reportsAndLogs')}
                onPress={() => router.push('/(app)/(tabs)/reports')}
              />
              <DashboardQuickAction
                icon={<ClipboardList size={18} color={tokens.brand} />}
                label={t('production:workOrders')}
                onPress={() => router.push('/(app)/jobs')}
              />
              <DashboardQuickAction
                icon={<AlertTriangle size={18} color={tokens.warningText} />}
                label={t('production:exceptionCenter', { defaultValue: 'Exception Center' })}
                onPress={() => router.push('/(app)/exceptions')}
              />
              <DashboardQuickAction
                icon={<BarChart3 size={18} color={tokens.brand} />}
                label={t('production:dailyDigest', { defaultValue: 'Daily Digest' })}
                onPress={() => router.push('/(app)/reports/daily-digest')}
              />
              <DashboardQuickAction
                icon={<TrendingUp size={18} color={tokens.brand} />}
                label={t('production:lineBalancing', { defaultValue: 'Line Balancing' })}
                onPress={() => router.push('/(app)/planning/line-balancing')}
              />
              <DashboardQuickAction
                icon={<Scissors size={18} color={tokens.brand} />}
                label={t('quality:reworkCost', { defaultValue: 'Rework Cost' })}
                onPress={() => router.push('/(app)/planning/rework-cost')}
              />
              <DashboardQuickAction
                icon={<Zap size={18} color={tokens.brand} />}
                label={t('production:wipAging', { defaultValue: 'WIP Aging' })}
                onPress={() => router.push('/(app)/planning/wip-aging')}
              />
              <DashboardQuickAction
                icon={<Building2 size={18} color={tokens.brand} />}
                label={t('production:skillMatrix', { defaultValue: 'Skill Matrix' })}
                onPress={() => router.push('/(app)/planning/skills')}
              />
              <DashboardQuickAction
                icon={<AlertTriangle size={18} color={tokens.brand} />}
                label={t('quality:defectHeatmap', { defaultValue: 'Defect Heatmap' })}
                onPress={() => router.push('/(app)/inspections/defect-heatmap')}
              />
              <DashboardQuickAction
                icon={<Truck size={18} color={tokens.brand} />}
                label={t('inventory:fabricTraceability', { defaultValue: 'Fabric Traceability' })}
                onPress={() => router.push('/(app)/store/fabric-traceability')}
              />
            </View>
          </>
        ) : null}
      </ScrollView>
    </View>
  );
}

export function MDWork() {
  const { tokens } = useThemeStore();
  const { user, isDemoMode } = useAuthStore();
  const insets = useSafeAreaInsets();
  const router = useRouter();
  const { t } = useTranslation(['production', 'common', 'errors']);
  const [search, setSearch] = useState('');

  const factoriesQuery = useQuery({
    queryKey: ['md-factories', user?.id],
    queryFn: () => masterRepository.getFactories(),
    enabled: !isDemoMode && !!user?.id,
  });

  const allFactories = isDemoMode ? FACTORIES : (factoriesQuery.data ?? []);
  const q = search.trim().toLowerCase();
  const factories = q
    ? allFactories.filter(
        (f) =>
          f.name.toLowerCase().includes(q) ||
          f.code.toLowerCase().includes(q) ||
          f.location.toLowerCase().includes(q),
      )
    : allFactories;

  const totalUnits = allFactories.reduce((s, f) => s + (f.unitsCount ?? 1), 0);
  const activeLinesTotal = allFactories.reduce((s, f) => s + (f.activeLines ?? 0), 0);

  return (
    <View style={[styles.flex, { backgroundColor: tokens.background }]}>
      <DashboardHeader subtitle={`${t('production:factoriesAndUnits')} · ${t('common:roles.md')}`} />

      <ScrollView
        contentContainerStyle={[styles.scroll, { paddingBottom: insets.bottom + spacing[8] }]}
        showsVerticalScrollIndicator={false}
        refreshControl={
          !isDemoMode ? (
            <RefreshControl
              refreshing={factoriesQuery.isRefetching}
              onRefresh={() => void factoriesQuery.refetch()}
              tintColor={tokens.brand}
            />
          ) : undefined
        }
      >
        <View style={styles.grid}>
          <CompactMetricCard
            label={t('production:operatingPlants')}
            value={allFactories.length}
            tone="brand"
            icon={<Building2 size={15} color={tokens.brand} />}
          />
          <CompactMetricCard
            label={t('production:activeLines')}
            value={activeLinesTotal}
            subtitle={`${totalUnits} ${t('production:factoriesAndUnits')}`}
            tone="success"
            icon={<TrendingUp size={15} color={tokens.successText} />}
          />
        </View>

        <View style={{ marginTop: spacing[3], marginBottom: spacing[2] }}>
          <SearchField
            value={search}
            onChangeText={setSearch}
            placeholder={t('production:factoriesAndUnits')}
          />
        </View>

        {!isDemoMode && factoriesQuery.isLoading ? (
          <DashboardSkeleton />
        ) : !isDemoMode && factoriesQuery.isError ? (
          <View style={{ gap: spacing[3] }}>
            <EmptyState title={t('errors:serverError')} />
            <AppButton title={t('common:refresh')} onPress={() => void factoriesQuery.refetch()} />
          </View>
        ) : factories.length === 0 ? (
          <EmptyState title={t('common:noData')} />
        ) : (
          <View style={{ gap: spacing[2.5] }}>
            {factories.map((f) => {
              const ordered = f.orderedQty ?? 0;
              const packed = f.packedQty ?? 0;
              const eff = isDemoMode
                ? f.id === 'factory-a'
                  ? 82
                  : 68
                : ordered > 0
                  ? Math.min(100, Math.round((packed / ordered) * 100))
                  : 0;
              return (
                <TouchableOpacity
                  key={f.id}
                  onPress={() =>
                    router.push({
                      pathname: '/(app)/md/factory/[id]' as never,
                      params: { id: f.id },
                    } as never)
                  }
                  activeOpacity={0.85}
                >
                  <AppCard padding={spacing[4]}>
                    <View style={styles.factoryRow}>
                      <View style={{ flex: 1 }}>
                        <View style={{ flexDirection: 'row', alignItems: 'center', gap: spacing[1.5] }}>
                          <AppText variant="caption" mono bold style={{ color: tokens.brand }}>
                            {f.code}
                          </AppText>
                          {(f.openIssuesCount ?? 0) > 0 && (
                            <StatusBadge label={`${f.openIssuesCount} ALERT`} variant="danger" size="sm" />
                          )}
                        </View>
                        <AppText variant="h4" bold style={{ color: tokens.textPrimary, marginTop: 2 }}>
                          {f.name}
                        </AppText>
                        <AppText variant="caption" color="secondary" style={{ marginTop: 2 }}>
                          {f.location}
                        </AppText>
                      </View>
                      <ChevronRight size={18} color={tokens.textSecondary} />
                    </View>

                    <View style={[styles.rowStats, { borderTopColor: tokens.border, borderTopWidth: 1 }]}>
                      <View style={{ flex: 1 }}>
                        <AppText variant="caption" color="secondary">{t('production:lines')}</AppText>
                        <AppText variant="label" bold mono>{f.activeLines}/{f.totalLines}</AppText>
                      </View>
                      <View style={{ flex: 1 }}>
                        <AppText variant="caption" color="secondary">{t('production:capacity')}</AppText>
                        <AppText variant="label" bold mono>{f.capacity}</AppText>
                      </View>
                      <View style={{ flex: 1 }}>
                        <AppText variant="caption" color="secondary">{t('production:activeJobs')}</AppText>
                        <AppText variant="label" bold mono>{f.activeJobsCount ?? (isDemoMode ? 2 : 0)}</AppText>
                      </View>
                      <View style={{ flex: 1 }}>
                        <AppText variant="caption" color="secondary">{t('common:efficiency')}</AppText>
                        <AppText
                          variant="label"
                          bold
                          mono
                          style={{ color: eff >= 80 ? tokens.successText : tokens.warningText }}
                        >
                          {eff}%
                        </AppText>
                      </View>
                    </View>
                  </AppCard>
                </TouchableOpacity>
              );
            })}
          </View>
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
  grid2: {
    flexDirection: 'row',
  },
  quickGrid: {
    flexDirection: 'row',
    gap: spacing[2.5],
  },
  quickCard: {
    flex: 1,
    padding: spacing[3.5],
    borderRadius: radii.xl,
    borderWidth: 1,
  },
  execIconCircle: {
    width: 38,
    height: 38,
    borderRadius: radii.md,
    alignItems: 'center',
    justifyContent: 'center',
    marginBottom: spacing[1],
  },
  factoryRow: {
    flexDirection: 'row',
    alignItems: 'flex-start',
  },
  progressBg: {
    height: 6,
    borderRadius: 3,
    overflow: 'hidden',
  },
  progressFill: {
    height: '100%',
    borderRadius: 3,
  },
  alertRow: {
    flexDirection: 'row',
    alignItems: 'center',
    padding: spacing[3],
    borderRadius: radii.xl,
    borderLeftWidth: 3,
    borderWidth: 1,
    marginBottom: spacing[2],
    gap: spacing[2],
  },
  riskRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing[2],
  },
  rowStats: {
    flexDirection: 'row',
    marginTop: spacing[3],
    paddingTop: spacing[2.5],
  },
  grid: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    justifyContent: 'space-between',
    gap: spacing[2.5],
    marginTop: spacing[2.5],
  },
  rangeRow: {
    flexDirection: 'row',
    gap: spacing[2],
    marginTop: spacing[2],
  },
  rangeChip: {
    flex: 1,
    borderWidth: 1,
    borderRadius: radii.md,
  },
});
