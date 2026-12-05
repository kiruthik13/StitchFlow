import React, { useState } from 'react';
import { Modal, StyleSheet, TouchableOpacity, View } from 'react-native';
import { useTranslation } from 'react-i18next';
import {
  AlertTriangle,
  CheckCircle2,
  FileSpreadsheet,
  FileText,
  Info,
  MessageSquare,
  ShieldAlert,
  X,
} from 'lucide-react-native';
import { useThemeStore } from '../../store/themeStore';
import { useActionFeedbackStore } from '../../store/actionFeedbackStore';
import { ProcessShareFormat, ProcessShareRecord, shareProcessRecord } from '../../utils/processShareService';
import { spacing } from '../tokens/spacing';
import { radii } from '../tokens/radii';
import { AppText } from './AppText';
import { AppButton } from './AppButton';

export function ActionFeedbackHost() {
  const { tokens } = useThemeStore();
  const { t } = useTranslation(['common', 'errors']);
  const { confirm, feedback, sharePicker, setConfirm, setFeedback, setSharePicker } = useActionFeedbackStore();
  const [confirmBusy, setConfirmBusy] = useState(false);
  const [sharingFormat, setSharingFormat] = useState<ProcessShareFormat | null>(null);
  const [shareError, setShareError] = useState<string | null>(null);

  const handleConfirmPress = async () => {
    if (!confirm || confirmBusy) return;
    setConfirmBusy(true);
    try {
      await confirm.onConfirm();
      setConfirm(null);
    } finally {
      setConfirmBusy(false);
    }
  };

  const handleCloseFeedback = () => {
    const cb = feedback?.onClose;
    setShareError(null);
    setFeedback(null);
    cb?.();
  };

  const handleShare = async (record: ProcessShareRecord, format: ProcessShareFormat) => {
    if (sharingFormat) return;
    setShareError(null);
    setSharingFormat(format);
    try {
      await shareProcessRecord(record, format);
    } catch (err) {
      setShareError(err instanceof Error ? err.message : t('errors:serverError'));
    } finally {
      setSharingFormat(null);
    }
  };

  const renderShareButtons = (record: ProcessShareRecord) => (
    <View style={[styles.shareBox, { backgroundColor: tokens.surfaceSecondary, borderColor: tokens.border }]}>
      <AppText variant="caption" bold color="secondary" style={{ marginBottom: spacing[2] }}>
        {t('common:shareFormatPrompt', { defaultValue: 'Share Process Record' })}
      </AppText>
      <View style={styles.shareRow}>
        <TouchableOpacity
          activeOpacity={0.8}
          disabled={sharingFormat !== null}
          onPress={() => void handleShare(record, 'pdf')}
          style={[
            styles.shareChip,
            {
              backgroundColor: tokens.brandLight,
              borderColor: tokens.brand,
              opacity: sharingFormat && sharingFormat !== 'pdf' ? 0.55 : 1,
            },
          ]}
        >
          <FileText size={16} color={tokens.brand} />
          <AppText variant="caption" bold style={{ color: tokens.brand, marginLeft: spacing[1] }}>
            {sharingFormat === 'pdf' ? '...' : 'PDF'}
          </AppText>
        </TouchableOpacity>

        <TouchableOpacity
          activeOpacity={0.8}
          disabled={sharingFormat !== null}
          onPress={() => void handleShare(record, 'excel')}
          style={[
            styles.shareChip,
            {
              backgroundColor: tokens.successLight,
              borderColor: tokens.success,
              opacity: sharingFormat && sharingFormat !== 'excel' ? 0.55 : 1,
            },
          ]}
        >
          <FileSpreadsheet size={16} color={tokens.success} />
          <AppText variant="caption" bold style={{ color: tokens.success, marginLeft: spacing[1] }}>
            {sharingFormat === 'excel' ? '...' : 'Excel'}
          </AppText>
        </TouchableOpacity>

        <TouchableOpacity
          activeOpacity={0.8}
          disabled={sharingFormat !== null}
          onPress={() => void handleShare(record, 'text')}
          style={[
            styles.shareChip,
            {
              backgroundColor: tokens.surface,
              borderColor: tokens.border,
              opacity: sharingFormat && sharingFormat !== 'text' ? 0.55 : 1,
            },
          ]}
        >
          <MessageSquare size={16} color={tokens.textPrimary} />
          <AppText variant="caption" bold style={{ color: tokens.textPrimary, marginLeft: spacing[1] }}>
            {sharingFormat === 'text' ? '...' : 'Text'}
          </AppText>
        </TouchableOpacity>
      </View>
      {shareError && (
        <AppText variant="caption" style={{ color: tokens.danger, marginTop: spacing[1.5] }}>
          {shareError}
        </AppText>
      )}
    </View>
  );

  const feedbackTone = feedback?.tone ?? 'info';
  const toneColor =
    feedbackTone === 'success'
      ? tokens.success
      : feedbackTone === 'error'
      ? tokens.danger
      : feedbackTone === 'warning'
      ? tokens.warning
      : tokens.brand;
  const toneBg =
    feedbackTone === 'success'
      ? tokens.successLight
      : feedbackTone === 'error'
      ? tokens.dangerLight
      : feedbackTone === 'warning'
      ? tokens.warningLight
      : tokens.brandLight;

  const FeedbackIcon =
    feedbackTone === 'success'
      ? CheckCircle2
      : feedbackTone === 'error'
      ? ShieldAlert
      : feedbackTone === 'warning'
      ? AlertTriangle
      : Info;

  return (
    <>
      {/* 1. Industrial Confirmation Sheet */}
      <Modal
        visible={Boolean(confirm)}
        transparent
        animationType="fade"
        onRequestClose={() => {
          if (!confirmBusy) setConfirm(null);
        }}
      >
        <View style={[styles.overlay, { backgroundColor: tokens.overlay }]}>
          <View style={[styles.sheet, { backgroundColor: tokens.surface, borderColor: tokens.border }]}>
            <View style={styles.sheetHeaderRow}>
              <View
                style={[
                  styles.iconBadge,
                  { backgroundColor: confirm?.variant === 'danger' ? tokens.dangerLight : tokens.brandLight },
                ]}
              >
                {confirm?.variant === 'danger' ? (
                  <AlertTriangle size={22} color={tokens.danger} />
                ) : (
                  <CheckCircle2 size={22} color={tokens.brand} />
                )}
              </View>
              <View style={{ flex: 1, marginLeft: spacing[3] }}>
                <AppText variant="h3" bold>
                  {confirm?.title}
                </AppText>
              </View>
              <TouchableOpacity
                activeOpacity={0.7}
                disabled={confirmBusy}
                onPress={() => setConfirm(null)}
                style={styles.closeBtn}
              >
                <X size={20} color={tokens.textSecondary} />
              </TouchableOpacity>
            </View>

            <AppText variant="body" color="secondary" style={{ marginTop: spacing[2.5], marginBottom: spacing[4] }}>
              {confirm?.message}
            </AppText>

            {confirm?.details && confirm.details.length > 0 && (
              <View style={[styles.detailsBox, { backgroundColor: tokens.surfaceSecondary, borderColor: tokens.border }]}>
                {confirm.details.map((row, idx) => (
                  <View
                    key={`${row.label}-${idx}`}
                    style={[
                      styles.detailRow,
                      idx < (confirm.details?.length ?? 0) - 1 && {
                        borderBottomWidth: 1,
                        borderBottomColor: tokens.border,
                      },
                    ]}
                  >
                    <AppText variant="caption" color="secondary">
                      {row.label}
                    </AppText>
                    <AppText variant="caption" bold style={{ color: tokens.textPrimary }}>
                      {String(row.value)}
                    </AppText>
                  </View>
                ))}
              </View>
            )}

            <View style={styles.btnRow}>
              <AppButton
                title={confirm?.cancelLabel || t('common:cancel', { defaultValue: 'Cancel' })}
                variant="secondary"
                disabled={confirmBusy}
                onPress={() => setConfirm(null)}
                style={{ flex: 1 }}
              />
              <AppButton
                title={confirm?.confirmLabel || t('common:confirm', { defaultValue: 'Confirm' })}
                variant={confirm?.variant === 'danger' ? 'danger' : 'primary'}
                loading={confirmBusy}
                onPress={() => void handleConfirmPress()}
                style={{ flex: 1 }}
              />
            </View>
          </View>
        </View>
      </Modal>

      {/* 2. Industrial Result / Success / Error Sheet with 3-Format Share */}
      <Modal
        visible={Boolean(feedback)}
        transparent
        animationType="fade"
        onRequestClose={handleCloseFeedback}
      >
        <View style={[styles.overlay, { backgroundColor: tokens.overlay }]}>
          <View style={[styles.sheet, { backgroundColor: tokens.surface, borderColor: tokens.border }]}>
            <View style={styles.sheetHeaderRow}>
              <View style={[styles.iconBadge, { backgroundColor: toneBg }]}>
                <FeedbackIcon size={22} color={toneColor} />
              </View>
              <View style={{ flex: 1, marginLeft: spacing[3] }}>
                <AppText variant="h3" bold>
                  {feedback?.title}
                </AppText>
              </View>
              <TouchableOpacity activeOpacity={0.7} onPress={handleCloseFeedback} style={styles.closeBtn}>
                <X size={20} color={tokens.textSecondary} />
              </TouchableOpacity>
            </View>

            <AppText variant="body" color="secondary" style={{ marginTop: spacing[2.5], marginBottom: spacing[3.5] }}>
              {feedback?.message}
            </AppText>

            {feedback?.details && feedback.details.length > 0 && (
              <View style={[styles.detailsBox, { backgroundColor: tokens.surfaceSecondary, borderColor: tokens.border }]}>
                {feedback.details.map((row, idx) => (
                  <View
                    key={`${row.label}-${idx}`}
                    style={[
                      styles.detailRow,
                      idx < (feedback.details?.length ?? 0) - 1 && {
                        borderBottomWidth: 1,
                        borderBottomColor: tokens.border,
                      },
                    ]}
                  >
                    <AppText variant="caption" color="secondary">
                      {row.label}
                    </AppText>
                    <AppText variant="caption" bold style={{ color: tokens.textPrimary }}>
                      {String(row.value)}
                    </AppText>
                  </View>
                ))}
              </View>
            )}

            {feedback?.shareRecord && renderShareButtons(feedback.shareRecord)}

            <View style={styles.btnRow}>
              {feedback?.secondaryAction && (
                <AppButton
                  title={feedback.secondaryAction.label}
                  variant="outline"
                  onPress={() => {
                    const fn = feedback.secondaryAction?.onPress;
                    setFeedback(null);
                    fn?.();
                  }}
                  style={{ flex: 1 }}
                />
              )}
              <AppButton
                title={feedback?.primaryLabel || t('common:ok', { defaultValue: 'Done' })}
                variant={feedbackTone === 'error' ? 'danger' : 'primary'}
                onPress={handleCloseFeedback}
                style={{ flex: 1 }}
              />
            </View>
          </View>
        </View>
      </Modal>

      {/* 3. Standalone 3-Format Share Picker Sheet */}
      <Modal
        visible={Boolean(sharePicker)}
        transparent
        animationType="fade"
        onRequestClose={() => {
          setShareError(null);
          setSharePicker(null);
        }}
      >
        <View style={[styles.overlay, { backgroundColor: tokens.overlay }]}>
          <View style={[styles.sheet, { backgroundColor: tokens.surface, borderColor: tokens.border }]}>
            <View style={styles.sheetHeaderRow}>
              <View style={[styles.iconBadge, { backgroundColor: tokens.brandLight }]}>
                <FileText size={22} color={tokens.brand} />
              </View>
              <View style={{ flex: 1, marginLeft: spacing[3] }}>
                <AppText variant="h3" bold>
                  {sharePicker?.title || 'Share Report'}
                </AppText>
                {sharePicker?.referenceId && (
                  <AppText variant="caption" color="secondary">
                    {sharePicker.referenceId}
                  </AppText>
                )}
              </View>
              <TouchableOpacity
                activeOpacity={0.7}
                onPress={() => {
                  setShareError(null);
                  setSharePicker(null);
                }}
                style={styles.closeBtn}
              >
                <X size={20} color={tokens.textSecondary} />
              </TouchableOpacity>
            </View>

            <View style={{ marginTop: spacing[4] }}>
              {sharePicker && renderShareButtons(sharePicker)}
            </View>

            <AppButton
              title={t('common:close', { defaultValue: 'Close' })}
              variant="secondary"
              onPress={() => {
                setShareError(null);
                setSharePicker(null);
              }}
            />
          </View>
        </View>
      </Modal>
    </>
  );
}

const styles = StyleSheet.create({
  overlay: {
    flex: 1,
    justifyContent: 'flex-end',
    alignItems: 'stretch',
  },
  sheet: {
    borderTopLeftRadius: radii['2xl'],
    borderTopRightRadius: radii['2xl'],
    borderTopWidth: 1,
    padding: spacing[5],
    paddingBottom: spacing[7],
  },
  sheetHeaderRow: {
    flexDirection: 'row',
    alignItems: 'center',
  },
  iconBadge: {
    width: 44,
    height: 44,
    borderRadius: 22,
    alignItems: 'center',
    justifyContent: 'center',
  },
  closeBtn: {
    width: 44,
    height: 44,
    alignItems: 'center',
    justifyContent: 'center',
  },
  detailsBox: {
    borderWidth: 1,
    borderRadius: radii.lg,
    paddingHorizontal: spacing[3.5],
    paddingVertical: spacing[1],
    marginBottom: spacing[4],
  },
  detailRow: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    paddingVertical: spacing[2],
    gap: spacing[3],
  },
  shareBox: {
    borderWidth: 1,
    borderRadius: radii.lg,
    padding: spacing[3],
    marginBottom: spacing[4],
  },
  shareRow: {
    flexDirection: 'row',
    gap: spacing[2],
  },
  shareChip: {
    flex: 1,
    minHeight: 44,
    borderWidth: 1,
    borderRadius: radii.md,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    paddingHorizontal: spacing[2],
  },
  btnRow: {
    flexDirection: 'row',
    gap: spacing[2.5],
  },
});
