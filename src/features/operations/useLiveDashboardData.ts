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

export function useLiveDashboardData(options?: {
  includeJobs?: boolean;
  includeFactories?: boolean;
  includeBundles?: boolean;
  includeQuality?: boolean;
  includeStock?: boolean;
  includeCartons?: boolean;
  includeStoreOps?: boolean;
  factoryId?: string;
}) {
  const user = useAuthStore((s) => s.user);
  const isDemoMode = useAuthStore((s) => s.isDemoMode);
  const enabled = !isDemoMode && !!user;
  const fid = options?.factoryId ?? user?.factoryId;

  const metrics = useQuery({
    queryKey: ['live-dashboard-metrics', user?.id, fid],
    enabled,
    staleTime: 25000,
    queryFn: () =>
      apiRequest<DashboardMetrics>(
        fid && user?.role === 'md'
          ? `/analytics/dashboard?factoryId=${encodeURIComponent(fid)}`
          : '/analytics/dashboard',
      ),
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
  };
}
