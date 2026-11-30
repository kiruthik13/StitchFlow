import React, { useState } from 'react';
import { Alert, ScrollView, StyleSheet, TextInput, View } from 'react-native';
import { useRouter } from 'expo-router';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { apiRequest } from '../../../src/services/api/apiClient';
import { invalidateOperationalFlow } from '../../../src/services/api/useFactoryUpdates';
import { useThemeStore } from '../../../src/store/themeStore';
import { useAuthStore } from '../../../src/store/authStore';
import { AppHeader } from '../../../src/design-system/components/AppHeader';
import { AppCard } from '../../../src/design-system/components/AppCard';
import { AppText } from '../../../src/design-system/components/AppText';
import { AppButton } from '../../../src/design-system/components/AppButton';
import { StatusBadge } from '../../../src/design-system/components/StatusBadge';
import { spacing } from '../../../src/design-system/tokens/spacing';
import { radii } from '../../../src/design-system/tokens/radii';

interface PreviewResponse {
  totalRows: number;
  validCount: number;
  invalidCount: number;
  rows: Array<{
    rowNumber: number;
    valid: boolean;
    errors: string[];
    data: { jobCode: string; orderQuantity: number; targetDate: string };
  }>;
}

export default function JobBulkImportScreen() {
  const router = useRouter();
  const insets = useSafeAreaInsets();
  const queryClient = useQueryClient();
  const { tokens } = useThemeStore();
  const { user, isDemoMode } = useAuthStore();
  const { t } = useTranslation(['common', 'production', 'errors']);
  const [csvText, setCsvText] = useState(
    'jobCode,buyerCode,styleCode,lineCode,orderQuantity,targetDate,sizes,colors\nJOB-2001,BUY-01,STY-01,LINE-1,100,2026-12-15,S|M|L,Navy|White',
  );

  const templateQuery = useQuery({
    queryKey: ['job-import-template'],
    enabled: !isDemoMode,
    queryFn: () => apiRequest<{ csv: string }>('/jobs/import/template'),
  });

  const previewMutation = useMutation({
    mutationFn: () =>
      apiRequest<PreviewResponse>('/jobs/import/preview', {
        method: 'POST',
        body: JSON.stringify({ factoryId: user?.factoryId, csvText }),
      }),
    onError: (err: Error) => Alert.alert(t('errors:validationError'), err.message),
  });

  const commitMutation = useMutation({
    mutationFn: () =>
      apiRequest<{ importedCount: number }>('/jobs/import/commit', {
        method: 'POST',
        body: JSON.stringify({ factoryId: user?.factoryId, csvText }),
      }),
    onSuccess: (res) => {
      invalidateOperationalFlow(queryClient);
      Alert.alert(t('common:success'), `${res.importedCount} job(s) imported as draft`);
    },
    onError: (err: Error) => Alert.alert(t('errors:validationError'), err.message),
  });

  return (
    <View style={[styles.flex, { backgroundColor: tokens.background }]}>
      <AppHeader title={t('production:bulkImport', { defaultValue: 'Bulk Job Import' })} showBack onBack={() => router.back()} />
      <ScrollView contentContainerStyle={{ padding: spacing[4], paddingBottom: insets.bottom + spacing[6] }}>
        <AppCard padding={spacing[4]} style={{ marginBottom: spacing[3] }}>
          <AppText variant="label" bold style={{ marginBottom: spacing[2] }}>
            CSV Data (No formulas allowed)
          </AppText>
          <TextInput
            multiline
            value={csvText}
            onChangeText={setCsvText}
            style={[
              styles.input,
              { color: tokens.textPrimary, borderColor: tokens.border, backgroundColor: tokens.surfaceSecondary },
            ]}
          />
          <View style={styles.btnRow}>
            <AppButton
              title={t('common:reset', { defaultValue: 'Load Template' })}
              variant="outline"
              size="sm"
              onPress={() => {
                if (templateQuery.data?.csv) setCsvText(templateQuery.data.csv);
              }}
            />
            <AppButton
              title={t('common:preview', { defaultValue: 'Validate & Preview' })}
              size="sm"
              disabled={isDemoMode || !user?.factoryId || previewMutation.isPending}
              onPress={() => previewMutation.mutate()}
            />
          </View>
        </AppCard>

        {previewMutation.data && (
          <AppCard padding={spacing[4]}>
            <View style={styles.btnRow}>
              <StatusBadge label={`Valid: ${previewMutation.data.validCount}`} variant="success" size="sm" />
              <StatusBadge label={`Invalid: ${previewMutation.data.invalidCount}`} variant={previewMutation.data.invalidCount > 0 ? 'danger' : 'neutral'} size="sm" />
            </View>
            {previewMutation.data.rows.map((r) => (
              <View key={r.rowNumber} style={{ marginTop: spacing[2] }}>
                <AppText variant="bodySmall" bold>
                  {`Row ${r.rowNumber}: ${r.data.jobCode} (${r.data.orderQuantity} pcs)`}
                </AppText>
                {!r.valid && (
                  <AppText variant="caption" style={{ color: tokens.dangerText }}>
                    {r.errors.join(' · ')}
                  </AppText>
                )}
              </View>
            ))}
            <AppButton
              title={t('common:confirm', { defaultValue: 'Confirm Import' })}
              style={{ marginTop: spacing[3] }}
              disabled={previewMutation.data.invalidCount > 0 || previewMutation.data.validCount === 0 || commitMutation.isPending}
              onPress={() => commitMutation.mutate()}
            />
          </AppCard>
        )}
      </ScrollView>
    </View>
  );
}

const styles = StyleSheet.create({
  flex: { flex: 1 },
  input: { minHeight: 120, borderWidth: 1, borderRadius: radii.md, padding: spacing[2.5], fontSize: 12, textAlignVertical: 'top' },
  btnRow: { flexDirection: 'row', gap: spacing[2], marginTop: spacing[3] },
});
