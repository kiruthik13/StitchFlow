import { LiveWorkPanel } from '../../features/operations/LiveWorkPanels';
import { useLiveDashboardData } from '../../features/operations/useLiveDashboardData';
import React, { useState } from 'react';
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
  HorizontalBarChart,
  StackedDistributionCard,
  PriorityActionCard,
  DashboardQuickAction,
  WorkOrderPreview,
  DashboardSkeleton,
} from '../../design-system/components/dashboard';
import type { HorizontalBarItem } from '../../design-system/components/dashboard';
import { AppButton } from '../../design-system/components/AppButton';
import { AppText } from '../../design-system/components/AppText';
import { AppCard } from '../../design-system/components/AppCard';
import { StatusBadge } from '../../design-system/components/StatusBadge';
import { GarmentTicketCard } from '../../design-system/components/GarmentTicketCard';
import { BottomScanAction } from '../../design-system/components/BottomScanAction';
import { spacing } from '../../design-system/tokens/spacing';
import { radii } from '../../design-system/tokens/radii';
import { QC_INSPECTIONS, CARTONS, BUNDLES } from '../../fixtures/mockData';
import {
  PackagePlus,
  Truck,
  History,
  ShieldCheck,
  PackageCheck,
  Box,
  ScanLine,
} from 'lucide-react-native';

export function PackingDashboard() {
  const { tokens } = useThemeStore();
  const { user, isDemoMode } = useAuthStore();
  const router = useRouter();
  const insets = useSafeAreaInsets();
  const { t } = useTranslation(['packing', 'common', 'production']);

  const live = useLiveDashboardData({ includeCartons: true, includeQuality: true });
  const packingQCInspection = QC_INSPECTIONS.find((q) => q.status === 'passed');
  const cartonList = isDemoMode ? CARTONS : (live.cartons.data ?? []);

  const m = isDemoMode
    ? {
        released: packingQCInspection?.releasedQty ?? 180,
        packed: 140,
        dispatched: 80,
        rework: packingQCInspection?.reworkQty ?? 15,
        rejected: packingQCInspection?.rejectedQty ?? 5,
      }
    : live.metrics.data;

  const pendingToPack = m ? Math.max(0, m.released - m.packed) : 0;
  const quarantinedQty = m ? Math.max(0, (m.rework ?? 0) + (m.rejected ?? 0)) : 0;

  const cartonStages = isDemoMode
    ? {
        open: CARTONS.filter((c) => c.status === 'open').length,
        sealed: CARTONS.filter((c) => c.status === 'sealed').length,
        handedOver: 0,
        dispatched: CARTONS.filter((c) => c.status === 'dispatched').length,
      }
    : {
        open: 0,
        sealed: (live.cartons.data ?? []).filter((c) => !c.receivedAt && !c.dispatchedAt).length,
        handedOver: (live.cartons.data ?? []).filter((c) => !!c.receivedAt && !c.dispatchedAt).length,
        dispatched: (live.cartons.data ?? []).filter((c) => !!c.dispatchedAt).length,
      };

  const packableBundleBars: HorizontalBarItem[] = isDemoMode
    ? BUNDLES.filter((b) => ['qc-passed', 'packing'].includes(b.status))
        .slice(0, 4)
        .map((b) => {
          const done = Math.min(b.quantity, Math.max(0, b.completedQty));
          const remaining = Math.max(0, b.quantity - done);
          return {
            key: b.id,
            label: `${b.bundleCode} · ${b.styleName}`,
            meta: `${b.size} ${b.color} · ${remaining} ${t('common:pieces')} left`,
            value: done,
            maxValue: Math.max(1, b.quantity),
            displayValue: `${done}/${b.quantity}`,
            tone: remaining === 0 ? 'success' : 'brand',
            onPress: () => router.push('/(app)/cartons/create'),
          };
        })
    : (live.qualityBundles.data ?? [])
        .filter((qb) => Number(qb.released ?? 0) > 0)
        .slice(0, 4)
        .map((qb) => {
          const released = Math.max(1, Number(qb.released ?? 0));
          const packed = Math.min(released, Number(qb.packed ?? 0));
          const remaining = Math.max(0, released - packed);
          return {
            key: String(qb.bundleId ?? qb.id ?? qb.bundleCode),
            label: `${qb.bundleCode ?? 'BUNDLE'} · ${qb.jobCode ?? ''}`,
            meta: `${remaining} ${t('common:pieces')} ${t('packing:packableBalance')}`,
            value: packed,
            maxValue: released,
            displayValue: `${packed}/${released}`,
            tone: remaining === 0 ? 'success' : 'brand',
            onPress: () => router.push('/(app)/cartons/create'),
          };
        });

  return (
    <View style={[styles.flex, { backgroundColor: tokens.background }]}>
      <DashboardHeader
        subtitle={`${t('common:roles.packing-staff')} · ${user?.lineName ?? 'Packing Line'}`}
        rightEl={
          <AppButton
            title={t('packing:newCarton')}
            size="sm"
            onPress={() => router.push('/(app)/cartons/create')}
          />
        }
      />

      <ScrollView
        contentContainerStyle={[styles.scroll, { paddingBottom: insets.bottom + 100 }]}
        showsVerticalScrollIndicator={false}
        refreshControl={
          !isDemoMode ? (
            <RefreshControl
              refreshing={live.metrics.isRefetching}
              onRefresh={() => {
                void live.metrics.refetch();
                void live.cartons.refetch();
                void live.qualityBundles.refetch();
              }}
              tintColor={tokens.brand}
            />
          ) : undefined
        }
      >
        {!isDemoMode && live.metrics.isLoading ? (
          <DashboardSkeleton />
        ) : m ? (
          <>
            <DashboardSection title={t('packing:todayOutput')} />
            <ProductionProgressCard
              title={t('packing:packedTotal')}
              subtitle={t('packing:authorizedLimit')}
              actual={m.packed}
              target={m.released}
            />

            <View style={styles.grid}>
              <CompactMetricCard
                label={t('packing:qcReleased')}
                value={m.released}
                tone="brand"
                icon={<ShieldCheck size={15} color={tokens.brand} />}
              />
              <CompactMetricCard
                label={t('packing:packedTotal')}
                value={m.packed}
                tone="success"
                icon={<PackageCheck size={15} color={tokens.successText} />}
              />
              <CompactMetricCard
                label={t('packing:authorizedLimit')}
                value={pendingToPack}
                tone={pendingToPack > 0 ? 'warning' : 'success'}
                icon={<Box size={15} color={pendingToPack > 0 ? tokens.warningText : tokens.successText} />}
              />
              <CompactMetricCard
                label={t('packing:totalCartons')}
                value={cartonList.length}
                tone="default"
                icon={<Truck size={15} color={tokens.textPrimary} />}
                onPress={() => router.push('/(app)/packing/handover')}
              />
            </View>

            <View style={{ marginTop: spacing[3] }}>
              <PriorityActionCard
                title={t('packing:qcReleased')}
                subtitle={t('packing:maxPackableQty', { qty: m.released })}
                count={pendingToPack}
                tone="brand"
                onPress={() => router.push('/(app)/cartons/create')}
              />
            </View>

            <DashboardSection title={t('packing:qcReleaseHeadroom')} />
            <StackedDistributionCard
              title={t('packing:qcReleased')}
              rightLabel={`${m.released.toLocaleString()} ${t('common:pieces')}`}
              segments={[
                { key: 'packed', label: t('packing:packedTotal'), value: m.packed, tone: 'success' },
                { key: 'avail', label: t('packing:packableBalance'), value: pendingToPack, tone: 'brand' },
                { key: 'quar', label: t('packing:quarantinedLabel'), value: quarantinedQty, tone: 'danger' },
              ]}
              unit={t('common:pieces')}
            />

            <DashboardSection title={t('packing:cartonHandoverPipeline')} />
            <StagePipeline
              maxTotal={Math.max(1, cartonList.length)}
              stages={[
                { key: 'open', label: t('packing:openCartons'), quantity: cartonStages.open, tone: 'warning' },
                { key: 'sealed', label: t('packing:sealedCartons'), quantity: cartonStages.sealed, tone: 'brand' },
                { key: 'handed', label: t('packing:handedOver'), quantity: cartonStages.handedOver, tone: 'success' },
                { key: 'disp', label: t('packing:dispatchedLabel'), quantity: cartonStages.dispatched, tone: 'success' },
              ]}
            />

            {packableBundleBars.length > 0 && (
              <>
                <DashboardSection title={t('packing:bundlePackability')} count={packableBundleBars.length} />
                <HorizontalBarChart items={packableBundleBars} />
              </>
            )}

            <DashboardSection title={t('packing:packingWorkflows')} />
            <View style={styles.grid}>
              <DashboardQuickAction
                icon={<PackagePlus size={18} color={tokens.brand} />}
                label={t('packing:createCarton')}
                onPress={() => router.push('/(app)/cartons/create')}
              />
              <DashboardQuickAction
                icon={<Truck size={18} color={tokens.brand} />}
                label={t('packing:storeHandover')}
                onPress={() => router.push('/(app)/packing/handover')}
              />
              <DashboardQuickAction
                icon={<History size={18} color={tokens.brand} />}
                label={t('packing:packingHistory')}
                onPress={() => router.push('/(app)/packing/history')}
              />
              <DashboardQuickAction
                icon={<ScanLine size={18} color={tokens.brand} />}
                label={t('packing:scanBundleToPack')}
                onPress={() => router.push('/(app)/(tabs)/scan')}
              />
              <DashboardQuickAction
                icon={<Box size={18} color={tokens.brand} />}
                label={t('production:smartTaskInbox', { defaultValue: 'Task Inbox' })}
                onPress={() => router.push('/(app)/tasks/inbox')}
              />
              <DashboardQuickAction
                icon={<PackageCheck size={18} color={tokens.brand} />}
                label={t('production:shiftHandover', { defaultValue: 'Shift Handover' })}
                onPress={() => router.push('/(app)/operations/shift-handover')}
              />
            </View>

            <DashboardSection title={t('packing:packedCartons')} count={cartonList.length} />
            <View style={{ gap: spacing[2] }}>
              {cartonList.slice(0, 4).map((c: any) => (
                <WorkOrderPreview
                  key={c.id}
                  code={c.cartonCode ?? c.barcode}
                  title={c.styleName || c.jobCode || 'Carton'}
                  subtitle={`${c.quantity} ${t('common:pieces')}`}
                  statusLabel={(c.status ?? (c.receivedAt ? 'HANDED OVER' : 'PACKED')).toUpperCase()}
                  statusVariant={c.receivedAt || c.status === 'sealed' ? 'success' : 'warning'}
                  onPress={() => router.push(`/(app)/cartons/${c.id}`)}
                />
              ))}
            </View>
          </>
        ) : null}
      </ScrollView>

      <BottomScanAction
        onPress={() => router.push('/(app)/(tabs)/scan')}
        label={t('packing:scanBundleToPack')}
      />
    </View>
  );
}

export function PackingWork() {
  const { tokens } = useThemeStore();
  const isDemoMode = useAuthStore((state) => state.isDemoMode);
  const { bundles } = useDemoStore();
  const router = useRouter();
  const insets = useSafeAreaInsets();
  const { t } = useTranslation(['packing', 'common']);
  const [selectedSize, setSelectedSize] = useState('L');
  if (!isDemoMode) return <LiveWorkPanel mode="packing" />;
  const packBundles = bundles.filter((b) => ['packing', 'packed'].includes(b.status));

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
          {t('packing:assignedPacking')}
        </AppText>
      </View>
      <ScrollView contentContainerStyle={[styles.scroll, { paddingBottom: 100 }]}>
        {packBundles.map((b) => (
          <View key={b.id} style={{ marginBottom: spacing[3] }}>
            <GarmentTicketCard
              bundle={b}
              selectedSize={selectedSize}
              onSizeSelect={setSelectedSize}
              showPackAction={b.status === 'packing'}
              onPackAction={() => router.push(`/(app)/bundles/${b.id}`)}
            />
          </View>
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
  grid2: {
    flexDirection: 'row',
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
  chipRow: {
    flexDirection: 'row',
    gap: spacing[2],
    marginBottom: spacing[2],
  },
  chip: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing[1.5],
    paddingHorizontal: spacing[3],
    paddingVertical: spacing[2.5],
    borderRadius: radii.xl,
    borderWidth: 1,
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
