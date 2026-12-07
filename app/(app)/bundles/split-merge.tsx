import React, { useMemo, useState } from 'react';
import { ScrollView, StyleSheet, View } from 'react-native';
import { showActionFeedback, showSuccessWithShare } from '../../../src/store/actionFeedbackStore';
import { getLocalizedApiError } from '../../../src/utils/errorTranslator';
import { useLocalSearchParams, useRouter } from 'expo-router';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { apiRequest } from '../../../src/services/api/apiClient';
import { invalidateOperationalFlow } from '../../../src/services/api/useFactoryUpdates';
import { useThemeStore } from '../../../src/store/themeStore';
import { useAuthStore } from '../../../src/store/authStore';
import { AppHeader } from '../../../src/design-system/components/AppHeader';
import { AppCard } from '../../../src/design-system/components/AppCard';
import { AppInput } from '../../../src/design-system/components/AppInput';
import { AppText } from '../../../src/design-system/components/AppText';
import { AppButton } from '../../../src/design-system/components/AppButton';
import { StatusBadge } from '../../../src/design-system/components/StatusBadge';
import { spacing } from '../../../src/design-system/tokens/spacing';

function createRequestUuid() {
  return 'xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx'.replace(/[xy]/g, (c) => {
    const r = (Math.random() * 16) | 0;
    return (c === 'x' ? r : (r & 0x3) | 0x8).toString(16);
  });
}

interface LineageResponse {
  bundle: { id: string; barcode: string; status: string; quantity: number };
  parents: Array<{ bundleId: string; barcode: string; movedQuantity: number }>;
  children: Array<{ bundleId: string; barcode: string; status: string; movedQuantity: number }>;
}

export default function BundleSplitMergeScreen() {
  const { bundleId } = useLocalSearchParams<{ bundleId?: string }>();
  const router = useRouter();
  const insets = useSafeAreaInsets();
  const queryClient = useQueryClient();
  const { tokens } = useThemeStore();
  const { isDemoMode } = useAuthStore();
  const { t } = useTranslation(['common', 'production']);
  const [splitText, setSplitText] = useState('60,40');
  const [mergeIdsText, setMergeIdsText] = useState(bundleId ?? '');
  const [splitReqId, setSplitReqId] = useState(createRequestUuid);
  const [mergeReqId, setMergeReqId] = useState(createRequestUuid);

  const lineageQuery = useQuery({
    queryKey: ['bundle-lineage', bundleId],
    enabled: !isDemoMode && !!bundleId,
    queryFn: () => apiRequest<LineageResponse>(`/bundles/${bundleId}/lineage`),
  });

  const splitMutation = useMutation({
    mutationFn: () => {
      const quantities = splitText.split(',').map((s) => Number(s.trim())).filter((n) => Number.isInteger(n) && n > 0);
      return apiRequest(`/bundles/${bundleId}/split`, {
        method: 'POST',
        body: JSON.stringify({ requestId: splitReqId, quantities }),
      });
    },
    onSuccess: () => {
      setSplitReqId(createRequestUuid());
      invalidateOperationalFlow(queryClient);
      lineageQuery.refetch();
      const details = [
        { label: t('production:parentBundle'), value: bundleId || '—' },
        { label: t('production:splitQuantities'), value: splitText },
      ];
      showSuccessWithShare({
        title: t('common:success'),
        message: t('production:bundleSplitSuccess'),
        details,
        shareRecord: {
          title: t('production:bundleSplitMerge'),
          category: t('production:bundleSplitCategory'),
          referenceId: bundleId || 'SPLIT',
          status: t('common:statuses.completed'),
          rows: details,
        },
      });
    },
    onError: (err: Error) =>
      showActionFeedback({
        tone: 'error',
        title: t('common:error'),
        message: getLocalizedApiError(err),
      }),
  });

  const parsedMergeIds = useMemo(
    () => mergeIdsText.split(',').map((s) => s.trim()).filter(Boolean),
    [mergeIdsText],
  );

  const mergeMutation = useMutation({
    mutationFn: () =>
      apiRequest('/bundles/merge', {
        method: 'POST',
        body: JSON.stringify({ requestId: mergeReqId, bundleIds: parsedMergeIds }),
      }),
    onSuccess: () => {
      setMergeReqId(createRequestUuid());
      invalidateOperationalFlow(queryClient);
      lineageQuery.refetch();
      const details = [
        { label: t('production:mergedBundles'), value: parsedMergeIds.join(', ') || '—' },
      ];
      showSuccessWithShare({
        title: t('common:success'),
        message: t('production:bundleMergeSuccess'),
        details,
        shareRecord: {
          title: t('production:bundleSplitMerge'),
          category: t('production:bundleMergeCategory'),
          referenceId: parsedMergeIds[0] || 'MERGE',
          status: t('common:statuses.completed'),
          rows: details,
        },
      });
    },
    onError: (err: Error) =>
      showActionFeedback({
        tone: 'error',
        title: t('common:error'),
        message: getLocalizedApiError(err),
      }),
  });

  return (
    <View style={[styles.flex, { backgroundColor: tokens.background }]}>
      <AppHeader title={t('production:bundleSplitMerge', { defaultValue: 'Bundle Split & Merge' })} showBack onBack={() => router.back()} />
      <ScrollView contentContainerStyle={{ padding: spacing[4], paddingBottom: insets.bottom + spacing[6] }}>
        <AppCard padding={spacing[4]} style={{ marginBottom: spacing[3] }}>
          <AppInput label={t('production:splitQuantitiesInputLabel')} value={splitText} onChangeText={setSplitText} />
          <AppButton
            title={t('production:splitBundle', { defaultValue: 'Split Bundle' })}
            style={{ marginTop: spacing[3] }}
            disabled={!bundleId || splitMutation.isPending}
            onPress={() => splitMutation.mutate()}
          />
        </AppCard>

        <AppCard padding={spacing[4]} style={{ marginBottom: spacing[3] }}>
          <AppInput
            label="Merge Bundle IDs (comma separated UUIDs)"
            value={mergeIdsText}
            onChangeText={setMergeIdsText}
            placeholder="uuid-1, uuid-2"
          />
          <AppButton
            title={t('production:mergeBundles', { defaultValue: 'Merge Bundles' })}
            variant="outline"
            style={{ marginTop: spacing[3] }}
            disabled={parsedMergeIds.length < 2 || mergeMutation.isPending}
            onPress={() => mergeMutation.mutate()}
          />
        </AppCard>

        {lineageQuery.data && (
          <AppCard padding={spacing[4]}>
            <View style={{ flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', marginBottom: spacing[2] }}>
              <AppText variant="label" bold mono>{lineageQuery.data.bundle.barcode}</AppText>
              <StatusBadge
                label={lineageQuery.data.bundle.status}
                variant={lineageQuery.data.bundle.status === 'active' ? 'success' : 'warning'}
                size="sm"
              />
            </View>
            <AppText variant="caption" color="secondary">
              {`Parents: ${lineageQuery.data.parents.length} · Children: ${lineageQuery.data.children.length}`}
            </AppText>
          </AppCard>
        )}
      </ScrollView>
    </View>
  );
}

const styles = StyleSheet.create({ flex: { flex: 1 } });
