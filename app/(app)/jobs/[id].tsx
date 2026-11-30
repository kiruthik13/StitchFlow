import React, { useState } from 'react';
import { View, ScrollView, StyleSheet, TouchableOpacity, Alert } from 'react-native';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { apiRequest, ApiError } from '../../../src/services/api/apiClient';
import { JobQueueCard } from '../../../src/features/operations/JobQueueCard';
import { JobRouteSetupCard } from '../../../src/features/operations/JobRouteSetupCard';
import { apiJobs } from '../../../src/services/repositories/jobRepository';
import { useLocalSearchParams, useRouter } from 'expo-router';
import { useTranslation } from 'react-i18next';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { useThemeStore } from '../../../src/store/themeStore';
import { useDemoStore } from '../../../src/store/demoStore';
import { useAuthStore } from '../../../src/store/authStore';
import { AppHeader } from '../../../src/design-system/components/AppHeader';
import { AppText } from '../../../src/design-system/components/AppText';
import { AppCard } from '../../../src/design-system/components/AppCard';
import { AppButton } from '../../../src/design-system/components/AppButton';
import { StatusBadge, jobStatusBadge, bundleStatusBadge } from '../../../src/design-system/components/StatusBadge';
import { ScannerActionCard } from '../../../src/design-system/components/ScannerActionCard';
import { ProductionStageStepper } from '../../../src/design-system/components/ProductionStageStepper';
import { QCGateCard } from '../../../src/design-system/components/QCGateCard';
import { ConfirmSheet } from '../../../src/design-system/components/ConfirmSheet';
import { EmptyState } from '../../../src/design-system/components/EmptyState';
import { spacing } from '../../../src/design-system/tokens/spacing';
import { radii } from '../../../src/design-system/tokens/radii';
import { PRODUCTION_STAGES } from '../../../src/fixtures/mockData';
import { getPermissions } from '../../../src/core/permissions';
import { Shirt, Tag, Calendar, Layers, Clock, ArrowRight } from 'lucide-react-native';

type JobAction = 'hold' | 'resume' | 'close' | null;

export default function JobDetailScreen() {
  const { id } = useLocalSearchParams<{ id: string }>();
  const router = useRouter();
  const { tokens, mode } = useThemeStore();
  const { jobs, bundles, updateJobStatus } = useDemoStore();
  const { user, isDemoMode, serverPermissions } = useAuthStore();
  const insets = useSafeAreaInsets();
  const { t } = useTranslation(['production', 'common', 'errors']);
  const [pendingAction, setPendingAction] = useState<JobAction>(null);

  const queryClient = useQueryClient();
  const jobKey = ['job', user?.id, id];
  const query = useQuery({
    queryKey: jobKey,
    queryFn: () => apiJobs.getJobById(id),
    enabled: !isDemoMode && !!user && typeof id === 'string',
  });
  const mutation = useMutation({
    mutationFn: async (status: 'on-hold' | 'active' | 'closed') => {
      if (status !== 'closed') return apiJobs.updateJobStatus(id, status);
      await apiRequest(`/jobs/${encodeURIComponent(id)}/close`, { method: 'POST' });
      return apiJobs.getJobById(id);
    },
    onSuccess: (saved) => {
      queryClient.setQueryData(jobKey, saved);
      void queryClient.invalidateQueries({ queryKey: ['jobs', user?.id] });
      void queryClient.invalidateQueries({ queryKey: ['job-route', user?.id, id] });
      setPendingAction(null);
    },
    onError: error => Alert.alert(t(error instanceof ApiError && error.errorCode === 'ERR_JOB_UNRECONCILED'
      ? 'production:jobUnreconciled' : error instanceof ApiError && error.errorCode === 'ERR_JOB_REJECTION_LIMIT'
        ? 'production:jobRejectionLimit' : 'errors:serverError')),
  });

  if (!isDemoMode && query.isLoading) {
    return <EmptyState title={t('common:loading')} />;
  }
  if (!isDemoMode && query.isError) {
    return (
      <View style={[styles.flex, { backgroundColor: tokens.background, justifyContent: 'center', padding: spacing[4] }]}>
        <EmptyState
          title={t('errors:serverError')}
          message={query.error instanceof ApiError ? query.error.message : undefined}
        />
        <AppButton title={t('common:refresh')} onPress={() => void query.refetch()} />
      </View>
    );
  }
  const job = isDemoMode ? jobs.find((j) => j.id === id) : query.data;
  if (!job) return <EmptyState title={t('errors:jobNotFound')} message={`ID: ${id}`} />;

  const jobBundles = bundles.filter((b) => b.jobId === id);
  const perms = getPermissions(user?.role ?? 'operator');

  const confirmAction = (action: JobAction) => {
    if (!action) return;
    if (!isDemoMode) {
      if (!mutation.isPending) mutation.mutate(action === 'close' ? 'closed' : action === 'hold' ? 'on-hold' : 'active');
      return;
    }
    if (action === 'hold') updateJobStatus(job.id, 'on-hold');
    if (action === 'resume') updateJobStatus(job.id, 'active');
    if (action === 'close') updateJobStatus(job.id, 'closed');
    setPendingAction(null);
  };

  const packingProgress = Math.round((job.packingQty / job.orderQuantity) * 100);
  const balanceQty = Math.max(0, job.orderQuantity - job.packingQty);

  return (
    <View style={[styles.flex, { backgroundColor: tokens.background }]}>
      <AppHeader
        title={job.jobCode}
        subtitle={`${job.styleName} · ${job.buyerName}`}
        showBack
        rightEl={
          <StatusBadge
            label={job.status.replace('-', ' ').toUpperCase()}
            variant={jobStatusBadge(job.status)}
            size="sm"
            dot
          />
        }
      />

      <ScrollView
        contentContainerStyle={[styles.scroll, { paddingBottom: insets.bottom + spacing[8] }]}
        showsVerticalScrollIndicator={false}
      >
        {/* 1. Prominent Signature Lime Scanner Action Card */}
        {isDemoMode && <ScannerActionCard
          title="Scan Bundle QR / Barcode"
          description={`Scan for ${job.jobCode} ticket reconciliation`}
          onPress={() => router.push('/(app)/(tabs)/scan')}
        />

        }

        {/* 2. Work Order Details Card (Garment Product Hang-Tag Style) */}
        <AppCard variant="forest" padding={spacing[4]} style={{ marginBottom: spacing[3] }}>
          <View style={styles.garmentHeaderRow}>
            <View style={[styles.garmentThumbnail, { backgroundColor: 'rgba(255, 255, 255, 0.14)' }]}>
              <Shirt size={28} color="#FFFFFF" strokeWidth={2} />
            </View>
            <View style={{ flex: 1, marginLeft: spacing[3] }}>
              <AppText variant="caption" uppercase style={{ color: 'rgba(255, 255, 255, 0.78)', letterSpacing: 0.6, fontWeight: '700' }}>
                Work Order #{job.jobCode}
              </AppText>
              <AppText variant="h3" bold style={{ color: '#FFFFFF', letterSpacing: -0.2 }}>
                {job.styleName}
              </AppText>
              <AppText variant="caption" style={{ color: 'rgba(255, 255, 255, 0.74)' }}>
                Buyer: {job.buyerName} · {job.factoryName} ({job.lineName})
              </AppText>
            </View>
          </View>

          {/* Quantity Balance Strip */}
          <View style={[styles.balanceStrip, { backgroundColor: 'rgba(255, 255, 255, 0.10)' }]}>
            <View style={styles.balanceItem}>
              <AppText variant="caption" style={{ color: 'rgba(255, 255, 255, 0.72)' }}>Planned</AppText>
              <AppText variant="label" bold style={{ color: '#FFFFFF', fontVariant: ['tabular-nums'] }}>
                {job.orderQuantity.toLocaleString()}
              </AppText>
            </View>
            <View style={[styles.stripDivider, { backgroundColor: 'rgba(255, 255, 255, 0.18)' }]} />
            <View style={styles.balanceItem}>
              <AppText variant="caption" style={{ color: 'rgba(255, 255, 255, 0.72)' }}>{isDemoMode ? 'Packed' : t('production:cutting')}</AppText>
              <AppText variant="label" bold style={{ color: '#34C765', fontVariant: ['tabular-nums'] }}>
                {(isDemoMode ? job.packingQty : job.cuttingQty).toLocaleString()}
              </AppText>
            </View>
            <View style={[styles.stripDivider, { backgroundColor: 'rgba(255, 255, 255, 0.18)' }]} />
            <View style={styles.balanceItem}>
              <AppText variant="caption" style={{ color: 'rgba(255, 255, 255, 0.72)' }}>Balance</AppText>
              <AppText variant="label" bold style={{ color: '#FBB315', fontVariant: ['tabular-nums'] }}>
                {(isDemoMode ? balanceQty : Math.max(0, job.orderQuantity - job.cuttingQty)).toLocaleString()}
              </AppText>
            </View>
          </View>

          {/* Key Attributes */}
          <View style={styles.attrList}>
            <DetailRow label="Colors" value={job.colors.join(', ')} onDark />
            <DetailRow label="Sizes" value={job.sizes.join(', ')} onDark />
            {isDemoMode && <DetailRow label="SAM" value={`${job.samValue} min / pc`} onDark />}
            <DetailRow label="Target Date" value={job.targetDate} isLast onDark />
          </View>
        </AppCard>

        {isDemoMode && <>
        {/* 3. Production Stage Lifecycle Stepper */}
        <SectionLabel label="Production Lifecycle" />
        <AppCard padding={spacing[3]} style={{ marginBottom: spacing[3] }}>
          <ProductionStageStepper
            stages={[
              { id: 'cutting', name: 'Cutting', state: job.cuttingQty > 0 ? 'completed' : 'in_progress' },
              { id: 'sewing', name: 'Sewing', state: job.sewingOutQty > 0 ? 'in_progress' : 'pending' },
              { id: 'qc', name: 'QC Gate', state: job.pendingQcQty > 0 ? 'in_progress' : 'pending' },
              { id: 'packing', name: 'Packing', state: job.packingQty >= job.orderQuantity ? 'completed' : 'pending' },
            ]}
          />
        </AppCard>

        {/* 4. Dedicated QC Gate Verification Card */}
        <SectionLabel label="Quality Assurance & Release Gate" />
        <QCGateCard
          status={job.pendingQcQty > 0 ? 'pending' : 'passed'}
          inspectedQty={200}
          passedQty={Math.max(0, 200 - job.reworkQty - job.rejectedQty)}
          reworkQty={job.reworkQty}
          rejectedQty={job.rejectedQty}
          onActionPress={() => router.push('/(app)/inspections/endline')}
          actionTitle="Open QC Inspection Sheet"
        />

        {/* 5. Production Output & Stage Breakdown */}
        <SectionLabel label="Stage Output Breakdown" />
        <AppCard padding={spacing[4]} style={{ marginBottom: spacing[3] }}>
          {PRODUCTION_STAGES.map((s, i) => {
            const pct = s.quantity > 0 ? Math.min(100, Math.round((s.completed / s.quantity) * 100)) : 0;
            return (
              <View
                key={s.stageCode}
                style={[
                  styles.stageRowWrap,
                  i < PRODUCTION_STAGES.length - 1 && { borderBottomWidth: 1, borderBottomColor: tokens.border },
                ]}
              >
                <View style={styles.stageRow}>
                  <AppText variant="label" bold style={{ width: 95 }}>{s.stageName}</AppText>
                  <View style={{ flex: 1, flexDirection: 'row', justifyContent: 'flex-end', gap: spacing[3] }}>
                    <LabeledNum label="Total" value={s.quantity} />
                    <LabeledNum label="WIP" value={s.wip} color={s.wip > 0 ? tokens.warning : undefined} />
                    <LabeledNum label="Done" value={s.completed} color={tokens.success} />
                  </View>
                </View>
                <View style={[styles.stageBarTrack, { backgroundColor: tokens.surfaceSecondary }]}>
                  <View
                    style={[
                      styles.stageBarFill,
                      {
                        width: `${pct}%`,
                        backgroundColor: pct >= 90 ? tokens.success : tokens.signatureLime,
                      },
                    ]}
                  />
                </View>
              </View>
            );
          })}
        </AppCard>

        {/* 6. Bundles List */}
        <SectionLabel label={`Active Bundles (${jobBundles.length})`} />
        {jobBundles.map((b) => (
          <TouchableOpacity
            key={b.id}
            onPress={() => router.push(`/(app)/bundles/${b.id}`)}
            activeOpacity={0.8}
            style={{ marginBottom: spacing[2] }}
          >
            <AppCard padding={spacing[3.5]}>
              <View style={styles.bundleRow}>
                <View style={{ flex: 1 }}>
                  <AppText variant="code" mono bold style={{ color: tokens.textPrimary }}>
                    {b.bundleCode}
                  </AppText>
                  <AppText variant="caption" color="secondary" style={{ marginTop: 2 }}>
                    {b.color} · Size {b.size} · {b.quantity} pcs
                  </AppText>
                  <AppText variant="caption" color="secondary">
                    Current Station: {b.currentStage}
                  </AppText>
                </View>
                <StatusBadge
                  label={b.status.replace('-', ' ').toUpperCase()}
                  variant={bundleStatusBadge(b.status)}
                  size="sm"
                  dot
                />
              </View>
            </AppCard>
          </TouchableOpacity>
        ))}

        {/* 7. Primary Action: Full-Width Tactile Update Button */}
        <View style={{ marginTop: spacing[3], marginBottom: spacing[3], gap: spacing[2] }}>
          <AppButton
            title="Update Production Stage"
            variant="primary"
            size="lg"
            fullWidth
            onPress={() => router.push('/(app)/(tabs)/scan')}
          />
          <AppButton
            title={t('production:productionReplay', { defaultValue: 'Production Replay (Read-Only)' })}
            variant="outline"
            size="md"
            fullWidth
            onPress={() => router.push({ pathname: '/(app)/planning/replay', params: { jobId: job.id } } as never)}
          />
        </View>

        </>}

        {!isDemoMode && serverPermissions.includes('CAN_VIEW_EXECUTIVE_REPORTS') && <JobQueueCard jobId={job.id} />}
        {!isDemoMode && user?.role === 'factory-manager' && serverPermissions.includes('CAN_MANAGE_JOBS') && (
          <JobRouteSetupCard jobId={job.id} canConfigureClosing={serverPermissions.includes('CAN_CLOSE_JOB')} />
        )}
        {/* 8. Job Control Actions */}
        {(isDemoMode ? perms.canEditJob : serverPermissions.includes('CAN_MANAGE_JOBS')) && (
          <AppCard padding={spacing[4]} style={{ marginBottom: spacing[3] }}>
            <AppText variant="label" bold style={{ marginBottom: spacing[2], color: tokens.textPrimary }}>
              Manager Control Actions
            </AppText>
            <View style={styles.actionRow}>
              {job.status === 'active' && (
                <AppButton
                  title="Hold Job"
                  variant="outline"
                  style={{ flex: 1, marginRight: spacing[2] }}
                  onPress={() => setPendingAction('hold')}
                />
              )}
              {job.status === 'on-hold' && (
                <AppButton
                  title="Resume Job"
                  variant="secondary"
                  style={{ flex: 1, marginRight: spacing[2] }}
                  onPress={() => setPendingAction('resume')}
                />
              )}
              {(isDemoMode ? perms.canCloseJob && job.status !== 'closed'
                : serverPermissions.includes('CAN_CLOSE_JOB') && job.status === 'active') && (
                <AppButton
                  title={t('production:closeReconciledJob')}
                  variant="danger"
                  style={{ flex: 1 }}
                  onPress={() => setPendingAction('close')}
                />
              )}
            </View>
          </AppCard>
        )}
      </ScrollView>

      <ConfirmSheet
        visible={pendingAction !== null}
        title={pendingAction === 'hold' ? 'Hold Job' : pendingAction === 'resume' ? 'Resume Job' : 'Close Job'}
        message={
          pendingAction === 'hold'
            ? `Put ${job.jobCode} on hold? This will pause all production for this job.`
            : pendingAction === 'resume'
              ? `Resume ${job.jobCode}? Production will continue.`
              : `Close ${job.jobCode}? This action cannot be undone in production.`
        }
        confirmLabel={pendingAction === 'hold' ? 'Hold Job' : pendingAction === 'resume' ? 'Resume' : 'Close Job'}
        onConfirm={() => confirmAction(pendingAction)}
        onCancel={() => setPendingAction(null)}
        variant={pendingAction === 'close' ? 'danger' : 'default'}
      />
    </View>
  );
}

function DetailRow({ label, value, isLast = false, onDark = false }: { label: string; value: string; isLast?: boolean; onDark?: boolean }) {
  const { tokens } = useThemeStore();
  return (
    <View
      style={[
        styles.detailRow,
        !isLast && {
          borderBottomWidth: 1,
          borderBottomColor: onDark ? 'rgba(252, 251, 248, 0.12)' : tokens.border,
        },
      ]}
    >
      <AppText
        variant="caption"
        style={{ width: 100, color: onDark ? 'rgba(252, 251, 248, 0.68)' : tokens.textSecondary }}
      >
        {label}
      </AppText>
      <AppText
        variant="bodySmall"
        bold
        style={{ flex: 1, color: onDark ? '#FCFBF8' : tokens.textPrimary }}
      >
        {value}
      </AppText>
    </View>
  );
}

function SectionLabel({ label }: { label: string }) {
  return (
    <AppText
      variant="caption"
      color="secondary"
      uppercase
      bold
      style={{ letterSpacing: 0.8, marginBottom: spacing[2], marginTop: spacing[3] }}
    >
      {label}
    </AppText>
  );
}

function LabeledNum({ label, value, color }: { label: string; value: number; color?: string }) {
  const { tokens } = useThemeStore();
  return (
    <View style={{ alignItems: 'center', minWidth: 44 }}>
      <AppText variant="caption" color="secondary">{label}</AppText>
      <AppText variant="label" mono bold style={{ color: color ?? tokens.textPrimary }}>
        {value.toLocaleString()}
      </AppText>
    </View>
  );
}

const styles = StyleSheet.create({
  flex: { flex: 1 },
  scroll: { padding: spacing[4] },
  garmentHeaderRow: {
    flexDirection: 'row',
    alignItems: 'center',
    marginBottom: spacing[3],
  },
  garmentThumbnail: {
    width: 54,
    height: 54,
    borderRadius: radii.xl,
    alignItems: 'center',
    justifyContent: 'center',
  },
  balanceStrip: {
    flexDirection: 'row',
    borderRadius: radii.md,
    paddingVertical: spacing[2.5],
    paddingHorizontal: spacing[2],
    justifyContent: 'space-around',
    marginBottom: spacing[3],
  },
  balanceItem: {
    alignItems: 'center',
  },
  stripDivider: {
    width: 1,
    height: '100%',
  },
  attrList: {
    marginTop: spacing[1],
  },
  detailRow: {
    flexDirection: 'row',
    paddingVertical: spacing[2.5],
    alignItems: 'center',
  },
  stageRowWrap: {
    paddingVertical: spacing[2.5],
  },
  stageRow: {
    flexDirection: 'row',
    alignItems: 'center',
  },
  stageBarTrack: {
    height: 4,
    borderRadius: 2,
    overflow: 'hidden',
    marginTop: spacing[1.5],
  },
  stageBarFill: {
    height: '100%',
    borderRadius: 2,
  },
  bundleRow: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'flex-start',
  },
  actionRow: {
    flexDirection: 'row',
    marginTop: spacing[1],
  },
});
