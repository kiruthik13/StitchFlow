import React from 'react';
import { ScrollView, StyleSheet, View } from 'react-native';
import Svg, { Rect, Text as SvgText } from 'react-native-svg';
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
import { spacing } from '../../../src/design-system/tokens/spacing';

interface HeatmapCell {
  lineName: string;
  styleName: string;
  inspectedUnits: number;
  reworkUnits: number;
  rejectedUnits: number;
  firstPassYieldPercent: number | null;
  dhu: number | null;
  defectivePiecePercent: number | null;
}

export default function DefectHeatmapScreen() {
  const router = useRouter();
  const insets = useSafeAreaInsets();
  const { tokens } = useThemeStore();
  const { user, isDemoMode } = useAuthStore();
  const { t } = useTranslation(['common', 'quality']);
  const { isMd, factories, selectedFactory, setSelectedFactory, effectiveFactoryId } = useScopedFactorySelection();

  const query = useQuery({
    queryKey: ['defect-heatmap', user?.id, effectiveFactoryId],
    enabled: !isDemoMode && !!effectiveFactoryId,
    queryFn: () => apiRequest<{ cells: HeatmapCell[] }>(`/analytics/defect-heatmap?factoryId=${encodeURIComponent(effectiveFactoryId!)}`),
  });

  const cells = isDemoMode ? [] : (query.data?.cells ?? []);
  const svgHeight = Math.max(110, cells.length * 46 + 34);

  return (
    <View style={[styles.flex, { backgroundColor: tokens.background }]}>
      <AppHeader title={t('quality:defectHeatmap', { defaultValue: 'Defect Heatmap' })} showBack onBack={() => router.back()} />
      <ScrollView contentContainerStyle={{ padding: spacing[4], paddingBottom: insets.bottom + spacing[6] }}>
        {!isDemoMode && isMd && factories.length > 1 && (
          <View style={{ marginBottom: spacing[3] }}>
            <FactorySelector
              items={factories.map((f) => ({ id: f.id, label: f.name }))}
              selectedId={selectedFactory}
              onSelect={setSelectedFactory}
            />
          </View>
        )}
        {!cells.length ? (
          <EmptyState title={t('common:noData')} />
        ) : (
          <>
            <AppCard padding={spacing[3]} style={{ marginBottom: spacing[3] }}>
              <AppText variant="label" bold style={{ marginBottom: spacing[2] }}>
                Line × Quality Matrix (FPY% · DHU · Defective%)
              </AppText>
              <Svg width="100%" height={svgHeight} viewBox={`0 0 330 ${svgHeight}`}>
                <SvgText x={4} y={16} fontSize={10} fontWeight="700" fill={tokens.textSecondary}>LINE / STYLE</SvgText>
                <SvgText x={140} y={16} fontSize={10} fontWeight="700" fill={tokens.textSecondary}>FPY%</SvgText>
                <SvgText x={205} y={16} fontSize={10} fontWeight="700" fill={tokens.textSecondary}>DHU</SvgText>
                <SvgText x={270} y={16} fontSize={10} fontWeight="700" fill={tokens.textSecondary}>DEF%</SvgText>
                {cells.map((c, idx) => {
                  const y = 26 + idx * 44;
                  const fpy = c.firstPassYieldPercent;
                  const fpyColor =
                    fpy === null ? tokens.surfaceSecondary : fpy < 85 ? tokens.dangerLight : fpy < 95 ? tokens.warningLight : tokens.successLight;
                  const dhu = c.dhu;
                  const dhuColor =
                    dhu === null ? tokens.surfaceSecondary : dhu > 15 ? tokens.dangerLight : dhu > 5 ? tokens.warningLight : tokens.successLight;
                  return (
                    <React.Fragment key={`${c.lineName}:${c.styleName}:${idx}`}>
                      <SvgText x={4} y={y + 20} fontSize={11} fontWeight="600" fill={tokens.textPrimary}>
                        {`${c.lineName}`.slice(0, 18)}
                      </SvgText>
                      <Rect x={132} y={y} width={58} height={32} rx={6} fill={fpyColor} />
                      <SvgText x={161} y={y + 20} fontSize={11} fontWeight="700" textAnchor="middle" fill={tokens.textPrimary}>
                        {fpy !== null ? `${fpy}%` : '—'}
                      </SvgText>
                      <Rect x={196} y={y} width={58} height={32} rx={6} fill={dhuColor} />
                      <SvgText x={225} y={y + 20} fontSize={11} fontWeight="700" textAnchor="middle" fill={tokens.textPrimary}>
                        {dhu !== null ? `${dhu}` : '—'}
                      </SvgText>
                      <Rect x={260} y={y} width={58} height={32} rx={6} fill={tokens.surfaceSecondary} />
                      <SvgText x={289} y={y + 20} fontSize={11} fontWeight="700" textAnchor="middle" fill={tokens.textPrimary}>
                        {c.defectivePiecePercent !== null ? `${c.defectivePiecePercent}%` : '—'}
                      </SvgText>
                    </React.Fragment>
                  );
                })}
              </Svg>
            </AppCard>
            {cells.map((item, i) => (
              <AppCard key={`${item.lineName}:${item.styleName}:${i}`} padding={spacing[3.5]} style={{ marginBottom: spacing[2] }}>
                <View style={styles.row}>
                  <AppText variant="label" bold>{`${item.lineName} · ${item.styleName}`}</AppText>
                  <StatusBadge
                    label={`FPY: ${item.firstPassYieldPercent !== null ? `${item.firstPassYieldPercent}%` : '—'}`}
                    variant={
                      item.firstPassYieldPercent === null
                        ? 'neutral'
                        : item.firstPassYieldPercent < 90
                        ? 'danger'
                        : 'success'
                    }
                    size="sm"
                  />
                </View>
                <AppText variant="bodySmall" color="secondary">
                  {`Inspected: ${item.inspectedUnits} · Rework: ${item.reworkUnits} · Reject: ${item.rejectedUnits}`}
                </AppText>
              </AppCard>
            ))}
          </>
        )}
      </ScrollView>
    </View>
  );
}

const styles = StyleSheet.create({
  flex: { flex: 1 },
  row: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', marginBottom: spacing[1] },
});
