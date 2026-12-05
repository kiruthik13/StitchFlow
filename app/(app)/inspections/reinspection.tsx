import React, { useEffect, useState } from 'react';
import { View, ScrollView, StyleSheet, TouchableOpacity } from 'react-native';
import { showActionFeedback, showSuccessWithShare } from '../../../src/store/actionFeedbackStore';
import { useRouter } from 'expo-router';
import { useTranslation } from 'react-i18next';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useThemeStore } from '../../../src/store/themeStore';
import { useAuthStore } from '../../../src/store/authStore';
import { ApiError, apiRequest } from '../../../src/services/api/apiClient';
import { invalidateOperationalFlow } from '../../../src/services/api/useFactoryUpdates';
import { AppHeader } from '../../../src/design-system/components/AppHeader';
import { AppText } from '../../../src/design-system/components/AppText';
import { AppCard } from '../../../src/design-system/components/AppCard';
import { AppButton } from '../../../src/design-system/components/AppButton';
import { EmptyState } from '../../../src/design-system/components/EmptyState';
import { QuantityStepper } from '../../../src/design-system/components/QuantityStepper';
import {
  StructuredRecordCard,
  SummaryStrip,
} from '../../../src/design-system/components/StructuredRecordCard';
import { spacing } from '../../../src/design-system/tokens/spacing';
import { formatQuantity } from '../../../src/utils/formatters';
import { validateReinspectionBalance } from '../../../src/utils/qcCalculations';

interface QualityBundle {
  id: string;
  bundleCode: string;
  jobCode: string;
  styleName?: string;
  passed: number;
  rework: number;
  reworked: number;
  held?: number;
  released: number;
  ready?: boolean;
  pendingStages?: string[];
}

function createUuidV4(): string {
  return 'xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx'.replace(/[xy]/g, (ch) => {
    const r = (Math.random() * 16) | 0;
    const v = ch === 'x' ? r : (r & 0x3) | 0x8;
    return v.toString(16);
  });
}

export default function ReinspectionScreen() {
  const { tokens } = useThemeStore();
  const router = useRouter();
  const insets = useSafeAreaInsets();
  const { t } = useTranslation(['quality', 'common', 'errors']);
  const { isDemoMode, user } = useAuthStore();
  const factoryId = user?.factoryId;
  const queryClient = useQueryClient();

  const [selectedLive, setSelectedLive] = useState<QualityBundle | null>(null);
  const bundlesQuery = useQuery({
    queryKey: ['reinspection-bundles', user?.id, factoryId],
    enabled: !isDemoMode && !!factoryId,
    queryFn: async () => {
      const all = await apiRequest<QualityBundle[]>(`/quality/bundles?factoryId=${encodeURIComponent(factoryId!)}`);
      return all
        .filter((b) => (b.reworked ?? 0) > 0 || (b.rework ?? 0) > 0 || (b.held ?? 0) > 0 || (b.passed ?? 0) > (b.released ?? 0))
        .sort((a, b) => (b.reworked + (b.held ?? 0)) - (a.reworked + (a.held ?? 0)));
    },
  });

  const reworkBundles = bundlesQuery.data ?? [];
  const activeLive =
    (selectedLive && reworkBundles.find((b) => b.id === selectedLive.id)) ??
    reworkBundles[0] ??
    null;

  const readyRework = isDemoMode ? 15 : Math.max(0, Number(activeLive?.reworked ?? 0));
  const readyHold = isDemoMode ? 5 : Math.max(0, Number(activeLive?.held ?? 0));
  const pendingOperatorRework = isDemoMode ? 0 : Math.max(0, Number(activeLive?.rework ?? 0) - readyRework);
  const previouslyPassed = isDemoMode ? 180 : Math.max(0, Number(activeLive?.passed ?? 0));
  const alreadyReleased = isDemoMode ? 180 : Math.max(0, Number(activeLive?.released ?? 0));
  const existingReleasable = Math.max(0, previouslyPassed - alreadyReleased);
  const routeNotReady = !isDemoMode && !!activeLive && activeLive.ready === false;

  const [fromReworkQty, setFromReworkQty] = useState(isDemoMode ? 15 : 0);
  const [fromHoldQty, setFromHoldQty] = useState(0);
  const [passedReworkQty, setPassedReworkQty] = useState(isDemoMode ? 15 : 0);
  const [scrapQty, setScrapQty] = useState(0);
  const [furtherReworkQty, setFurtherReworkQty] = useState(0);
  const [holdQty, setHoldQty] = useState(0);
  const [releaseQty, setReleaseQty] = useState(isDemoMode ? 15 : 0);
  const [reinspectRequestId, setReinspectRequestId] = useState(createUuidV4);
  const [releaseRequestId, setReleaseRequestId] = useState(createUuidV4);

  useEffect(() => {
    if (isDemoMode || !activeLive) return;
    const initRework = Math.max(0, Number(activeLive.reworked ?? 0));
    const initHold = Math.max(0, Number(activeLive.held ?? 0));
    const initReleasable = Math.max(0, Number(activeLive.passed ?? 0) - Number(activeLive.released ?? 0));
    const initInput = initRework + initHold;
    setFromReworkQty(initRework);
    setFromHoldQty(initHold);
    setPassedReworkQty(initInput);
    setScrapQty(0);
    setFurtherReworkQty(0);
    setHoldQty(0);
    setReleaseQty(initInput > 0 ? initInput : initReleasable);
    setReinspectRequestId(createUuidV4());
    setReleaseRequestId(createUuidV4());
  }, [isDemoMode, activeLive?.id, activeLive?.reworked, activeLive?.held, activeLive?.passed, activeLive?.released]);

  const selectedInputQty = fromReworkQty + fromHoldQty;
  const dispositionTotal = passedReworkQty + scrapQty + furtherReworkQty + holdQty;
  const maxReleasable = existingReleasable + passedReworkQty;
  const unallocated = selectedInputQty - dispositionTotal;

  const validation = validateReinspectionBalance({
    fromRework: fromReworkQty,
    fromHold: fromHoldQty,
    passed: passedReworkQty,
    rejected: scrapQty,
    rework: furtherReworkQty,
    held: holdQty,
    readyRework,
    readyHold,
    previouslyPassed,
    alreadyReleased,
    releaseQty,
  });

  const adjustSelectedSources = (nextFromRework: number, nextFromHold: number) => {
    const nextTotal = nextFromRework + nextFromHold;
    setFromReworkQty(nextFromRework);
    setFromHoldQty(nextFromHold);
    // Keep disposition sum conserved by adjusting passed/release cleanly when shrinking selection
    const currentNonPass = scrapQty + furtherReworkQty + holdQty;
    if (currentNonPass <= nextTotal) {
      const nextPass = nextTotal - currentNonPass;
      setPassedReworkQty(nextPass);
      setReleaseQty((prev) => Math.min(prev, existingReleasable + nextPass));
    } else {
      setPassedReworkQty(nextTotal);
      setScrapQty(0);
      setFurtherReworkQty(0);
      setHoldQty(0);
      setReleaseQty((prev) => Math.min(prev, existingReleasable + nextTotal));
    }
  };

  const adjustDisposition = (
    field: 'passed' | 'rejected' | 'rework' | 'held',
    nextVal: number,
  ) => {
    let p = passedReworkQty;
    let rj = scrapQty;
    let rw = furtherReworkQty;
    let h = holdQty;
    if (field === 'passed') p = nextVal;
    if (field === 'rejected') rj = nextVal;
    if (field === 'rework') rw = nextVal;
    if (field === 'held') h = nextVal;
    setPassedReworkQty(p);
    setScrapQty(rj);
    setFurtherReworkQty(rw);
    setHoldQty(h);
    const nextMaxRelease = existingReleasable + p;
    if (field === 'passed') {
      setReleaseQty(Math.min(nextMaxRelease, p > 0 ? p : existingReleasable));
    } else if (releaseQty > nextMaxRelease) {
      setReleaseQty(nextMaxRelease);
    }
  };

  const submitReinspection = useMutation({
    mutationFn: async () => {
      if (!activeLive) throw new Error('No bundle selected');
      if (!validation.isValid) {
        throw new Error(validation.error || 'Reinspection quantities are invalid');
      }
      if (selectedInputQty > 0) {
        await apiRequest('/quality/reinspections', {
          method: 'POST',
          body: JSON.stringify({
            bundleId: activeLive.id,
            requestId: reinspectRequestId,
            passed: passedReworkQty,
            rejected: scrapQty,
            rework: furtherReworkQty,
            held: holdQty,
            fromRework: fromReworkQty,
            fromHold: fromHoldQty,
            ...(scrapQty + furtherReworkQty + holdQty > 0
              ? { defectOccurrences: scrapQty + furtherReworkQty + holdQty }
              : {}),
          }),
        });
      }
      if (releaseQty > 0) {
        await apiRequest('/quality/releases', {
          method: 'POST',
          body: JSON.stringify({
            bundleId: activeLive.id,
            requestId: releaseRequestId,
            quantity: releaseQty,
          }),
        });
      }
    },
    onSuccess: () => {
      setReinspectRequestId(createUuidV4());
      setReleaseRequestId(createUuidV4());
      invalidateOperationalFlow(queryClient);
      const details = [
        { label: 'Bundle Code', value: activeLive?.bundleCode ?? '-' },
        { label: 'Passed Rework', value: passedReworkQty },
        { label: 'Further Rework', value: furtherReworkQty },
        { label: 'Held', value: holdQty },
        { label: 'Rejected / Scrap', value: scrapQty },
        { label: 'Released', value: releaseQty },
      ];
      showSuccessWithShare({
        title: t('quality:reinspection'),
        message: `${activeLive?.bundleCode ?? ''} reinspection saved.`,
        details,
        shareRecord: {
          title: t('quality:reinspection'),
          category: 'QC Reinspection',
          referenceId: activeLive?.bundleCode ?? 'REINSPECT',
          status: 'Completed',
          rows: details,
        },
        onClose: () => router.back(),
      });
    },
    onError: (err: Error) => {
      const isClientErr = err instanceof ApiError && err.statusCode >= 400 && err.statusCode < 500;
      showActionFeedback({
        tone: 'error',
        title: isClientErr ? t('errors:validationError') : t('errors:serverError'),
        message: err.message,
      });
    },
  });

  const handleReleaseRework = () => {
    if (!validation.isValid) {
      showActionFeedback({
        tone: 'warning',
        title: t('errors:validationError'),
        message: validation.error || 'Invalid quantities',
      });
      return;
    }
    if (isDemoMode) {
      const details = [
        { label: 'Passed Rework', value: passedReworkQty },
        { label: 'Further Rework', value: furtherReworkQty },
        { label: 'Held', value: holdQty },
        { label: 'Rejected', value: scrapQty },
        { label: 'Released', value: releaseQty },
      ];
      showSuccessWithShare({
        title: t('quality:reinspection'),
        message: `${passedReworkQty} passed · ${furtherReworkQty} rework · ${releaseQty} released`,
        details,
        shareRecord: {
          title: t('quality:reinspection'),
          category: 'QC Reinspection',
          referenceId: 'DEMO-REINSPECT',
          status: 'Completed',
          rows: details,
        },
        onClose: () => router.back(),
      });
      return;
    }
    submitReinspection.mutate();
  };

  return (
    <View style={[styles.flex, { backgroundColor: tokens.background }]}>
      <AppHeader
        title={t('quality:reinspection')}
        subtitle={isDemoMode ? 'BND-00523' : (activeLive?.bundleCode ?? '')}
        showBack
        onBack={() => router.back()}
        rightEl={
          !isDemoMode ? (
            <AppButton
              title={t('common:refresh')}
              size="sm"
              variant="outline"
              loading={bundlesQuery.isRefetching}
              onPress={() => void bundlesQuery.refetch()}
            />
          ) : undefined
        }
      />

      <ScrollView contentContainerStyle={[styles.scroll, { paddingBottom: insets.bottom + spacing[8], gap: spacing[3] }]}>
        {!isDemoMode && bundlesQuery.isLoading && <AppText>{t('common:loading')}</AppText>}

        {!isDemoMode && !bundlesQuery.isLoading && reworkBundles.length === 0 && (
          <EmptyState
            title={t('quality:noReworkPending', { defaultValue: 'No Rework or Held Items Pending' })}
            message={t('quality:noReworkPendingSub', { defaultValue: 'No bundles have rectified rework, held pieces, or unreleased passed pieces.' })}
          />
        )}

        {!isDemoMode && reworkBundles.length > 0 && (
          <>
            <SummaryStrip
              metrics={[
                { label: t('common:bundles'), value: reworkBundles.length, tone: 'brand' },
                {
                  label: t('quality:readyForReinspection', { defaultValue: 'Ready Rework' }),
                  value: formatQuantity(reworkBundles.reduce((s, b) => s + Number(b.reworked || 0), 0)),
                  tone: 'success',
                },
                {
                  label: t('quality:heldBalance', { defaultValue: 'Held' }),
                  value: formatQuantity(reworkBundles.reduce((s, b) => s + Number(b.held || 0), 0)),
                  tone: 'warning',
                },
                {
                  label: t('quality:withOperator', { defaultValue: 'With Operator' }),
                  value: formatQuantity(reworkBundles.reduce((s, b) => s + Math.max(0, Number(b.rework || 0) - Number(b.reworked || 0)), 0)),
                  tone: 'default',
                },
              ]}
            />
            <ScrollView horizontal showsHorizontalScrollIndicator={false}>
              <View style={{ flexDirection: 'row', gap: spacing[2] }}>
                {reworkBundles.map((b) => {
                  const chosen = activeLive?.id === b.id;
                  const readyCount = Number(b.reworked || 0) + Number(b.held || 0);
                  return (
                    <TouchableOpacity
                      key={b.id}
                      onPress={() => setSelectedLive(b)}
                      style={[
                        styles.chip,
                        {
                          backgroundColor: chosen ? tokens.brand : tokens.surface,
                          borderColor: chosen ? tokens.brand : tokens.border,
                        },
                      ]}
                    >
                      <AppText variant="label" mono bold style={{ color: chosen ? tokens.textInverse : tokens.textPrimary }}>
                        {b.bundleCode}
                      </AppText>
                      <AppText variant="caption" style={{ color: chosen ? tokens.textInverse : tokens.textSecondary }}>
                        {readyCount > 0 ? `${readyCount} ready` : `${Math.max(0, b.rework - b.reworked)} in rework`}
                      </AppText>
                    </TouchableOpacity>
                  );
                })}
              </View>
            </ScrollView>
          </>
        )}

        {(isDemoMode || activeLive) && (
          <>
            <StructuredRecordCard
              code={isDemoMode ? 'BND-00523' : activeLive?.bundleCode}
              title={isDemoMode ? t('quality:reinspection') : (activeLive?.styleName || activeLive?.jobCode || t('quality:reinspection'))}
              status={{
                label:
                  readyRework + readyHold > 0
                    ? 'READY FOR REINSPECTION'
                    : existingReleasable > 0
                    ? 'READY FOR RELEASE'
                    : 'AWAITING OPERATOR REWORK',
                variant: readyRework + readyHold > 0 || existingReleasable > 0 ? 'success' : 'warning',
                dot: true,
              }}
              fields={[
                { label: 'Ready Rework', value: formatQuantity(readyRework), mono: true, tone: 'success' },
                { label: 'Held Balance', value: formatQuantity(readyHold), mono: true, tone: readyHold > 0 ? 'warning' : 'default' },
                { label: 'Pending Operator', value: formatQuantity(pendingOperatorRework), mono: true, tone: pendingOperatorRework > 0 ? 'warning' : 'default' },
                { label: 'Unreleased Passed', value: formatQuantity(existingReleasable), mono: true, tone: existingReleasable > 0 ? 'brand' : 'default' },
              ]}
              highlight={
                routeNotReady
                  ? {
                      label: 'Production Route',
                      value: `Pending stages: ${activeLive?.pendingStages?.join(' → ') || 'Incomplete'}`,
                      tone: 'warning',
                    }
                  : readyRework === 0 && readyHold === 0 && pendingOperatorRework > 0
                  ? {
                      label: 'Operator Rectification Required',
                      value: `${pendingOperatorRework} pcs are still in rework with the operator.`,
                      tone: 'warning',
                    }
                  : undefined
              }
            />

            {(readyRework > 0 || readyHold > 0) && (
              <>
                <AppCard padding={spacing[4]}>
                  <AppText variant="label" bold style={{ marginBottom: spacing[2] }}>
                    {t('quality:selectReinspectionSource', { defaultValue: '1. Select Partial / Source Quantities' })}
                  </AppText>
                  <QuantityStepper
                    label={t('quality:fromRework', { defaultValue: 'From Rectified Rework' })}
                    value={fromReworkQty}
                    min={0}
                    max={readyRework}
                    step={1}
                    onChange={(val) => adjustSelectedSources(val, fromHoldQty)}
                  />
                  {readyHold > 0 && (
                    <View style={{ marginTop: spacing[3] }}>
                      <QuantityStepper
                        label={t('quality:fromHold', { defaultValue: 'From Held Stock' })}
                        value={fromHoldQty}
                        min={0}
                        max={readyHold}
                        step={1}
                        onChange={(val) => adjustSelectedSources(fromReworkQty, val)}
                      />
                    </View>
                  )}
                </AppCard>

                {selectedInputQty > 0 && (
                  <AppCard padding={spacing[4]}>
                    <View style={styles.rowBetween}>
                      <AppText variant="label" bold>
                        {t('quality:reinspectionDispositions', { defaultValue: '2. Reinspection Dispositions' })}
                      </AppText>
                      <AppText
                        variant="label"
                        mono
                        bold
                        style={{ color: unallocated === 0 ? tokens.success : tokens.danger }}
                      >
                        {`${dispositionTotal} / ${selectedInputQty}`}
                      </AppText>
                    </View>

                    <View style={{ marginTop: spacing[3] }}>
                      <QuantityStepper
                        label={t('quality:passedQty')}
                        value={passedReworkQty}
                        min={0}
                        max={selectedInputQty}
                        step={1}
                        onChange={(val) => adjustDisposition('passed', val)}
                      />
                    </View>
                    <View style={{ marginTop: spacing[3] }}>
                      <QuantityStepper
                        label={t('quality:returnToRework', { defaultValue: 'Return to Rework (Cycle)' })}
                        value={furtherReworkQty}
                        min={0}
                        max={selectedInputQty}
                        step={1}
                        onChange={(val) => adjustDisposition('rework', val)}
                      />
                    </View>
                    <View style={{ marginTop: spacing[3] }}>
                      <QuantityStepper
                        label={t('quality:keepHeld', { defaultValue: 'Place / Keep on Hold' })}
                        value={holdQty}
                        min={0}
                        max={selectedInputQty}
                        step={1}
                        onChange={(val) => adjustDisposition('held', val)}
                      />
                    </View>
                    <View style={{ marginTop: spacing[3] }}>
                      <QuantityStepper
                        label={t('quality:rejectedQty')}
                        value={scrapQty}
                        min={0}
                        max={selectedInputQty}
                        step={1}
                        onChange={(val) => adjustDisposition('rejected', val)}
                      />
                    </View>

                    {unallocated !== 0 && (
                      <AppText variant="caption" color="danger" style={{ marginTop: spacing[2] }}>
                        {unallocated > 0
                          ? `Assign remaining ${unallocated} selected piece(s) to balance (${dispositionTotal} / ${selectedInputQty}).`
                          : `Dispositions exceed selected pieces by ${Math.abs(unallocated)}.`}
                      </AppText>
                    )}
                  </AppCard>
                )}
              </>
            )}

            {maxReleasable > 0 && (
              <AppCard padding={spacing[4]}>
                <QuantityStepper
                  label={t('quality:controlledRelease', { defaultValue: `Controlled Release to Packing (max ${maxReleasable})` })}
                  value={Math.min(releaseQty, maxReleasable)}
                  min={0}
                  max={maxReleasable}
                  step={1}
                  onChange={setReleaseQty}
                />
              </AppCard>
            )}

            <AppButton
              title={
                releaseQty > 0
                  ? `${t('quality:releaseToPacking')} (${releaseQty})`
                  : t('common:confirm')
              }
              disabled={routeNotReady || !validation.isValid || submitReinspection.isPending}
              loading={submitReinspection.isPending}
              onPress={handleReleaseRework}
            />
          </>
        )}
      </ScrollView>
    </View>
  );
}

const styles = StyleSheet.create({
  flex: { flex: 1 },
  scroll: { padding: spacing[4] },
  rowBetween: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center' },
  chip: { paddingHorizontal: spacing[3], paddingVertical: spacing[2], borderRadius: 8, borderWidth: 1, minHeight: 44 },
});
