import React, { useCallback, useMemo, useState } from 'react';
import { useFocusEffect, useRouter } from 'expo-router';
import { ScrollView, View } from 'react-native';
import { showActionFeedback, showConfirmSheet, showSuccessWithShare } from '../../store/actionFeedbackStore';
import { useTranslation } from 'react-i18next';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { AppButton } from '../../design-system/components/AppButton';
import { AppCard } from '../../design-system/components/AppCard';
import { AppInput } from '../../design-system/components/AppInput';
import { AppText } from '../../design-system/components/AppText';
import { spacing } from '../../design-system/tokens/spacing';
import { ApiError, apiRequest } from '../../services/api/apiClient';
import { invalidateOperationalFlow } from '../../services/api/useFactoryUpdates';
import { classifyResolutionError, recordScannerDiagnostic } from '../../services/barcode/scanDiagnostics';
import { useAuthStore } from '../../store/authStore';

interface Option { id: string; name: string; isActive?: boolean }
interface BundleLookup {
  id: string;
  bundleCode: string;
  requestId: string;
  entityType?: 'bundle' | 'carton' | 'job' | 'location';
}
interface Handover {
  id: string;
  bundle_id: string;
  location_id: string;
  direction: 'output-in' | 'output-out';
  status: 'pending' | 'received' | 'rejected';
  quantity: number;
  sender_id: string;
  destination_line_id: string | null;
  bundleCode: string;
  returnVerifiedAt: string | null;
  returnApprovedAt: string | null;
}

function createUuidV4(): string {
  return 'xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx'.replace(/[xy]/g, (ch) => {
    const r = (Math.random() * 16) | 0;
    const v = ch === 'x' ? r : (r & 0x3) | 0x8;
    return v.toString(16);
  });
}

function showCutStockError(err: unknown, t: (k: string) => string) {
  const isClientErr = err instanceof ApiError && err.statusCode >= 400 && err.statusCode < 500;
  const message = err instanceof ApiError && err.message ? err.message : t('errors:serverError');
  showActionFeedback({
    tone: 'error',
    title: isClientErr ? t('errors:validationError') : t('errors:serverError'),
    message,
  });
}

export function CutStockView({ mode }: { mode: 'output-in' | 'output-out' }) {
  const { t } = useTranslation(['common', 'inventory', 'errors', 'production']);
  const router = useRouter();
  const user = useAuthStore(state => state.user);
  const queryClient = useQueryClient();
  const factory = user?.factoryId ?? '';
  const key = ['cut-stock', user?.id, factory];
  const [barcode, setBarcode] = useState('');
  const [bundle, setBundle] = useState<BundleLookup | null>(null);
  const [locationId, setLocation] = useState('');
  const [destinationLineId, setLine] = useState('');
  const [quantity, setQuantity] = useState('');
  const [returnEditing, setReturnEditing] = useState<string | null>(null);
  const [exception, setException] = useState<string | null>(null);
  const [actual, setActual] = useState('');
  const [reason, setReason] = useState('');
  const canSend = mode === 'output-in' ? user?.role === 'operator' : user?.role === 'store-dispatch';
  const source = useQuery({
    queryKey: ['cut-stock-options', user?.id, factory],
    enabled: !!factory && canSend,
    queryFn: async () => {
      const [locations, hierarchy] = await Promise.all([
        apiRequest<Option[]>(`/masters/locations?factoryId=${encodeURIComponent(factory)}`),
        apiRequest<{ lines: Option[] }>(`/factories/${encodeURIComponent(factory)}/hierarchy`),
      ]);
      return { locations: locations.filter(item => item.isActive), lines: hierarchy.lines };
    },
  });
  const [focused, setFocused] = useState(false);
  useFocusEffect(useCallback(() => {
    setFocused(true);
    return () => setFocused(false);
  }, []));
  const handovers = useQuery({
    queryKey: key,
    enabled: !!factory && focused,
    refetchInterval: 20000,
    refetchIntervalInBackground: false,
    queryFn: () => apiRequest<Handover[]>(`/inventory/cut-stock/handovers?factoryId=${encodeURIComponent(factory)}`),
  });
  const lookup = useMutation({
    mutationFn: async () => {
      const resolved = await apiRequest<BundleLookup>('/barcodes/resolve', {
        method: 'POST', body: JSON.stringify({ barcode: barcode.trim() }),
      });
      if (resolved.entityType && resolved.entityType !== 'bundle') {
        throw new ApiError(400, 'INVALID_ENTITY_TYPE', 'Please scan or select a Bundle barcode');
      }
      return { ...resolved, requestId: createUuidV4() };
    },
    onSuccess: setBundle,
    onError: (err) => {
      const classified = classifyResolutionError(err);
      recordScannerDiagnostic({
        state: 'SCAN_ERROR',
        errorCode: classified.errorCode,
        httpStatus: classified.httpStatus,
        requestId: classified.requestId,
        inputSource: 'manual',
        summary: `CutStockView lookup failed (${classified.errorCode})`,
      });
      showActionFeedback({
        tone: 'error',
        title: t('errors:validationError'),
        message: t(classified.translationKey),
      });
    },
  });
  const send = useMutation({
    mutationFn: (selected: BundleLookup) => apiRequest(`/inventory/${mode}`, {
      method: 'POST', body: JSON.stringify({
        bundleId: selected.id, requestId: selected.requestId, locationId, quantity: Number(quantity),
        ...(mode === 'output-out' ? { destinationLineId } : {}),
      }),
    }),
    onSuccess: (_res, selected) => {
      const sentQty = quantity;
      setBundle(null);
      setBarcode('');
      setQuantity('');
      void queryClient.invalidateQueries({ queryKey: key });
      invalidateOperationalFlow(queryClient);
      const details = [
        { label: 'Bundle', value: selected.bundleCode },
        { label: t('common:quantity'), value: sentQty },
        { label: 'Mode', value: mode },
      ];
      showSuccessWithShare({
        title: t('inventory:sendCutStock'),
        message: `Cut stock handover created for ${selected.bundleCode} (${sentQty}).`,
        details,
        shareRecord: {
          title: t('inventory:sendCutStock'),
          category: 'Cut Stock Handover',
          referenceId: selected.bundleCode,
          status: 'Pending Receipt',
          rows: details,
        },
      });
    },
    onError: (err) => showCutStockError(err, t),
  });
  const decide = useMutation({
    mutationFn: ({ id, status, actualQuantity }: { id: string; status: 'received' | 'rejected'; actualQuantity: number }) =>
      apiRequest(`/inventory/cut-stock/handovers/${id}/decide`, {
        method: 'POST', body: JSON.stringify({ status, actualQuantity, ...(status === 'rejected' ? { reason } : {}) }),
      }),
    onSuccess: () => {
      setException(null);
      setReason('');
      setActual('');
      void queryClient.invalidateQueries({ queryKey: key });
      invalidateOperationalFlow(queryClient);
    },
    onError: (err) => showCutStockError(err, t),
  });

  const resolve = useMutation({
    mutationFn: ({ id, approve }: { id: string; approve: boolean }) => apiRequest(
      `/inventory/cut-stock/handovers/${id}/${approve ? 'approve-return' : 'verify-return'}`,
      { method: 'POST', ...(approve ? {} : { body: JSON.stringify({ verifiedQuantity: Number(actual), reason: reason.trim() }) }) },
    ),
    onSuccess: () => {
      setReturnEditing(null);
      setActual('');
      setReason('');
      void queryClient.invalidateQueries({ queryKey: key });
      invalidateOperationalFlow(queryClient);
    },
    onError: (err) => showCutStockError(err, t),
  });

  const availableCutStock = useMemo(() => {
    if (mode !== 'output-out' || !handovers.data?.length) return [];
    const map = new Map<string, { bundleId: string; bundleCode: string; locationId: string; balance: number }>();
    for (const h of handovers.data) {
      const k = `${h.bundle_id}:${h.location_id}`;
      const cur = map.get(k) ?? { bundleId: h.bundle_id, bundleCode: h.bundleCode, locationId: h.location_id, balance: 0 };
      if (h.direction === 'output-in' && h.status === 'received') {
        cur.balance += h.quantity;
      } else if (h.direction === 'output-out' && !h.returnApprovedAt) {
        cur.balance -= h.quantity;
      }
      map.set(k, cur);
    }
    return Array.from(map.values()).filter((item) => item.balance > 0);
  }, [handovers.data, mode]);

  const canReceive = (item: Handover) => item.sender_id !== user?.id &&
    (mode === 'output-in' ? user?.role === 'store-dispatch' : user?.role === 'operator');
  const list = handovers.data?.filter(item => item.direction === mode && (item.status === 'pending' || (item.status === 'rejected' && !item.returnApprovedAt))) ?? [];

  return (
    <ScrollView contentContainerStyle={{ padding: spacing[4], gap: spacing[3] }}>
      {canSend && <AppCard padding={spacing[4]}>
        {mode === 'output-out' && availableCutStock.length > 0 && (
          <View style={{ marginBottom: spacing[3], gap: spacing[1] }}>
            <AppText variant="label">{t('inventory:availableCutStock', { defaultValue: 'Available Cut Stock Bundles' })}</AppText>
            {availableCutStock.map((item) => {
              const locName = source.data?.locations.find((l) => l.id === item.locationId)?.name ?? 'Store';
              const isSelected = bundle?.id === item.bundleId && locationId === item.locationId;
              return (
                <AppButton
                  key={`${item.bundleId}:${item.locationId}`}
                  title={`${item.bundleCode} · ${locName} (${item.balance} pcs)`}
                  variant={isSelected ? 'primary' : 'outline'}
                  size="sm"
                  onPress={() => {
                    setBarcode(item.bundleCode);
                    setBundle({ id: item.bundleId, bundleCode: item.bundleCode, requestId: createUuidV4() });
                    setLocation(item.locationId);
                    setQuantity(String(item.balance));
                  }}
                />
              );
            })}
          </View>
        )}
        <AppInput label={t('common:scanBarcode')} value={barcode} onChangeText={value => { setBarcode(value); setBundle(null); }} />
        <View style={{ flexDirection: 'row', gap: spacing[2] }}>
          <View style={{ flex: 1 }}>
            <AppButton title={t('common:search')} onPress={() => lookup.mutate()} disabled={lookup.isPending || !barcode.trim()} />
          </View>
          <View style={{ flex: 1 }}>
            <AppButton title={t('common:scan', { defaultValue: 'Camera Scan' })} variant="outline" onPress={() => router.push('/(app)/(tabs)/scan')} />
          </View>
        </View>
        {bundle && <AppText variant="code">{bundle.bundleCode}</AppText>}
        {source.isError && <AppButton title={t('common:refresh')} onPress={() => void source.refetch()} />}
        <AppText variant="label">{t('inventory:cutStockLocation')}</AppText>
        {source.data?.locations.map(location => <View key={location.id} style={{ marginTop: spacing[1] }}>
          <AppButton title={location.name} variant={location.id === locationId ? 'primary' : 'outline'}
            size="sm" onPress={() => setLocation(location.id)} />
        </View>)}
        {mode === 'output-out' && <>
          <AppText variant="label">{t('inventory:cutStockDestination')}</AppText>
          {source.data?.lines.map(line => <View key={line.id} style={{ marginTop: spacing[1] }}>
            <AppButton title={line.name} variant={line.id === destinationLineId ? 'primary' : 'outline'}
              size="sm" onPress={() => setLine(line.id)} />
          </View>)}
        </>}
        <AppInput label={t('production:enterQuantity')} value={quantity} onChangeText={setQuantity} keyboardType="numeric" />
        <AppButton title={t('inventory:sendCutStock')} disabled={!bundle || !locationId || !Number.isInteger(Number(quantity))
          || Number(quantity) <= 0 || (mode === 'output-out' && !destinationLineId) || send.isPending}
          onPress={() => { if (bundle) send.mutate(bundle); }} />
      </AppCard>}
      {handovers.isLoading && <AppText>{t('common:loading')}</AppText>}
      {handovers.isError && <AppButton title={t('common:refresh')} onPress={() => void handovers.refetch()} />}
      {!handovers.isLoading && !handovers.isError && !list.length && <AppText>{t('inventory:noCutStockHandovers')}</AppText>}
      {list.map(item => <AppCard key={item.id} padding={spacing[4]}>
        <AppText variant="code">{item.bundleCode}</AppText>
        <AppText variant="bodySmall">{item.quantity}</AppText>
        {item.status === 'pending' && canReceive(item) && <>
          <AppButton title={t('common:confirm')} disabled={decide.isPending}
            onPress={() =>
              showConfirmSheet({
                title: t('common:confirm'),
                message: 'Confirm receipt of cut stock handover.',
                details: [
                  { label: 'Bundle', value: item.bundleCode },
                  { label: t('common:quantity'), value: item.quantity },
                ],
                confirmLabel: t('common:confirm'),
                cancelLabel: t('common:cancel'),
                onConfirm: async () => {
                  await decide.mutateAsync({ id: item.id, status: 'received', actualQuantity: item.quantity });
                },
              })
            } />
          {exception === item.id ? <>
            <AppInput label={t('production:enterQuantity')} value={actual} onChangeText={setActual} keyboardType="numeric" />
            <AppInput label={t('production:jobRejectionReason')} value={reason} onChangeText={setReason} />
            <AppButton title={t('inventory:recordCutStockDiscrepancy')} disabled={!reason.trim() || actual.trim() === ''
              || !Number.isInteger(Number(actual)) || Number(actual) < 0 || decide.isPending}
              onPress={() => decide.mutate({ id: item.id, status: 'rejected', actualQuantity: Number(actual) })} />
          </> : <AppButton title={t('inventory:recordCutStockDiscrepancy')} variant="outline"
            onPress={() => { setException(item.id); setReturnEditing(null); setReason(''); setActual(''); }} />}
        </>}
        {item.status === 'rejected' && <>
          <AppText variant="caption">{t('inventory:recordCutStockDiscrepancy')}</AppText>
          {!item.returnVerifiedAt && item.sender_id === user?.id && (
            returnEditing === item.id ? <>
              <AppInput label={t('production:enterQuantity')} value={actual} onChangeText={setActual} keyboardType="numeric" />
              <AppInput label={t('production:jobRejectionReason')} value={reason} onChangeText={setReason} />
              <AppButton title={t('inventory:verifyStockReturn')} disabled={resolve.isPending || Number(actual) !== item.quantity || !reason.trim()}
                onPress={() => resolve.mutate({ id: item.id, approve: false })} />
            </> : <AppButton title={t('inventory:verifyStockReturn')} variant="outline"
              onPress={() => { setReturnEditing(item.id); setException(null); setActual(''); setReason(''); }} />
          )}
          {!!item.returnVerifiedAt && user?.role === 'factory-manager' && <AppButton
            title={t('inventory:approveStockReturn')} disabled={resolve.isPending}
            onPress={() =>
              showConfirmSheet({
                title: t('inventory:approveStockReturn'),
                message: 'Approve verified cut stock return.',
                details: [
                  { label: 'Bundle', value: item.bundleCode },
                  { label: t('common:quantity'), value: item.quantity },
                ],
                confirmLabel: t('common:confirm'),
                cancelLabel: t('common:cancel'),
                onConfirm: async () => {
                  await resolve.mutateAsync({ id: item.id, approve: true });
                },
              })
            } />}
        </>}
      </AppCard>)}
    </ScrollView>
  );
}
