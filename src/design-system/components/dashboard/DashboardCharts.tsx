import React from 'react';
import { View, StyleSheet } from 'react-native';
import { ChevronRight } from 'lucide-react-native';
import { useThemeStore } from '../../../store/themeStore';
import { AppCard } from '../AppCard';
import { AppText } from '../AppText';
import { StatusBadge } from '../StatusBadge';
type BadgeVariant = React.ComponentProps<typeof StatusBadge>['variant'];
import { PressableScale } from '../PressableScale';
import { spacing } from '../../tokens/spacing';
import { radii } from '../../tokens/radii';

export interface PipelineStageItem {
  key: string;
  label: string;
  quantity: number;
  tone?: 'brand' | 'success' | 'warning' | 'danger';
}

export const StagePipeline = React.memo(function StagePipeline({
  stages,
  maxTotal,
}: {
  stages: PipelineStageItem[];
  maxTotal?: number;
}) {
  const { tokens } = useThemeStore();
  const ceiling = maxTotal && maxTotal > 0 ? maxTotal : Math.max(1, ...stages.map((s) => s.quantity));

  const colorFor = (tone?: PipelineStageItem['tone']) => {
    if (tone === 'success') return tokens.success;
    if (tone === 'warning') return tokens.warning;
    if (tone === 'danger') return tokens.danger;
    return tokens.brand;
  };

  return (
    <AppCard padding={spacing[4]}>
      <View style={{ gap: spacing[2.5] }}>
        {stages.map((stage) => {
          const pct = Math.min(100, Math.round((stage.quantity / ceiling) * 100));
          const barColor = colorFor(stage.tone);
          return (
            <View key={stage.key}>
              <View style={styles.stageTop}>
                <AppText variant="caption" bold style={{ color: tokens.textPrimary, flex: 1 }} numberOfLines={1}>
                  {stage.label}
                </AppText>
                <AppText variant="caption" mono bold style={{ color: tokens.textPrimary }}>
                  {stage.quantity.toLocaleString()}
                </AppText>
              </View>
              <View style={[styles.stageTrack, { backgroundColor: tokens.surfaceSecondary }]}>
                <View style={[styles.stageFill, { width: `${pct}%`, backgroundColor: barColor }]} />
              </View>
            </View>
          );
        })}
      </View>
    </AppCard>
  );
});

export const QualitySummaryCard = React.memo(function QualitySummaryCard({
  inspected,
  passed,
  rework,
  rejected,
  released,
  labels,
}: {
  inspected: number;
  passed: number;
  rework: number;
  rejected: number;
  released?: number;
  labels: {
    passed: string;
    rework: string;
    rejected: string;
    released?: string;
    passRate: string;
  };
}) {
  const { tokens } = useThemeStore();
  const hasInspected = inspected > 0;
  const total = Math.max(1, inspected);
  const passPct = hasInspected ? Math.round((passed / total) * 100) : 0;
  const rewPct = hasInspected ? Math.round((rework / total) * 100) : 0;
  const rejPct = hasInspected ? Math.round((rejected / total) * 100) : 0;

  return (
    <AppCard padding={spacing[4]}>
      <View style={styles.qualHeader}>
        <AppText variant="caption" color="secondary" uppercase bold>
          {labels.passRate}
        </AppText>
        <AppText style={[styles.passRateNum, { color: hasInspected ? tokens.successText : tokens.textSecondary }]}>
          {hasInspected ? `${passPct}%` : '—'}
        </AppText>
      </View>

      <View style={[styles.segmentedBar, { backgroundColor: tokens.surfaceSecondary }]}>
        {inspected > 0 && (
          <>
            {passPct > 0 && <View style={{ flex: passPct, backgroundColor: tokens.success }} />}
            {rewPct > 0 && <View style={{ flex: rewPct, backgroundColor: tokens.warning }} />}
            {rejPct > 0 && <View style={{ flex: rejPct, backgroundColor: tokens.danger }} />}
          </>
        )}
      </View>

      <View style={styles.qualGrid}>
        <View style={styles.qualCell}>
          <View style={[styles.dot, { backgroundColor: tokens.success }]} />
          <View>
            <AppText variant="caption" color="secondary">{labels.passed}</AppText>
            <AppText variant="label" mono bold>{passed.toLocaleString()}</AppText>
          </View>
        </View>
        <View style={styles.qualCell}>
          <View style={[styles.dot, { backgroundColor: tokens.warning }]} />
          <View>
            <AppText variant="caption" color="secondary">{labels.rework}</AppText>
            <AppText variant="label" mono bold>{rework.toLocaleString()}</AppText>
          </View>
        </View>
        <View style={styles.qualCell}>
          <View style={[styles.dot, { backgroundColor: tokens.danger }]} />
          <View>
            <AppText variant="caption" color="secondary">{labels.rejected}</AppText>
            <AppText variant="label" mono bold>{rejected.toLocaleString()}</AppText>
          </View>
        </View>
      </View>

      {released !== undefined && labels.released ? (
        <View style={[styles.releaseFoot, { borderTopColor: tokens.border }]}>
          <AppText variant="caption" color="secondary">{labels.released}</AppText>
          <AppText variant="label" mono bold style={{ color: tokens.brand }}>
            {released.toLocaleString()}
          </AppText>
        </View>
      ) : null}
    </AppCard>
  );
});

export function ProductionTrendChart({
  bars,
}: {
  bars: Array<{ label: string; value: number; tone?: 'brand' | 'success' | 'warning' }>;
}) {
  const { tokens } = useThemeStore();
  if (bars.length === 0) return null;
  const safeBars = bars.map((b) => ({ ...b, value: Number.isFinite(b.value) ? Math.max(0, b.value) : 0 }));
  const maxVal = Math.max(1, ...safeBars.map((b) => b.value));

  return (
    <AppCard padding={spacing[4]}>
      <View style={styles.chartRow}>
        {safeBars.map((b) => {
          const heightPct = b.value === 0 ? 0 : Math.max(8, Math.round((b.value / maxVal) * 100));
          const col = b.tone === 'success' ? tokens.success : b.tone === 'warning' ? tokens.warning : tokens.brand;
          return (
            <View key={b.label} style={styles.barCol}>
              <AppText variant="caption" mono style={{ fontSize: 10, color: tokens.textSecondary, marginBottom: 4 }}>
                {b.value}
              </AppText>
              <View style={[styles.barTrack, { backgroundColor: tokens.surfaceSecondary }]}>
                <View style={[styles.barFill, { height: `${heightPct}%`, backgroundColor: col }]} />
              </View>
              <AppText variant="caption" color="secondary" numberOfLines={1} style={{ fontSize: 10, marginTop: 4 }}>
                {b.label}
              </AppText>
            </View>
          );
        })}
      </View>
    </AppCard>
  );
}

export function WorkOrderPreview({
  code,
  title,
  subtitle,
  statusLabel,
  statusVariant = 'info',
  progressPct,
  onPress,
}: {
  code: string;
  title: string;
  subtitle: string;
  statusLabel: string;
  statusVariant?: BadgeVariant;
  progressPct?: number;
  onPress?: () => void;
}) {
  const { tokens } = useThemeStore();
  const body = (
    <AppCard padding={spacing[3.5]}>
      <View style={styles.woTop}>
        <View style={{ flex: 1, marginRight: spacing[2] }}>
          <AppText variant="caption" mono bold style={{ color: tokens.brand }}>
            {code}
          </AppText>
          <AppText variant="label" bold numberOfLines={1} style={{ marginTop: 2 }}>
            {title}
          </AppText>
          <AppText variant="caption" color="secondary" numberOfLines={1} style={{ marginTop: 2 }}>
            {subtitle}
          </AppText>
        </View>
        <View style={styles.woRight}>
          <StatusBadge label={statusLabel} variant={statusVariant} size="sm" />
          {onPress ? <ChevronRight size={16} color={tokens.textSecondary} /> : null}
        </View>
      </View>
      {progressPct !== undefined && (
        <View style={[styles.stageTrack, { backgroundColor: tokens.surfaceSecondary, marginTop: spacing[2.5] }]}>
          <View
            style={[
              styles.stageFill,
              { width: `${Math.max(0, Math.min(100, progressPct))}%`, backgroundColor: tokens.brand },
            ]}
          />
        </View>
      )}
    </AppCard>
  );

  if (onPress) {
    return <PressableScale onPress={onPress}>{body}</PressableScale>;
  }
  return body;
}

export interface HorizontalBarItem {
  key: string;
  label: string;
  meta?: string;
  value: number;
  maxValue?: number;
  thresholdValue?: number;
  displayValue?: string;
  badgeLabel?: string;
  tone?: 'brand' | 'success' | 'warning' | 'danger';
  onPress?: () => void;
}

export const HorizontalBarChart = React.memo(function HorizontalBarChart({
  items,
  emptyLabel,
}: {
  items: HorizontalBarItem[];
  emptyLabel?: string;
}) {
  const { tokens } = useThemeStore();
  if (items.length === 0) {
    return emptyLabel ? (
      <AppCard padding={spacing[4]}>
        <AppText variant="caption" color="secondary" style={{ textAlign: 'center' }}>
          {emptyLabel}
        </AppText>
      </AppCard>
    ) : null;
  }

  const fallbackCeiling = Math.max(1, ...items.map((item) => item.value));

  const colorFor = (tone?: HorizontalBarItem['tone']) => {
    if (tone === 'success') return { bar: tokens.success, text: tokens.successText, bg: tokens.successLight };
    if (tone === 'warning') return { bar: tokens.warning, text: tokens.warningText, bg: tokens.warningLight };
    if (tone === 'danger') return { bar: tokens.danger, text: tokens.dangerText, bg: tokens.dangerLight };
    return { bar: tokens.brand, text: tokens.brand, bg: tokens.brandLight };
  };

  return (
    <AppCard padding={spacing[4]}>
      <View style={{ gap: spacing[3] }}>
        {items.map((item) => {
          const ceiling = Math.max(
            1,
            item.maxValue && item.maxValue > 0 ? item.maxValue : fallbackCeiling,
            item.thresholdValue !== undefined ? item.value : 0,
          );
          const pct = Math.max(0, Math.min(100, Math.round((item.value / ceiling) * 100)));
          const thresholdPct =
            item.thresholdValue !== undefined && item.thresholdValue > 0 && item.thresholdValue < ceiling
              ? Math.max(5, Math.min(95, Math.round((item.thresholdValue / ceiling) * 100)))
              : null;
          const palette = colorFor(item.tone);

          const row = (
            <View>
              <View style={styles.hBarTop}>
                <View style={{ flex: 1, marginRight: spacing[2] }}>
                  <AppText variant="caption" bold style={{ color: tokens.textPrimary }} numberOfLines={1}>
                    {item.label}
                  </AppText>
                  {item.meta ? (
                    <AppText variant="caption" color="secondary" numberOfLines={1} style={{ fontSize: 11 }}>
                      {item.meta}
                    </AppText>
                  ) : null}
                </View>
                <View style={styles.hBarRight}>
                  {item.badgeLabel ? (
                    <View style={[styles.hBarBadge, { backgroundColor: palette.bg }]}>
                      <AppText variant="caption" bold style={{ color: palette.text, fontSize: 10 }}>
                        {item.badgeLabel}
                      </AppText>
                    </View>
                  ) : null}
                  <AppText variant="caption" mono bold style={{ color: palette.text }}>
                    {item.displayValue ?? item.value.toLocaleString()}
                  </AppText>
                </View>
              </View>
              <View style={[styles.stageTrack, { backgroundColor: tokens.surfaceSecondary, marginTop: spacing[1], position: 'relative' }]}>
                <View style={[styles.stageFill, { width: `${pct}%`, backgroundColor: palette.bar }]} />
                {thresholdPct !== null && (
                  <View
                    style={[
                      styles.thresholdTick,
                      { left: `${thresholdPct}%`, backgroundColor: tokens.textPrimary },
                    ]}
                  />
                )}
              </View>
            </View>
          );

          if (item.onPress) {
            return (
              <PressableScale key={item.key} onPress={item.onPress}>
                {row}
              </PressableScale>
            );
          }
          return <View key={item.key}>{row}</View>;
        })}
      </View>
    </AppCard>
  );
});

export interface DistributionSegment {
  key: string;
  label: string;
  value: number;
  tone: 'brand' | 'success' | 'warning' | 'danger' | 'neutral';
}

export const StackedDistributionCard = React.memo(function StackedDistributionCard({
  title,
  rightLabel,
  segments,
  unit,
}: {
  title?: string;
  rightLabel?: string;
  segments: DistributionSegment[];
  unit?: string;
}) {
  const { tokens } = useThemeStore();
  const total = segments.reduce((sum, s) => sum + Math.max(0, s.value), 0);

  const colorFor = (tone: DistributionSegment['tone']) => {
    if (tone === 'success') return tokens.success;
    if (tone === 'warning') return tokens.warning;
    if (tone === 'danger') return tokens.danger;
    if (tone === 'neutral') return tokens.textSecondary;
    return tokens.brand;
  };

  return (
    <AppCard padding={spacing[4]}>
      {(title || rightLabel) && (
        <View style={styles.qualHeader}>
          <AppText variant="caption" color="secondary" uppercase bold style={{ flex: 1 }} numberOfLines={1}>
            {title ?? ''}
          </AppText>
          {rightLabel ? (
            <AppText variant="caption" mono bold style={{ color: tokens.brand }}>
              {rightLabel}
            </AppText>
          ) : null}
        </View>
      )}

      <View style={[styles.segmentedBar, { backgroundColor: tokens.surfaceSecondary }]}>
        {total > 0 &&
          segments
            .filter((s) => s.value > 0)
            .map((seg) => (
              <View
                key={seg.key}
                style={{
                  flex: seg.value,
                  backgroundColor: colorFor(seg.tone),
                }}
              />
            ))}
      </View>

      <View style={styles.distGrid}>
        {segments.map((seg) => {
          const pct = total > 0 ? Math.round((seg.value / total) * 100) : 0;
          return (
            <View key={seg.key} style={styles.distCell}>
              <View style={styles.distLabelRow}>
                <View style={[styles.dot, { backgroundColor: colorFor(seg.tone) }]} />
                <AppText variant="caption" color="secondary" numberOfLines={1} style={{ flex: 1 }}>
                  {seg.label}
                </AppText>
              </View>
              <AppText variant="label" mono bold style={{ color: tokens.textPrimary, marginTop: 2 }}>
                {seg.value.toLocaleString()}
                {unit ? ` ${unit}` : ''}
                <AppText variant="caption" color="secondary" mono>
                  {` (${pct}%)`}
                </AppText>
              </AppText>
            </View>
          );
        })}
      </View>
    </AppCard>
  );
});

export function ActivityTimeline({
  items,
}: {
  items: Array<{ id: string; title: string; subtitle: string; time?: string; tone?: 'brand' | 'success' | 'warning' | 'danger' }>;
}) {
  const { tokens } = useThemeStore();
  if (items.length === 0) return null;

  return (
    <AppCard padding={spacing[3.5]}>
      {items.map((item, idx) => {
        const dotColor =
          item.tone === 'success'
            ? tokens.success
            : item.tone === 'warning'
              ? tokens.warning
              : item.tone === 'danger'
                ? tokens.danger
                : tokens.brand;
        const isLast = idx === items.length - 1;
        return (
          <View key={item.id} style={[styles.tlRow, !isLast && { borderBottomWidth: 1, borderBottomColor: tokens.border }]}>
            <View style={[styles.tlDot, { backgroundColor: dotColor }]} />
            <View style={{ flex: 1 }}>
              <AppText variant="label" bold numberOfLines={1}>
                {item.title}
              </AppText>
              <AppText variant="caption" color="secondary" numberOfLines={1}>
                {item.subtitle}
              </AppText>
            </View>
            {item.time ? (
              <AppText variant="caption" mono color="secondary" style={{ fontSize: 11 }}>
                {item.time}
              </AppText>
            ) : null}
          </View>
        );
      })}
    </AppCard>
  );
}

const styles = StyleSheet.create({
  stageTop: { flexDirection: 'row', justifyContent: 'space-between', marginBottom: 4 },
  stageTrack: { height: 7, borderRadius: 4, overflow: 'hidden' },
  stageFill: { height: '100%', borderRadius: 4 },
  qualHeader: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', marginBottom: spacing[2] },
  passRateNum: { fontSize: 22, fontWeight: '800', fontVariant: ['tabular-nums'] },
  segmentedBar: { flexDirection: 'row', height: 10, borderRadius: 5, overflow: 'hidden', gap: 2 },
  qualGrid: { flexDirection: 'row', justifyContent: 'space-between', marginTop: spacing[3], gap: spacing[2] },
  qualCell: { flex: 1, flexDirection: 'row', alignItems: 'center', gap: spacing[1.5] },
  dot: { width: 8, height: 8, borderRadius: 4 },
  releaseFoot: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', marginTop: spacing[3], paddingTop: spacing[2.5], borderTopWidth: 1 },
  chartRow: { flexDirection: 'row', alignItems: 'flex-end', justifyContent: 'space-between', gap: spacing[2], height: 120 },
  barCol: { flex: 1, alignItems: 'center', height: '100%', justifyContent: 'flex-end' },
  barTrack: { width: '70%', flex: 1, borderRadius: radii.sm, justifyContent: 'flex-end', overflow: 'hidden' },
  barFill: { width: '100%', borderRadius: radii.sm },
  woTop: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between' },
  woRight: { flexDirection: 'row', alignItems: 'center', gap: spacing[1] },
  hBarTop: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between' },
  hBarRight: { flexDirection: 'row', alignItems: 'center', gap: spacing[1.5] },
  hBarBadge: { paddingHorizontal: spacing[1.5], paddingVertical: 2, borderRadius: radii.sm },
  distGrid: { flexDirection: 'row', flexWrap: 'wrap', marginTop: spacing[3], gap: spacing[2.5] },
  distCell: { minWidth: '45%', flex: 1 },
  distLabelRow: { flexDirection: 'row', alignItems: 'center', gap: spacing[1.5] },
  thresholdTick: { position: 'absolute', top: 0, bottom: 0, width: 2 },
  tlRow: { flexDirection: 'row', alignItems: 'center', gap: spacing[2.5], paddingVertical: spacing[2.5] },
  tlDot: { width: 8, height: 8, borderRadius: 4 },
});
