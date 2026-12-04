import { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { apiRequest } from '../../services/api/apiClient';
import { apiJobs } from '../../services/repositories/jobRepository';
import { apiBundles } from '../../services/repositories/bundleRepository';
import { masterRepository } from '../../services/repositories/masterRepository';
import { useAuthStore } from '../../store/authStore';

export interface DashboardMetrics {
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
  pendingShipments: number;
  incomingTransfers: number;
}

export interface LiveStockItem {
  id: string;
  sku?: string;
  name?: string;
  baseUnit?: string;
  quantity?: number;
  locationName?: string;
}

export interface LiveCartonItem {
  id: string;
  barcode: string;
  quantity: number;
  bundleCode?: string;
  jobCode?: string;
  styleName?: string;
  size?: string;
  color?: string;
  receivedAt?: string | null;
  approvedAt?: string | null;
  dispatchedAt?: string | null;
  manifestId?: string | null;
  gatePass?: string | null;
}

export interface LiveManifestItem {
  id: string;
  factoryName?: string;
  carrier: string;
  vehicle: string;
  seal: string;
  destination: string;
  cartons: number;
  quantity: number;
  createdAt: string;
  approvedAt?: string | null;
  dispatchedAt?: string | null;
  gatePass?: string | null;
  cartonBarcodes?: string[];
  jobCodes?: string[];
}

export interface LiveRawTransferItem {
  id: string;
  sku: string;
  baseUnit: string;
  quantity: number;
  sentAt?: string;
  receivedAt?: string | null;
  disputedAt?: string | null;
  returnedAt?: string | null;
  source: string;
  destination: string;
  sourceFactoryId?: string;
  destinationFactoryId?: string;
}

export interface LiveRawCountItem {
  id: string;
  sku: string;
  baseUnit: string;
  location: string;
  reason: string;
  expectedQuantity: number;
  observedQuantity: number;
  approvedAt?: string | null;
}

export interface LiveCutStockHandoverItem {
  id: string;
  bundleCode: string;
  direction: 'output-in' | 'output-out';
  quantity: number;
  status: 'pending' | 'received' | 'rejected';
  returnVerifiedAt?: string | null;
  returnApprovedAt?: string | null;
}

export interface LiveStorageLocationItem {
  id: string;
  factoryId: string;
  code: string;
  name: string;
  isActive: boolean;
}

export interface LiveQualityBundle {
  id?: string;
  bundleId?: string;
  bundleCode?: string;
  jobCode?: string;
  quantity?: number;
  inspected?: number;
  passed?: number;
  rework?: number;
  reworked?: number;
  rejected?: number;
  released?: number;
  packed?: number;
  ready?: boolean;
}

export interface LiveTaskInboxItem {
  id: string;
  category: 'rework_required' | 'ready_for_operation' | string;
  bundleId: string;
  bundleCode: string;
  jobId: string;
  jobCode: string;
  operation: string;
  availableQuantity: number;
  waitingHours: number;
  location: string;
  priority: 'critical' | 'high' | 'normal';
  priorityScore: number;
  priorityReasons: string[];
  actionRoute: string;
}

export interface LiveTaskInboxResponse {
  tasks: LiveTaskInboxItem[];
  total: number;
}

export interface LiveFloorIssueItem {
  id: string;
  factoryId: string;
  category: string;
  machineCode: string;
  stoppageMinutes: number;
  description: string;
  status: string;
  reportedByName: string;
  createdAt: string;
}

export interface LiveWipAgingResponse {
  factoryId: string;
  totalWipPieces: number;
  ageBands: {
    '<4h': number;
    '4-12h': number;
    '12-24h': number;
    '>24h': number;
  };
  warningCount: number;
  criticalCount: number;
  items: Array<{
    bundleId: string;
    bundleCode: string;
    jobCode: string;
    stageCode: string;
    lineName: string | null;
    available: number;
    waitingHours: number;
    ageBand: '<4h' | '4-12h' | '12-24h' | '>24h';
    severity: 'normal' | 'warning' | 'critical';
  }>;
}

export interface LiveLineBalanceResponse {
  factoryId: string;
  lines: Array<{
    lineId: string;
    lineName: string;
    effectiveOperators: number;
    stoppedMachines: number;
    theoreticalCapacity: number;
    effectiveCapacity: number;
    loadPercent: number;
    status: 'overloaded' | 'spare_capacity' | 'balanced';
    presentOperators: number;
  }>;
  recommendations: Array<{
    fromLineId: string;
    fromLineName: string;
    toLineId: string | null;
    toLineName: string | null;
    reason: string;
  }>;
  simulated: boolean;
}

export interface LiveDefectHeatmapResponse {
  factoryId: string;
  cells: Array<{
    lineName: string;
    styleName: string;
    reworkUnits: number;
    rejectedUnits: number;
    inspectedUnits: number;
    firstPassYieldPercent: number | null;
    dhu: number | null;
    defectivePiecePercent: number | null;
  }>;
}

export function useLiveDashboardData(options?: {
  includeJobs?: boolean;
  includeFactories?: boolean;
  includeBundles?: boolean;
  includeQuality?: boolean;
  includeStock?: boolean;
  includeCartons?: boolean;
  includeStoreOps?: boolean;
  includeTaskInbox?: boolean;
  includeFloorIssues?: boolean;
  includeWipAging?: boolean;
  includeLineBalance?: boolean;
  includeDefectHeatmap?: boolean;
  factoryId?: string;
  targetFrom?: string;
  targetTo?: string;
}) {
  const user = useAuthStore((s) => s.user);
  const serverPermissions = useAuthStore((s) => s.serverPermissions);
  const isDemoMode = useAuthStore((s) => s.isDemoMode);
  const enabled = !isDemoMode && !!user;
  const hasExplicitFactoryId = !!options && 'factoryId' in options;
  const fid = hasExplicitFactoryId ? options?.factoryId : user?.factoryId;
  const canLookup = serverPermissions.length > 0 ? serverPermissions.includes('CAN_LOOKUP_BARCODE') : user?.role !== 'md';
  const canViewExecReports =
    serverPermissions.length > 0
      ? serverPermissions.includes('CAN_VIEW_EXECUTIVE_REPORTS')
      : ['md', 'factory-manager', 'supervisor', 'qc-inspector', 'store-dispatch'].includes(user?.role ?? '');

  const metrics = useQuery({
    queryKey: ['live-dashboard-metrics', user?.id, fid, options?.targetFrom, options?.targetTo],
    enabled,
    staleTime: 25000,
    queryFn: () => {
      const params = new URLSearchParams();
      if (options?.factoryId && user?.role === 'md') params.set('factoryId', options.factoryId);
      if (options?.targetFrom) params.set('targetFrom', options.targetFrom);
      if (options?.targetTo) params.set('targetTo', options.targetTo);
      const qs = params.toString();
      return apiRequest<DashboardMetrics>(qs ? `/analytics/dashboard?${qs}` : '/analytics/dashboard');
    },
  });

  const jobs = useQuery({
    queryKey: ['live-dashboard-jobs', user?.id, fid],
    enabled: enabled && !!options?.includeJobs,
    staleTime: 25000,
    queryFn: () => apiJobs.getJobs(),
  });

  const factories = useQuery({
    queryKey: ['live-dashboard-factories', user?.id],
    enabled: enabled && !!options?.includeFactories,
    staleTime: 60000,
    queryFn: () => masterRepository.getFactories(),
  });

  const bundles = useQuery({
    queryKey: ['live-dashboard-bundles', user?.id, fid],
    enabled: enabled && !!options?.includeBundles && !!fid,
    staleTime: 25000,
    queryFn: () => apiBundles.getBundles(fid),
  });

  const qualityBundles = useQuery({
    queryKey: ['live-dashboard-quality', user?.id, fid],
    enabled: enabled && !!options?.includeQuality && !!fid,
    staleTime: 25000,
    queryFn: () =>
      apiRequest<LiveQualityBundle[]>(`/quality/bundles?factoryId=${encodeURIComponent(fid!)}`),
  });

  const stock = useQuery({
    queryKey: ['live-dashboard-stock', user?.id, fid],
    enabled: enabled && !!options?.includeStock && !!fid,
    staleTime: 25000,
    queryFn: () =>
      apiRequest<LiveStockItem[]>(`/inventory/raw/stock?factoryId=${encodeURIComponent(fid!)}`),
  });

  const cartons = useQuery({
    queryKey: ['live-dashboard-cartons', user?.id, fid, user?.role],
    enabled: enabled && !!options?.includeCartons && !!fid,
    staleTime: 25000,
    queryFn: () => {
      const base = user?.role === 'packing-staff' ? '/packing/cartons' : '/dispatch/cartons';
      return apiRequest<LiveCartonItem[]>(`${base}?factoryId=${encodeURIComponent(fid!)}`);
    },
  });

  const storeOpsEnabled = enabled && !!options?.includeStoreOps && !!fid;
  const encodedFid = fid ? encodeURIComponent(fid) : '';

  const manifests = useQuery({
    queryKey: ['live-dashboard-manifests', user?.id, fid],
    enabled: storeOpsEnabled,
    staleTime: 25000,
    queryFn: () => apiRequest<LiveManifestItem[]>(`/dispatch/manifests?factoryId=${encodedFid}`),
  });

  const transfers = useQuery({
    queryKey: ['live-dashboard-transfers', user?.id, fid],
    enabled: storeOpsEnabled,
    staleTime: 25000,
    queryFn: () => apiRequest<LiveRawTransferItem[]>(`/inventory/raw/transfers?factoryId=${encodedFid}`),
  });

  const counts = useQuery({
    queryKey: ['live-dashboard-counts', user?.id, fid],
    enabled: storeOpsEnabled,
    staleTime: 25000,
    queryFn: () => apiRequest<LiveRawCountItem[]>(`/inventory/raw/counts?factoryId=${encodedFid}`),
  });

  const cutStockHandovers = useQuery({
    queryKey: ['live-dashboard-cut-stock', user?.id, fid],
    enabled: storeOpsEnabled,
    staleTime: 25000,
    queryFn: () => apiRequest<LiveCutStockHandoverItem[]>(`/inventory/cut-stock/handovers?factoryId=${encodedFid}`),
  });

  const locations = useQuery({
    queryKey: ['live-dashboard-locations', user?.id, fid],
    enabled: storeOpsEnabled,
    staleTime: 60000,
    queryFn: () => apiRequest<LiveStorageLocationItem[]>(`/masters/locations?factoryId=${encodedFid}`),
  });

  const taskInbox = useQuery({
    queryKey: ['live-dashboard-task-inbox', user?.id, fid],
    enabled: enabled && !!options?.includeTaskInbox && !!fid && canLookup,
    staleTime: 25000,
    queryFn: () => apiRequest<LiveTaskInboxResponse>(`/workflow/task-inbox?factoryId=${encodedFid}`),
  });

  const floorIssues = useQuery({
    queryKey: ['live-dashboard-floor-issues', user?.id, fid],
    enabled: enabled && !!options?.includeFloorIssues && !!fid && canLookup,
    staleTime: 25000,
    queryFn: () => apiRequest<LiveFloorIssueItem[]>(`/production/issues?factoryId=${encodedFid}`),
  });

  const wipAging = useQuery({
    queryKey: ['live-dashboard-wip-aging', user?.id, fid],
    enabled: enabled && !!options?.includeWipAging && !!fid && canLookup,
    staleTime: 25000,
    queryFn: () => apiRequest<LiveWipAgingResponse>(`/analytics/wip-aging?factoryId=${encodedFid}`),
  });

  const lineBalance = useQuery({
    queryKey: ['live-dashboard-line-balance', user?.id, fid],
    enabled: enabled && !!options?.includeLineBalance && !!fid && canViewExecReports,
    staleTime: 25000,
    queryFn: () => apiRequest<LiveLineBalanceResponse>(`/planning/line-balancing?factoryId=${encodedFid}`),
  });

  const defectHeatmap = useQuery({
    queryKey: ['live-dashboard-defect-heatmap', user?.id, fid],
    enabled: enabled && !!options?.includeDefectHeatmap && !!fid && canViewExecReports,
    staleTime: 25000,
    queryFn: () => apiRequest<LiveDefectHeatmapResponse>(`/analytics/defect-heatmap?factoryId=${encodedFid}`),
  });

  return {
    isDemoMode,
    user,
    metrics,
    jobs,
    factories,
    bundles,
    qualityBundles,
    stock,
    cartons,
    manifests,
    transfers,
    counts,
    cutStockHandovers,
    locations,
    taskInbox,
    floorIssues,
    wipAging,
    lineBalance,
    defectHeatmap,
  };
}

export function useScopedFactorySelection(options?: { allowAllForMd?: boolean }) {
  const user = useAuthStore((s) => s.user);
  const isDemoMode = useAuthStore((s) => s.isDemoMode);
  const isMd = user?.role === 'md';
  const [selectedFactory, setSelectedFactory] = useState<string>(
    options?.allowAllForMd && isMd ? 'all' : (user?.factoryId || ''),
  );

  const factoriesQuery = useQuery({
    queryKey: ['portfolio-factories', user?.id],
    enabled: !isDemoMode && !!user?.id && isMd,
    staleTime: 60000,
    queryFn: () => masterRepository.getFactories(),
  });

  const ownedFactories = factoriesQuery.data ?? [];
  const activeSelection = isMd
    ? (selectedFactory || user?.factoryId || ownedFactories[0]?.id || '')
    : (user?.factoryId || '');
  const effectiveFactoryId = isMd
    ? (activeSelection === 'all' ? undefined : activeSelection || undefined)
    : (user?.factoryId || undefined);

  return {
    isMd,
    factories: ownedFactories,
    selectedFactory: activeSelection,
    setSelectedFactory,
    effectiveFactoryId,
  };
}
