import React from 'react';
import { FlatList, StyleSheet, View } from 'react-native';
import { useRouter } from 'expo-router';
import { useQuery } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { apiRequest } from '../../../src/services/api/apiClient';
import { useThemeStore } from '../../../src/store/themeStore';
import { useAuthStore } from '../../../src/store/authStore';
import { AppHeader } from '../../../src/design-system/components/AppHeader';
import { AppCard } from '../../../src/design-system/components/AppCard';
import { AppText } from '../../../src/design-system/components/AppText';
import { StatusBadge } from '../../../src/design-system/components/StatusBadge';
import { EmptyState } from '../../../src/design-system/components/EmptyState';
import { FactorySelector } from '../../../src/design-system/components/dashboard';
import { useScopedFactorySelection } from '../../../src/features/operations/useLiveDashboardData';
import { formatCurrencyAmount } from '../../../src/features/operations/dashboardCalculations';
import { spacing } from '../../../src/design-system/tokens/spacing';

interface ReworkCostItem {
  jobId: string;
  jobCode: string;
  styleName?: string | null;
  reworkPieces: number;
  labourHours: number | null;
  totalCost: number | null;
  currency?: string | null;
  dataQuality: string;
}

export default function ReworkCostScreen() {
  const router = useRouter();
  const insets = useSafeAreaInsets();
  const { tokens } = useThemeStore();
  const { user, isDemoMode } = useAuthStore();
  const { t } = useTranslation(['common', 'quality']);
  const { isMd, factories, selectedFactory, setSelectedFactory, effectiveFactoryId } = useScopedFactorySelection();

  const query = useQuery({
    queryKey: ['rework-cost', user?.id, effectiveFactoryId],
    enabled: !isDemoMode && !!effectiveFactoryId,
    queryFn: () => apiRequest<{ items: ReworkCostItem[] }>(`/analytics/rework-cost?factoryId=${encodeURIComponent(effectiveFactoryId!)}`),
  });

  return (
    <View style={[styles.flex, { backgroundColor: tokens.background }]}>
      <AppHeader title={t('quality:reworkCost', { defaultValue: 'Rework Cost Intelligence' })} showBack onBack={() => router.back()} />
      {!isDemoMode && isMd && factories.length > 1 && (
        <View style={{ paddingHorizontal: spacing[4], paddingTop: spacing[3] }}>
          <FactorySelector
            items={factories.map((f) => ({ id: f.id, label: f.name }))}
            selectedId={selectedFactory}
            onSelect={setSelectedFactory}
          />
        </View>
      )}
      <FlatList
        data={isDemoMode ? [] : (query.data?.items ?? [])}
        keyExtractor={(item) => item.jobId}
        contentContainerStyle={{ padding: spacing[4], paddingBottom: insets.bottom + spacing[6] }}
        ListEmptyComponent={<EmptyState title={t('common:noData')} />}
        renderItem={({ item }) => (
          <AppCard padding={spacing[4]} style={{ marginBottom: spacing[3] }}>
            <View style={styles.row}>
              <AppText variant="label" bold mono>{item.jobCode}</AppText>
              <StatusBadge label={item.dataQuality.toUpperCase()} variant="warning" size="sm" />
            </View>
            <AppText variant="bodySmall" color="secondary">
              {`${item.reworkPieces} pcs · ${item.totalCost !== null ? formatCurrencyAmount(item.totalCost, item.currency) : 'Rate unavailable'}`}
            </AppText>
          </AppCard>
        )}
      />
    </View>
  );
}

const styles = StyleSheet.create({
  flex: { flex: 1 },
  row: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', marginBottom: spacing[1] },
});
