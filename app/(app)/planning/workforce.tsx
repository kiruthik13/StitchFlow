import React from 'react';
import { View, ScrollView, StyleSheet, Alert } from 'react-native';
import { useRouter } from 'expo-router';
import { useTranslation } from 'react-i18next';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useThemeStore } from '../../../src/store/themeStore';
import { useAuthStore } from '../../../src/store/authStore';
import { apiRequest } from '../../../src/services/api/apiClient';
import { AppHeader } from '../../../src/design-system/components/AppHeader';
import { computeWeightedLineEfficiency } from '../../../src/features/operations/dashboardCalculations';
import { AppText } from '../../../src/design-system/components/AppText';
import { AppCard } from '../../../src/design-system/components/AppCard';
import { AppButton } from '../../../src/design-system/components/AppButton';
import { StatusBadge } from '../../../src/design-system/components/StatusBadge';
import { spacing } from '../../../src/design-system/tokens/spacing';

const DEMO_LINES = [
  { id: 'l1', line: 'Line 1 (Tops)', planned: 24, present: 23, helpers: 4, absentees: 1, eff: 82, supervisor: 'Ramesh Kumar' },
  { id: 'l2', line: 'Line 2 (Bottoms)', planned: 26, present: 22, helpers: 3, absentees: 4, eff: 68, supervisor: 'Muthu Vel' },
  { id: 'l3', line: 'Line 3 (Polos)', planned: 22, present: 22, helpers: 4, absentees: 0, eff: 88, supervisor: 'Suresh Raina' },
  { id: 'l4', line: 'Line 4 (Dresses)', planned: 20, present: 18, helpers: 2, absentees: 2, eff: 74, supervisor: 'Priya Mani' },
];

interface LiveWorkforceLine {
  lineId: string;
  lineName: string;
  lineCode: string;
  hasPlan?: boolean;
  plannedOperators: number | null;
  presentOperators: number | null;
  helpersCount: number | null;
  shiftMinutes: number | null;
  efficiencyPercent: number | null;
}

export default function WorkforceScreen() {
  const { tokens } = useThemeStore();
  const router = useRouter();
  const insets = useSafeAreaInsets();
  const { t } = useTranslation(['production', 'common', 'errors']);
  const { isDemoMode, user } = useAuthStore();
  const factoryId = user?.factoryId;
  const queryClient = useQueryClient();

  const workforceQuery = useQuery({
    queryKey: ['workforce-plans', user?.id, factoryId],
    enabled: !isDemoMode && !!factoryId,
    queryFn: () => apiRequest<LiveWorkforceLine[]>(`/planning/workforce?factoryId=${encodeURIComponent(factoryId!)}`),
  });

  const rebalanceLine = useMutation({
    mutationFn: (item: LiveWorkforceLine) => {
      const planned = item.plannedOperators ?? 0;
      const present = item.presentOperators ?? 0;
      const helpers = item.helpersCount ?? 0;
      return apiRequest('/planning/workforce', {
        method: 'PUT',
        body: JSON.stringify({
          factoryId,
          lineId: item.lineId,
          plannedOperators: planned,
          presentOperators: Math.min(planned, present + 1),
          helpersCount: helpers + 1,
          shiftMinutes: item.shiftMinutes ?? 480,
          efficiencyPercent: item.efficiencyPercent ?? 80,
        }),
      });
    },
    onSuccess: () => void queryClient.invalidateQueries({ queryKey: ['workforce-plans', user?.id, factoryId] }),
    onError: (err: Error) => Alert.alert(t('errors:serverError'), err.message),
  });

  const lines: Array<LiveWorkforceLine & { subtitle: string }> = isDemoMode
    ? DEMO_LINES.map((d) => ({
        lineId: d.id,
        lineName: d.line,
        lineCode: d.id,
        hasPlan: true,
        plannedOperators: d.planned,
        presentOperators: d.present,
        helpersCount: d.helpers,
        shiftMinutes: 480,
        efficiencyPercent: d.eff,
        subtitle: d.supervisor,
      }))
    : (workforceQuery.data ?? []).map((w) => ({
        ...w,
        subtitle: w.lineCode,
      }));

  const totalPlanned = lines.reduce((s, l) => s + (l.plannedOperators ?? 0), 0);
  const totalPresent = lines.reduce((s, l) => s + (l.presentOperators ?? 0), 0);
  const totalAbsentees = lines.reduce(
    (s, l) => s + (l.plannedOperators !== null && l.presentOperators !== null ? Math.max(0, l.plannedOperators - l.presentOperators) : 0),
    0,
  );
  const avgEff = computeWeightedLineEfficiency(lines);

  return (
    <View style={[styles.flex, { backgroundColor: tokens.background }]}>
      <AppHeader title={t('production:lineStrength')} subtitle={t('production:workforceDeployment')} showBack onBack={() => router.back()} />

      <ScrollView contentContainerStyle={[styles.scroll, { paddingBottom: insets.bottom + spacing[8] }]}>
        <AppCard padding={spacing[4]} style={{ marginBottom: spacing[3] }}>
          <View style={styles.statsRow}>
            <View style={{ flex: 1, alignItems: 'center' }}>
              <AppText variant="caption" color="secondary">Planned</AppText>
              <AppText variant="h3" bold>{totalPlanned}</AppText>
            </View>
            <View style={{ flex: 1, alignItems: 'center' }}>
              <AppText variant="caption" color="secondary">Present</AppText>
              <AppText variant="h3" bold style={{ color: tokens.success }}>{totalPresent}</AppText>
            </View>
            <View style={{ flex: 1, alignItems: 'center' }}>
              <AppText variant="caption" color="secondary">Gap</AppText>
              <AppText variant="h3" bold style={{ color: tokens.danger }}>{totalAbsentees}</AppText>
            </View>
            <View style={{ flex: 1, alignItems: 'center' }}>
              <AppText variant="caption" color="secondary">Eff.</AppText>
              <AppText variant="h3" bold style={{ color: tokens.brand }}>{avgEff !== null ? `${avgEff}%` : '—'}</AppText>
            </View>
          </View>
        </AppCard>

        {!isDemoMode && workforceQuery.isLoading && <AppText>{t('common:loading')}</AppText>}

        {lines.map((item) => {
          const configured =
            item.plannedOperators !== null &&
            item.presentOperators !== null &&
            item.efficiencyPercent !== null;
          const gap = configured ? Math.max(0, item.plannedOperators! - item.presentOperators!) : 0;
          return (
            <AppCard key={item.lineId} padding={spacing[4]} style={{ marginBottom: spacing[2] }}>
              <View style={styles.lineHeader}>
                <View>
                  <AppText variant="h4" bold>{item.lineName}</AppText>
                  <AppText variant="caption" color="secondary">{item.subtitle}</AppText>
                </View>
                <StatusBadge
                  label={!configured ? 'UNCONFIGURED' : gap > 2 ? 'UNDERSTAFFED' : 'BALANCED'}
                  variant={!configured ? 'neutral' : gap > 2 ? 'danger' : 'success'}
                  size="sm"
                />
              </View>

              <View style={[styles.statsRow, { marginTop: spacing[3] }]}>
                <View style={{ flex: 1 }}>
                  <AppText variant="caption" color="secondary">Operators</AppText>
                  <AppText variant="label" bold>
                    {configured ? `${item.presentOperators}/${item.plannedOperators}` : '—'}
                  </AppText>
                </View>
                <View style={{ flex: 1 }}>
                  <AppText variant="caption" color="secondary">Helpers</AppText>
                  <AppText variant="label" bold>{item.helpersCount ?? '—'}</AppText>
                </View>
                <View style={{ flex: 1 }}>
                  <AppText variant="caption" color="secondary">Eff.</AppText>
                  <AppText
                    variant="label"
                    bold
                    style={{
                      color:
                        item.efficiencyPercent === null
                          ? tokens.textSecondary
                          : item.efficiencyPercent >= 80
                          ? tokens.success
                          : tokens.warning,
                    }}
                  >
                    {item.efficiencyPercent !== null ? `${item.efficiencyPercent}%` : '—'}
                  </AppText>
                </View>
              </View>

              {configured && gap > 0 && (
                <View style={{ marginTop: spacing[3] }}>
                  <AppButton
                    title={`+1 (${gap})`}
                    variant="outline"
                    size="sm"
                    disabled={!isDemoMode && rebalanceLine.isPending}
                    onPress={() => {
                      if (isDemoMode) {
                        Alert.alert(t('production:workforceDeployment'), item.lineName);
                      } else {
                        rebalanceLine.mutate(item);
                      }
                    }}
                  />
                </View>
              )}
            </AppCard>
          );
        })}
      </ScrollView>
    </View>
  );
}

const styles = StyleSheet.create({
  flex: { flex: 1 },
  scroll: { padding: spacing[4] },
  statsRow: { flexDirection: 'row', justifyContent: 'space-between' },
  lineHeader: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'flex-start' },
});
