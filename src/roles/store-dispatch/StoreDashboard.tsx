import React, { useMemo, useState } from 'react';
import { View, ScrollView, StyleSheet, RefreshControl } from 'react-native';
import { useRouter } from 'expo-router';
import { useTranslation } from 'react-i18next';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import {
  ArrowDownLeft,
  ArrowUpRight,
  PackageCheck,
  Truck,
  FileCheck2,
  ArrowLeftRight,
  Boxes,
  ClipboardList,
  Plane,
  Layers,
  AlertCircle,
  CheckCircle2,
  ScanLine,
} from 'lucide-react-native';
import { LiveWorkPanel } from '../../features/operations/LiveWorkPanels';
import {
  useLiveDashboardData,
  LiveCartonItem,
  LiveManifestItem,
  LiveRawTransferItem,
  LiveRawCountItem,
  LiveCutStockHandoverItem,
  LiveStockItem,
} from '../../features/operations/useLiveDashboardData';
import { useThemeStore } from '../../store/themeStore';
import { useAuthStore } from '../../store/authStore';
import {
  DashboardHeader,
  DashboardSection,
  PremiumKPICard,
  CompactMetricCard,
  StagePipeline,
  ProductionTrendChart,
  HorizontalBarChart,
  StackedDistributionCard,
  PriorityActionCard,
  WorkOrderPreview,
  DashboardErrorCard,
  DashboardSkeleton,
} from '../../design-system/components/dashboard';
import type {
  PipelineStageItem,
  HorizontalBarItem,
  DistributionSegment,
} from '../../design-system/components/dashboard';
import { computeStoreReadiness } from '../../features/operations/dashboardCalculations';
import { FilterBar } from '../../design-system/components/FilterBar';
import { QuickOperationsGrid, QuickOperation } from '../../design-system/components/QuickOperationsGrid';
import { BottomScanAction } from '../../design-system/components/BottomScanAction';
import { AppText } from '../../design-system/components/AppText';
import { AppCard } from '../../design-system/components/AppCard';
import { spacing } from '../../design-system/tokens/spacing';
import { radii } from '../../design-system/tokens/radii';
import { STOCK_ITEMS, CARTONS } from '../../fixtures/mockData';
import { formatQuantity } from '../../utils/formatters';

type DemoCarton = (typeof CARTONS)[number];

type StoreFocusTab = 'overview' | 'raw' | 'cut' | 'dispatch';

interface AlertItem {
  id: string;
  title: string;
  subtitle: string;
  count?: number;
  tone: 'danger' | 'warning' | 'brand';
  route: string;
  group: Exclude<StoreFocusTab, 'overview'>;
}

interface PreviewCardItem {
  id: string;
  code: string;
  title: string;
  subtitle: string;
  statusLabel: string;
  statusVariant: 'success' | 'warning' | 'danger' | 'info' | 'neutral' | 'brand';
  progressPct?: number;
  route?: string;
}

const DEMO_MANIFESTS: LiveManifestItem[] = [
  {
    id: 'man-demo-1',
    carrier: 'BlueLine Freight',
    vehicle: 'TN-39-AB-4410',
    seal: 'SL-88412',
    destination: 'Chennai Port Terminal',
    cartons: 2,
    quantity: 48,
    createdAt: '2026-11-23T08:30:00Z',
    approvedAt: '2026-11-23T10:15:00Z',
    dispatchedAt: null,
    gatePass: null,
    jobCodes: ['JOB-1001'],
  },
];

const DEMO_TRANSFERS: LiveRawTransferItem[] = [
  {
    id: 'tr-demo-1',
    sku: 'FAB-PK-240',
    baseUnit: 'gram',
    quantity: 120000,
    receivedAt: null,
    disputedAt: null,
    returnedAt: null,
    source: 'Unit A Raw Store',
    destination: 'Tirupur Unit 2 Store',
  },
];

const DEMO_CUT_STOCK: LiveCutStockHandoverItem[] = [
  {
    id: 'cs-demo-1',
    bundleCode: 'BND-00521',
    direction: 'output-in',
    quantity: 120,
    status: 'pending',
    returnVerifiedAt: null,
    returnApprovedAt: null,
  },
  {
    id: 'cs-demo-2',
    bundleCode: 'BND-00522',
    direction: 'output-out',
    quantity: 80,
    status: 'received',
    returnVerifiedAt: null,
    returnApprovedAt: null,
  },
];

function isDemoCarton(item: DemoCarton | LiveCartonItem): item is DemoCarton {
  return 'cartonCode' in item;
}

function getCartonStage(carton: DemoCarton | LiveCartonItem): 'pending' | 'inStore' | 'ready' | 'dispatched' {
  if (isDemoCarton(carton)) {
    if (carton.status === 'dispatched') return 'dispatched';
    if (carton.status === 'sealed') return 'inStore';
    return 'pending';
  }
  if (carton.dispatchedAt) return 'dispatched';
  if (carton.approvedAt) return 'ready';
  if (carton.receivedAt) return 'inStore';
  return 'pending';
}

export function StoreDashboard() {
  const { tokens } = useThemeStore();
  const { user, isDemoMode } = useAuthStore();
  const router = useRouter();
  const insets = useSafeAreaInsets();
  const { t } = useTranslation(['inventory', 'common', 'production']);
  const [focusTab, setFocusTab] = useState<StoreFocusTab>('overview');

  const live = useLiveDashboardData({
    includeStock: true,
    includeCartons: true,
    includeStoreOps: true,
  });

  const stockItems: LiveStockItem[] = isDemoMode
    ? STOCK_ITEMS.map((s) => ({
        id: s.id,
        sku: s.code,
        name: s.name,
        baseUnit: s.unit,
        quantity: s.currentStock,
        locationName: s.locationName,
      }))
    : (live.stock.data ?? []);

  const cartonList: Array<DemoCarton | LiveCartonItem> = isDemoMode ? CARTONS : (live.cartons.data ?? []);
  const manifestList: LiveManifestItem[] = isDemoMode ? DEMO_MANIFESTS : (live.manifests.data ?? []);
  const transferList: LiveRawTransferItem[] = isDemoMode ? DEMO_TRANSFERS : (live.transfers.data ?? []);
  const countList: LiveRawCountItem[] = isDemoMode ? [] : (live.counts.data ?? []);
  const cutStockList: LiveCutStockHandoverItem[] = isDemoMode ? DEMO_CUT_STOCK : (live.cutStockHandovers.data ?? []);
  const locationList = live.locations.data ?? [];

  const derived = useMemo(() => {
    const lowOrOutStock = isDemoMode
      ? STOCK_ITEMS.filter((s) => s.currentStock < s.minimumStock).map((s) => ({
          id: s.id,
          name: s.name,
          subtitle: `${s.currentStock} / ${s.minimumStock} ${s.unit} · ${s.locationName}`,
          isOut: s.currentStock <= 0,
        }))
      : stockItems
          .filter((s) => (s.quantity ?? 0) <= 0)
          .map((s) => ({
            id: s.id,
            name: s.name || s.sku || s.id,
            subtitle: `${s.sku ?? ''} · ${s.quantity ?? 0} ${s.baseUnit ?? ''}`.trim(),
            isOut: true,
          }));

    const stageCounts = { pending: 0, inStore: 0, ready: 0, dispatched: 0 };
    for (const c of cartonList) {
      stageCounts[getCartonStage(c)] += 1;
    }

    const manifestsPendingApproval = manifestList.filter((m) => !m.approvedAt && !m.dispatchedAt);
    const manifestsReady = manifestList.filter((m) => !!m.approvedAt && !m.dispatchedAt);
    const manifestsDispatched = manifestList.filter((m) => !!m.dispatchedAt);

    const disputedTransfers = transferList.filter((tr) => !!tr.disputedAt && !tr.returnedAt);
    const inTransitTransfers = transferList.filter((tr) => !tr.receivedAt && !tr.returnedAt && !tr.disputedAt);

    const pendingCutStock = cutStockList.filter((h) => h.status === 'pending');
    const returnCheckCutStock = cutStockList.filter((h) => h.status === 'rejected' && !h.returnApprovedAt);
    const outputInCount = cutStockList.filter((h) => h.direction === 'output-in').length;
    const outputOutCount = cutStockList.filter((h) => h.direction === 'output-out').length;

    const pendingCounts = countList.filter((cnt) => !cnt.approvedAt);
    const activeRacksCount = isDemoMode ? 4 : locationList.filter((loc) => loc.isActive).length;

    const readyTotal = stageCounts.ready + manifestsReady.reduce((sum, m) => sum + (m.cartons || 0), 0);
    const readiness = computeStoreReadiness(cartonList);

    return {
      lowOrOutStock,
      stageCounts,
      manifestsPendingApproval,
      manifestsReady,
      manifestsDispatched,
      disputedTransfers,
      inTransitTransfers,
      pendingCutStock,
      returnCheckCutStock,
      outputInCount,
      outputOutCount,
      pendingCounts,
      activeRacksCount,
      readyTotal,
      readinessRate: readiness.rate,
    };
  }, [isDemoMode, stockItems, cartonList, manifestList, transferList, cutStockList, countList, locationList]);

  const metricsData = isDemoMode
    ? {
        incomingTransfers: DEMO_TRANSFERS.length,
        pendingShipments: derived.stageCounts.pending + derived.stageCounts.inStore,
        packed: derived.stageCounts.inStore + derived.stageCounts.ready,
        dispatched: derived.stageCounts.dispatched,
      }
    : live.metrics.data;

  const urgentAlerts = useMemo<AlertItem[]>(() => {
    const items: AlertItem[] = [];
    if (derived.manifestsReady.length > 0) {
      items.push({
        id: 'alert-manifests-ready',
        title: t('inventory:approvedToShipAlert'),
        subtitle: t('inventory:approvedToShipSub', { count: derived.manifestsReady.length }),
        count: derived.manifestsReady.length,
        tone: 'brand',
        route: '/(app)/store/dispatch',
        group: 'dispatch',
      });
    }
    if (derived.stageCounts.pending > 0) {
      items.push({
        id: 'alert-cartons-receipt',
        title: t('inventory:pendingCartonReceiptAlert'),
        subtitle: t('inventory:pendingCartonReceiptSub', { count: derived.stageCounts.pending }),
        count: derived.stageCounts.pending,
        tone: 'warning',
        route: '/(app)/store/dispatch',
        group: 'dispatch',
      });
    }
    if (derived.disputedTransfers.length > 0) {
      items.push({
        id: 'alert-transfers-disputed',
        title: t('inventory:disputedTransfersAlert'),
        subtitle: t('inventory:disputedTransfersSub', { count: derived.disputedTransfers.length }),
        count: derived.disputedTransfers.length,
        tone: 'danger',
        route: '/(app)/store/inter-factory-transfer',
        group: 'raw',
      });
    }
    if (derived.inTransitTransfers.length > 0) {
      items.push({
        id: 'alert-transfers-transit',
        title: t('inventory:inTransitTransfersAlert'),
        subtitle: t('inventory:inTransitTransfersSub', { count: derived.inTransitTransfers.length }),
        count: derived.inTransitTransfers.length,
        tone: 'brand',
        route: '/(app)/store/inter-factory-transfer',
        group: 'raw',
      });
    }
    const cutPendingTotal = derived.pendingCutStock.length + derived.returnCheckCutStock.length;
    if (cutPendingTotal > 0) {
      items.push({
        id: 'alert-cut-stock',
        title: t('inventory:pendingCutStockAlert'),
        subtitle: t('inventory:pendingCutStockSub', { count: cutPendingTotal }),
        count: cutPendingTotal,
        tone: derived.returnCheckCutStock.length > 0 ? 'danger' : 'warning',
        route: '/(app)/operations/output-in',
        group: 'cut',
      });
    }
    if (derived.pendingCounts.length > 0) {
      items.push({
        id: 'alert-stock-counts',
        title: t('inventory:pendingStockCountsAlert'),
        subtitle: t('inventory:pendingStockCountsSub', { count: derived.pendingCounts.length }),
        count: derived.pendingCounts.length,
        tone: 'warning',
        route: '/(app)/store/stock-count',
        group: 'raw',
      });
    }
    for (const s of derived.lowOrOutStock.slice(0, 2)) {
      items.push({
        id: `alert-stock-${s.id}`,
        title: s.isOut
          ? t('inventory:outOfStockAlertTitle', { name: s.name })
          : t('inventory:lowStockAlertTitle', { name: s.name }),
        subtitle: s.subtitle,
        tone: 'danger',
        route: '/(app)/store/goods-receipt',
        group: 'raw',
      });
    }
    return items;
  }, [derived, t]);

  const visibleAlerts = useMemo(
    () => (focusTab === 'overview' ? urgentAlerts : urgentAlerts.filter((a) => a.group === focusTab)),
    [focusTab, urgentAlerts],
  );

  const pipelineConfig = useMemo<{ title: string; maxTotal: number; stages: PipelineStageItem[] }>(() => {
    if (focusTab === 'raw') {
      const healthyCount = Math.max(0, stockItems.length - derived.lowOrOutStock.length);
      const total = Math.max(
        1,
        stockItems.length + derived.inTransitTransfers.length + derived.disputedTransfers.length + derived.pendingCounts.length,
      );
      return {
        title: t('inventory:rawStorePipeline'),
        maxTotal: total,
        stages: [
          { key: 'healthy', label: t('inventory:healthyStock'), quantity: healthyCount, tone: 'success' },
          { key: 'out', label: t('inventory:outOfStock'), quantity: derived.lowOrOutStock.length, tone: 'danger' },
          {
            key: 'transfers',
            label: t('inventory:openTransfers'),
            quantity: derived.inTransitTransfers.length + derived.disputedTransfers.length,
            tone: 'brand',
          },
          { key: 'counts', label: t('inventory:pendingCounts'), quantity: derived.pendingCounts.length, tone: 'warning' },
        ],
      };
    }

    if (focusTab === 'cut') {
      const receivedCut = cutStockList.filter((h) => h.status === 'received').length;
      const total = Math.max(1, cutStockList.length);
      return {
        title: t('inventory:cutStockPipeline'),
        maxTotal: total,
        stages: [
          { key: 'in', label: t('inventory:incomingHandovers'), quantity: derived.outputInCount, tone: 'brand' },
          { key: 'out', label: t('inventory:outgoingHandovers'), quantity: derived.outputOutCount, tone: 'info' as 'brand' },
          { key: 'pending', label: t('inventory:pendingApproval'), quantity: derived.pendingCutStock.length, tone: 'warning' },
          { key: 'done', label: t('inventory:rawTransferReceived'), quantity: receivedCut, tone: 'success' },
        ],
      };
    }

    const maxDispatch = Math.max(
      1,
      derived.stageCounts.pending + derived.stageCounts.inStore + derived.stageCounts.ready + derived.stageCounts.dispatched,
    );
    return {
      title: t('inventory:dispatchPipeline'),
      maxTotal: maxDispatch,
      stages: [
        { key: 'pending', label: t('inventory:pendingReceipt'), quantity: derived.stageCounts.pending, tone: 'warning' },
        { key: 'inStore', label: t('inventory:inStore'), quantity: derived.stageCounts.inStore, tone: 'brand' },
        { key: 'ready', label: t('inventory:readyToDispatch'), quantity: derived.stageCounts.ready, tone: 'brand' },
        { key: 'disp', label: t('inventory:dispatched'), quantity: derived.stageCounts.dispatched, tone: 'success' },
      ],
    };
  }, [focusTab, stockItems.length, cutStockList, derived, t]);

  const previewSection = useMemo<{
    title: string;
    count: number;
    actionRoute: string;
    items: PreviewCardItem[];
  }>(() => {
    if (focusTab === 'raw') {
      const transferCards: PreviewCardItem[] = transferList.slice(0, 3).map((tr) => ({
        id: `tr-${tr.id}`,
        code: tr.sku,
        title: `${tr.source} -> ${tr.destination}`,
        subtitle: `${tr.quantity.toLocaleString()} ${tr.baseUnit}`,
        statusLabel: tr.returnedAt
          ? t('inventory:rawTransferReturned')
          : tr.disputedAt
            ? t('inventory:rawTransferDisputed')
            : tr.receivedAt
              ? t('inventory:rawTransferReceived')
              : t('inventory:rawTransferInTransit'),
        statusVariant: tr.disputedAt ? 'danger' : tr.receivedAt ? 'success' : tr.returnedAt ? 'neutral' : 'warning',
        route: '/(app)/store/inter-factory-transfer',
      }));

      const stockCards: PreviewCardItem[] = [...stockItems]
        .sort((a, b) => (a.quantity ?? 0) - (b.quantity ?? 0))
        .slice(0, 3)
        .map((s) => {
          const qty = s.quantity ?? 0;
          return {
            id: `stk-${s.id}`,
            code: s.sku ?? s.id.slice(0, 8),
            title: s.name ?? s.sku ?? 'Material',
            subtitle: `${qty.toLocaleString()} ${s.baseUnit ?? ''}${s.locationName ? ` · ${s.locationName}` : ''}`,
            statusLabel: qty <= 0 ? t('inventory:outOfStock') : t('inventory:healthyStock'),
            statusVariant: qty <= 0 ? 'danger' : 'success',
            route: '/(app)/store/goods-receipt',
          };
        });

      const merged = [...transferCards, ...stockCards];
      return {
        title: t('inventory:rawStockQueue'),
        count: stockItems.length + transferList.length,
        actionRoute: '/(app)/store/goods-receipt',
        items: merged.slice(0, 5),
      };
    }

    if (focusTab === 'cut') {
      const items: PreviewCardItem[] = cutStockList.slice(0, 5).map((h) => ({
        id: `cs-${h.id}`,
        code: h.bundleCode,
        title: h.direction === 'output-in' ? t('inventory:outputIn') : t('inventory:outputOut'),
        subtitle: formatQuantity(h.quantity),
        statusLabel:
          h.status === 'received'
            ? t('inventory:rawTransferReceived')
            : h.status === 'rejected'
              ? t('inventory:discrepancy')
              : t('inventory:pendingApproval'),
        statusVariant: h.status === 'received' ? 'success' : h.status === 'rejected' ? 'danger' : 'warning',
        route: h.direction === 'output-in' ? '/(app)/operations/output-in' : '/(app)/operations/output-out',
      }));
      return {
        title: t('inventory:cutStockQueue'),
        count: cutStockList.length,
        actionRoute: '/(app)/operations/output-in',
        items,
      };
    }

    const manifestCards: PreviewCardItem[] = manifestList.slice(0, 2).map((m) => ({
      id: `man-${m.id}`,
      code: m.gatePass || m.seal,
      title: `${m.destination} · ${m.carrier}`,
      subtitle: `${m.cartons} ${t('inventory:cartonsCount')} · ${formatQuantity(m.quantity)} · ${m.vehicle}`,
      statusLabel: m.dispatchedAt
        ? t('inventory:dispatched')
        : m.approvedAt
          ? t('inventory:readyToDispatch')
          : t('inventory:pendingApproval'),
      statusVariant: m.dispatchedAt ? 'success' : m.approvedAt ? 'brand' : 'warning',
      route: '/(app)/store/dispatch',
    }));

    const cartonCards: PreviewCardItem[] = cartonList.slice(0, 4).map((c) => {
      const stage = getCartonStage(c);
      const code = isDemoCarton(c) ? c.cartonCode : c.barcode;
      const statusLabel =
        stage === 'dispatched'
          ? t('inventory:dispatched')
          : stage === 'ready'
            ? t('inventory:readyToDispatch')
            : stage === 'inStore'
              ? t('inventory:inStore')
              : t('inventory:pendingReceipt');
      return {
        id: `ctn-${c.id}`,
        code,
        title: c.styleName || c.jobCode || code,
        subtitle: `${c.size ? `${c.size} · ` : ''}${c.color ? `${c.color} · ` : ''}${formatQuantity(c.quantity)}`,
        statusLabel,
        statusVariant: stage === 'dispatched' ? 'success' : stage === 'ready' ? 'brand' : stage === 'inStore' ? 'info' : 'warning',
        route: `/(app)/cartons/${c.id}`,
      };
    });

    const combined = focusTab === 'dispatch' ? [...manifestCards, ...cartonCards] : [...manifestCards.slice(0, 1), ...cartonCards];
    return {
      title: focusTab === 'dispatch' ? t('inventory:dispatchQueue') : t('inventory:finishedGoodsCartons'),
      count: manifestList.length + cartonList.length,
      actionRoute: '/(app)/store/dispatch',
      items: combined.slice(0, 5),
    };
  }, [focusTab, transferList, stockItems, cutStockList, manifestList, cartonList, t]);

  const ops: QuickOperation[] = [
    {
      id: 'dispatch',
      icon: <Plane size={20} color={tokens.brand} strokeWidth={2.2} />,
      label: t('inventory:dispatchManifest'),
      badge: derived.manifestsReady.length + derived.stageCounts.pending,
      onPress: () => router.push('/(app)/store/dispatch'),
    },
    {
      id: 'grn',
      icon: <FileCheck2 size={20} color={tokens.brand} strokeWidth={2.2} />,
      label: t('inventory:goodsReceipt'),
      badge: derived.lowOrOutStock.length,
      onPress: () => router.push('/(app)/store/goods-receipt'),
    },
    {
      id: 'transfer',
      icon: <ArrowLeftRight size={20} color={tokens.brand} strokeWidth={2.2} />,
      label: t('inventory:transfer'),
      badge: derived.inTransitTransfers.length + derived.disputedTransfers.length,
      onPress: () => router.push('/(app)/store/inter-factory-transfer'),
    },
    {
      id: 'input-in',
      icon: <ArrowDownLeft size={20} color={tokens.successText} strokeWidth={2.2} />,
      label: t('inventory:inputIn'),
      onPress: () => router.push('/(app)/operations/input-in'),
    },
    {
      id: 'input-out',
      icon: <ArrowUpRight size={20} color={tokens.warningText} strokeWidth={2.2} />,
      label: t('inventory:inputOut'),
      onPress: () => router.push('/(app)/operations/input-out'),
    },
    {
      id: 'output-in',
      icon: <PackageCheck size={20} color={tokens.brand} strokeWidth={2.2} />,
      label: t('inventory:outputIn'),
      badge: derived.pendingCutStock.length,
      onPress: () => router.push('/(app)/operations/output-in'),
    },
    {
      id: 'output-out',
      icon: <Truck size={20} color={tokens.brand} strokeWidth={2.2} />,
      label: t('inventory:outputOut'),
      onPress: () => router.push('/(app)/operations/output-out'),
    },
    {
      id: 'locations',
      icon: <Boxes size={20} color={tokens.brand} strokeWidth={2.2} />,
      label: t('inventory:rackManagement'),
      onPress: () => router.push('/(app)/store/locations'),
    },
    {
      id: 'stock-count',
      icon: <ClipboardList size={20} color={tokens.brand} strokeWidth={2.2} />,
      label: t('inventory:stockCount'),
      badge: derived.pendingCounts.length,
      onPress: () => router.push('/(app)/store/stock-count'),
    },
    {
      id: 'fabric-trace',
      icon: <Layers size={20} color={tokens.brand} strokeWidth={2.2} />,
      label: t('inventory:fabricTraceability', { defaultValue: 'Fabric Lots' }),
      onPress: () => router.push('/(app)/store/fabric-traceability'),
    },
    {
      id: 'task-inbox',
      icon: <CheckCircle2 size={20} color={tokens.brand} strokeWidth={2.2} />,
      label: t('production:smartTaskInbox', { defaultValue: 'Task Inbox' }),
      onPress: () => router.push('/(app)/tasks/inbox'),
    },
    {
      id: 'shift-handover',
      icon: <ScanLine size={20} color={tokens.brand} strokeWidth={2.2} />,
      label: t('production:shiftHandover', { defaultValue: 'Shift Handover' }),
      onPress: () => router.push('/(app)/operations/shift-handover'),
    },
  ];

  const isLoadingLive =
    !isDemoMode &&
    live.metrics.isLoading &&
    live.stock.isLoading &&
    live.cartons.isLoading;

  const isRefreshing =
    live.metrics.isRefetching ||
    live.stock.isRefetching ||
    live.cartons.isRefetching ||
    live.manifests.isRefetching ||
    live.transfers.isRefetching ||
    live.cutStockHandovers.isRefetching;

  const handleRefresh = () => {
    void live.metrics.refetch();
    void live.stock.refetch();
    void live.cartons.refetch();
    void live.manifests.refetch();
    void live.transfers.refetch();
    void live.counts.refetch();
    void live.cutStockHandovers.refetch();
    void live.locations.refetch();
  };

  const hasPrimaryError = !isDemoMode && live.metrics.isError;
  const hasSecondaryError =
    !isDemoMode &&
    (live.stock.isError ||
      live.cartons.isError ||
      live.manifests.isError ||
      live.transfers.isError ||
      live.counts.isError ||
      live.cutStockHandovers.isError ||
      live.locations.isError);

  return (
    <View style={[styles.flex, { backgroundColor: tokens.background }]}>
      <DashboardHeader
        subtitle={`${t('common:roles.store-dispatch')} · ${user?.factoryName ?? t('inventory:inventory')}`}
        unreadCount={urgentAlerts.length}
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
        {isLoadingLive ? (
          <DashboardSkeleton />
        ) : hasPrimaryError ? (
          <DashboardErrorCard
            title={t('common:dashboardLoadErrorTitle')}
            message={t('common:dashboardLoadErrorSub')}
            retryLabel={t('common:retry')}
            onRetry={handleRefresh}
          />
        ) : metricsData ? (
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

            <PremiumKPICard
              label={t('inventory:dispatchReadiness')}
              value={derived.readinessRate.display}
              unit={`${derived.readyTotal} ${t('inventory:readyCartonsUnit')}`}
              badge={
                derived.manifestsReady.length > 0
                  ? `${derived.manifestsReady.length} ${t('inventory:readyToDispatch')}`
                  : t('inventory:dispatch')
              }
              badgeVariant={derived.manifestsReady.length > 0 ? 'success' : 'info'}
              progress={derived.readinessRate.barPct}
              subtitle={t('inventory:readinessSummary', {
                approved: derived.manifestsReady.length,
                pending: derived.stageCounts.pending,
              })}
              onPress={() => router.push('/(app)/store/dispatch')}
            />

            <View style={{ marginTop: spacing[3] }}>
              <FilterBar
                selected={focusTab}
                onSelect={(k) => setFocusTab(k as StoreFocusTab)}
                options={[
                  { key: 'overview', label: t('inventory:filterOverview') },
                  { key: 'raw', label: t('inventory:filterRawStore') },
                  { key: 'cut', label: t('inventory:filterCutStock') },
                  { key: 'dispatch', label: t('inventory:filterDispatch') },
                ]}
              />
            </View>

            {visibleAlerts.length > 0 && (
              <View style={{ gap: spacing[2], marginTop: spacing[3] }}>
                {visibleAlerts.map((alert) => (
                  <PriorityActionCard
                    key={alert.id}
                    title={alert.title}
                    subtitle={alert.subtitle}
                    count={alert.count}
                    tone={alert.tone}
                    onPress={() => router.push(alert.route as never)}
                  />
                ))}
              </View>
            )}

            <DashboardSection title={t('inventory:movementSummary')} />
            {focusTab === 'raw' ? (
              <View style={styles.grid}>
                <CompactMetricCard
                  label={t('inventory:trackedSkus')}
                  value={stockItems.length}
                  tone="brand"
                  icon={<Boxes size={15} color={tokens.brand} />}
                  onPress={() => router.push('/(app)/store/goods-receipt')}
                />
                <CompactMetricCard
                  label={t('inventory:stockAlertsCount')}
                  value={derived.lowOrOutStock.length}
                  tone={derived.lowOrOutStock.length > 0 ? 'danger' : 'success'}
                  icon={
                    <AlertCircle
                      size={15}
                      color={derived.lowOrOutStock.length > 0 ? tokens.dangerText : tokens.successText}
                    />
                  }
                  onPress={() => router.push('/(app)/store/goods-receipt')}
                />
                <CompactMetricCard
                  label={t('inventory:openTransfers')}
                  value={derived.inTransitTransfers.length + derived.disputedTransfers.length}
                  tone={derived.disputedTransfers.length > 0 ? 'danger' : 'warning'}
                  icon={<ArrowLeftRight size={15} color={tokens.warningText} />}
                  onPress={() => router.push('/(app)/store/inter-factory-transfer')}
                />
                <CompactMetricCard
                  label={t('inventory:pendingCounts')}
                  value={derived.pendingCounts.length}
                  tone={derived.pendingCounts.length > 0 ? 'warning' : 'success'}
                  icon={<ClipboardList size={15} color={tokens.brand} />}
                  onPress={() => router.push('/(app)/store/stock-count')}
                />
              </View>
            ) : focusTab === 'cut' ? (
              <View style={styles.grid}>
                <CompactMetricCard
                  label={t('inventory:incomingHandovers')}
                  value={derived.outputInCount}
                  tone="brand"
                  icon={<PackageCheck size={15} color={tokens.brand} />}
                  onPress={() => router.push('/(app)/operations/output-in')}
                />
                <CompactMetricCard
                  label={t('inventory:outgoingHandovers')}
                  value={derived.outputOutCount}
                  tone="default"
                  icon={<Truck size={15} color={tokens.textPrimary} />}
                  onPress={() => router.push('/(app)/operations/output-out')}
                />
                <CompactMetricCard
                  label={t('inventory:pendingApproval')}
                  value={derived.pendingCutStock.length}
                  tone={derived.pendingCutStock.length > 0 ? 'warning' : 'success'}
                  icon={<AlertCircle size={15} color={tokens.warningText} />}
                  onPress={() => router.push('/(app)/operations/output-in')}
                />
                <CompactMetricCard
                  label={t('inventory:activeRacks')}
                  value={derived.activeRacksCount}
                  tone="success"
                  icon={<Boxes size={15} color={tokens.successText} />}
                  onPress={() => router.push('/(app)/store/locations')}
                />
              </View>
            ) : focusTab === 'dispatch' ? (
              <View style={styles.grid}>
                <CompactMetricCard
                  label={t('inventory:totalManifests')}
                  value={manifestList.length}
                  tone="brand"
                  icon={<Plane size={15} color={tokens.brand} />}
                  onPress={() => router.push('/(app)/store/dispatch')}
                />
                <CompactMetricCard
                  label={t('inventory:inStore')}
                  value={derived.stageCounts.inStore}
                  tone="default"
                  icon={<PackageCheck size={15} color={tokens.textPrimary} />}
                  onPress={() => router.push('/(app)/store/dispatch')}
                />
                <CompactMetricCard
                  label={t('inventory:readyToDispatch')}
                  value={derived.manifestsReady.length}
                  tone={derived.manifestsReady.length > 0 ? 'warning' : 'success'}
                  icon={<Truck size={15} color={tokens.warningText} />}
                  onPress={() => router.push('/(app)/store/dispatch')}
                />
                <CompactMetricCard
                  label={t('inventory:dispatched')}
                  value={metricsData.dispatched}
                  tone="success"
                  icon={<CheckCircle2 size={15} color={tokens.successText} />}
                  onPress={() => router.push('/(app)/store/dispatch')}
                />
              </View>
            ) : (
              <View style={styles.grid}>
                <CompactMetricCard
                  label={t('inventory:trackedSkus')}
                  value={stockItems.length}
                  subtitle={`${derived.activeRacksCount} ${t('inventory:activeRacks')}`}
                  tone="success"
                  icon={<ArrowDownLeft size={15} color={tokens.successText} />}
                  onPress={() => router.push('/(app)/store/goods-receipt')}
                />
                <CompactMetricCard
                  label={t('inventory:openTransfers')}
                  value={isDemoMode ? metricsData.incomingTransfers : derived.inTransitTransfers.length + derived.disputedTransfers.length}
                  tone={derived.disputedTransfers.length > 0 ? 'danger' : 'brand'}
                  icon={<ArrowLeftRight size={15} color={tokens.brand} />}
                  onPress={() => router.push('/(app)/store/inter-factory-transfer')}
                />
                <CompactMetricCard
                  label={t('inventory:cutStockHandoversLabel')}
                  value={derived.pendingCutStock.length}
                  tone={derived.pendingCutStock.length > 0 ? 'warning' : 'success'}
                  icon={<Layers size={15} color={derived.pendingCutStock.length > 0 ? tokens.warningText : tokens.successText} />}
                  onPress={() => router.push('/(app)/operations/output-in')}
                />
                <CompactMetricCard
                  label={t('inventory:pendingDispatch')}
                  value={metricsData.pendingShipments}
                  subtitle={`${metricsData.dispatched} ${t('inventory:dispatched')}`}
                  tone={metricsData.pendingShipments > 0 ? 'warning' : 'success'}
                  icon={<Truck size={15} color={metricsData.pendingShipments > 0 ? tokens.warningText : tokens.successText} />}
                  onPress={() => router.push('/(app)/store/dispatch')}
                />
              </View>
            )}

            <DashboardSection title={pipelineConfig.title} />
            <StagePipeline maxTotal={pipelineConfig.maxTotal} stages={pipelineConfig.stages} />

            <DashboardSection title={t('inventory:fulfillmentDistribution')} />
            {(() => {
              const distSegments: DistributionSegment[] =
                focusTab === 'raw'
                  ? [
                      {
                        key: 'ok',
                        label: t('inventory:healthyStock'),
                        value: Math.max(0, stockItems.length - derived.lowOrOutStock.length),
                        tone: 'success',
                      },
                      { key: 'low', label: t('inventory:stockAlertsCount'), value: derived.lowOrOutStock.length, tone: 'danger' },
                      {
                        key: 'tr',
                        label: t('inventory:openTransfers'),
                        value: derived.inTransitTransfers.length + derived.disputedTransfers.length,
                        tone: 'warning',
                      },
                    ]
                  : focusTab === 'cut'
                    ? [
                        {
                          key: 'rec',
                          label: t('inventory:rawTransferReceived'),
                          value: cutStockList.filter((h) => h.status === 'received').length,
                          tone: 'success',
                        },
                        { key: 'pend', label: t('inventory:pendingApproval'), value: derived.pendingCutStock.length, tone: 'warning' },
                        {
                          key: 'rej',
                          label: t('inventory:discrepancy'),
                          value: cutStockList.filter((h) => h.status === 'rejected').length,
                          tone: 'danger',
                        },
                      ]
                    : [
                        { key: 'pend', label: t('inventory:pendingReceipt'), value: derived.stageCounts.pending, tone: 'warning' },
                        { key: 'store', label: t('inventory:inStore'), value: derived.stageCounts.inStore, tone: 'brand' },
                        { key: 'ready', label: t('inventory:readyToDispatch'), value: derived.stageCounts.ready, tone: 'brand' },
                        { key: 'disp', label: t('inventory:dispatched'), value: derived.stageCounts.dispatched, tone: 'success' },
                      ];

              return (
                <StackedDistributionCard
                  title={pipelineConfig.title}
                  segments={distSegments}
                />
              );
            })()}

            <DashboardSection title={t('inventory:volumeBreakdown')} />
            {focusTab === 'raw' ? (
              <HorizontalBarChart
                items={[...stockItems]
                  .sort((a, b) => (b.quantity ?? 0) - (a.quantity ?? 0))
                  .slice(0, 4)
                  .map((s): HorizontalBarItem => {
                    const qty = s.quantity ?? 0;
                    return {
                      key: s.id,
                      label: s.name || s.sku || s.id,
                      meta: `${s.sku ?? ''} ${s.locationName ? `· ${s.locationName}` : ''}`.trim(),
                      value: qty,
                      displayValue: `${qty.toLocaleString()} ${s.baseUnit ?? ''}`.trim(),
                      tone: qty <= 0 ? 'danger' : 'brand',
                      onPress: () => router.push('/(app)/store/goods-receipt'),
                    };
                  })}
                emptyLabel={t('inventory:noQueueItems')}
              />
            ) : focusTab === 'cut' ? (
              <HorizontalBarChart
                items={cutStockList.slice(0, 4).map((h): HorizontalBarItem => ({
                  key: h.id,
                  label: `${h.bundleCode} · ${h.direction === 'output-in' ? t('inventory:outputIn') : t('inventory:outputOut')}`,
                  value: h.quantity,
                  displayValue: formatQuantity(h.quantity),
                  tone: h.status === 'rejected' ? 'danger' : h.status === 'received' ? 'success' : 'warning',
                  onPress: () =>
                    router.push(h.direction === 'output-in' ? '/(app)/operations/output-in' : '/(app)/operations/output-out'),
                }))}
                emptyLabel={t('inventory:noQueueItems')}
              />
            ) : (
              <ProductionTrendChart
                bars={[
                  { label: 'Recv', value: derived.stageCounts.pending, tone: 'warning' },
                  { label: 'Store', value: derived.stageCounts.inStore, tone: 'brand' },
                  { label: 'Ready', value: derived.manifestsReady.length, tone: 'brand' },
                  { label: 'Ship', value: derived.stageCounts.dispatched + derived.manifestsDispatched.length, tone: 'success' },
                ]}
              />
            )}

            <DashboardSection title={t('inventory:storeWorkflows')} />
            <QuickOperationsGrid operations={ops} columns={3} />

            <DashboardSection
              title={previewSection.title}
              count={previewSection.count}
              actionLabel={t('common:viewAll')}
              onAction={() => router.push(previewSection.actionRoute as never)}
            />
            {previewSection.items.length > 0 ? (
              <View style={{ gap: spacing[2] }}>
                {previewSection.items.map((item) => (
                  <WorkOrderPreview
                    key={item.id}
                    code={item.code}
                    title={item.title}
                    subtitle={item.subtitle}
                    statusLabel={item.statusLabel.toUpperCase()}
                    statusVariant={item.statusVariant}
                    progressPct={item.progressPct}
                    onPress={item.route ? () => router.push(item.route as never) : undefined}
                  />
                ))}
              </View>
            ) : (
              <AppCard padding={spacing[4]}>
                <AppText variant="bodySmall" color="secondary" style={{ textAlign: 'center' }}>
                  {t('inventory:noQueueItems')}
                </AppText>
              </AppCard>
            )}
          </>
        ) : null}
      </ScrollView>

      <BottomScanAction
        onPress={() => router.push('/(app)/(tabs)/scan')}
        label={t('inventory:scanStockMovement')}
      />
    </View>
  );
}

export function StoreWork() {
  const { tokens } = useThemeStore();
  const isDemoMode = useAuthStore((state) => state.isDemoMode);
  const insets = useSafeAreaInsets();
  const { t } = useTranslation(['inventory', 'common']);
  if (!isDemoMode) return <LiveWorkPanel mode="store" />;
  const lowStock = STOCK_ITEMS.filter((s) => s.currentStock < s.minimumStock);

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
          {t('inventory:stockInventoryItems')}
        </AppText>
      </View>
      <ScrollView contentContainerStyle={styles.scroll}>
        {lowStock.map((s) => (
          <View
            key={s.id}
            style={[
              styles.stockAlert,
              { backgroundColor: tokens.dangerLight, borderColor: tokens.danger },
            ]}
          >
            <AppText variant="label" bold style={{ color: tokens.danger }}>
              {t('inventory:lowStockAlertTitle', { name: s.name })}
            </AppText>
            <AppText variant="caption" color="secondary" style={{ marginTop: 2 }}>
              {s.currentStock} / {s.minimumStock} {s.unit} · {s.locationName}
            </AppText>
          </View>
        ))}
        <AppText variant="caption" color="secondary" uppercase bold style={{ marginBottom: spacing[2] }}>
          {t('inventory:allTrackedInventory')}
        </AppText>
        {STOCK_ITEMS.map((s) => (
          <AppCard key={s.id} padding={spacing[3.5]} style={{ marginBottom: spacing[2] }}>
            <View style={styles.jobCompact}>
              <View style={{ flex: 1 }}>
                <AppText variant="label" bold style={{ color: tokens.textPrimary }}>
                  {s.name}
                </AppText>
                <AppText variant="caption" color="secondary" style={{ marginTop: 2 }}>
                  {s.code} · {s.locationName}
                </AppText>
              </View>
              <View style={{ alignItems: 'flex-end' }}>
                <AppText
                  variant="label"
                  mono
                  bold
                  style={{ color: s.currentStock < s.minimumStock ? tokens.danger : tokens.success }}
                >
                  {s.currentStock}
                </AppText>
                <AppText variant="caption" color="secondary">{s.unit}</AppText>
              </View>
            </View>
          </AppCard>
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
  stockAlert: {
    borderWidth: 1,
    borderRadius: radii.xl,
    padding: spacing[3],
    marginBottom: spacing[2],
    gap: spacing[1],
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
