import React, { useState } from 'react';
import { View, ScrollView, StyleSheet, KeyboardAvoidingView, Platform, TouchableOpacity } from 'react-native';
import { useRouter } from 'expo-router';
import { useTranslation } from 'react-i18next';
import { useThemeStore } from '../../src/store/themeStore';
import { useAuthStore } from '../../src/store/authStore';
import { AppHeader } from '../../src/design-system/components/AppHeader';
import { AppInput } from '../../src/design-system/components/AppInput';
import { AppButton } from '../../src/design-system/components/AppButton';
import { AppText } from '../../src/design-system/components/AppText';
import { spacing } from '../../src/design-system/tokens/spacing';

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

export default function ForgotPasswordScreen() {
  const { tokens } = useThemeStore();
  const { forgotPassword } = useAuthStore();
  const { t } = useTranslation(['auth', 'common']);
  const router = useRouter();
  const [email, setEmail] = useState('');
  const [sent, setSent] = useState(false);
  const [serverMsg, setServerMsg] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);

  const handleSubmit = async () => {
    const normalized = email.trim().toLowerCase();
    setError(null);
    if (!normalized) {
      setError(t('emailRequired'));
      return;
    }
    if (!EMAIL_RE.test(normalized)) {
      setError(t('invalidEmailFormat'));
      return;
    }
    setLoading(true);
    try {
      const res = await forgotPassword(normalized);
      setServerMsg(res?.message || t('resetPasswordSent'));
      setSent(true);
    } catch (err: any) {
      setError(err?.message || t('forgotPasswordFailed'));
    } finally {
      setLoading(false);
    }
  };

  return (
    <KeyboardAvoidingView style={{ flex: 1 }} behavior={Platform.OS === 'ios' ? 'padding' : undefined}>
      <View style={[styles.container, { backgroundColor: tokens.background }]}>
        <AppHeader title={t('forgotPassword')} showBack />
        <ScrollView contentContainerStyle={styles.scroll}>
          {!sent ? (
            <View style={[styles.card, { backgroundColor: tokens.surface, borderColor: tokens.border }]}>
              <AppText variant="body" color="secondary" style={{ marginBottom: spacing[4] }}>
                {t('enterEmailToReset')}
              </AppText>
              {error && (
                <AppText variant="caption" color="danger" bold style={{ marginBottom: spacing[2] }}>
                  {error}
                </AppText>
              )}
              <AppInput
                label={t('emailOrId')}
                value={email}
                onChangeText={setEmail}
                placeholder="employee@stitchflow.com"
                keyboardType="email-address"
                autoCapitalize="none"
              />
              <AppButton
                title={t('sendResetLink')}
                size="lg"
                fullWidth
                loading={loading}
                onPress={handleSubmit}
                style={{ marginTop: spacing[2] }}
              />
              <TouchableOpacity
                onPress={() => router.push('/(auth)/reset-password' as never)}
                style={styles.resetLinkBtn}
              >
                <AppText variant="caption" color="brand" bold>
                  {t('alreadyHaveResetLink')} {t('openResetPasswordScreen')}
                </AppText>
              </TouchableOpacity>
            </View>
          ) : (
            <View style={[styles.card, { backgroundColor: tokens.successLight, borderColor: tokens.success }]}>
              <AppText variant="h4" style={{ color: tokens.successText, marginBottom: spacing[2] }}>
                ✓ {t('common:done')}
              </AppText>
              <AppText variant="body" color="secondary">
                {serverMsg || t('resetPasswordSent')}
              </AppText>
              <AppButton
                title={t('openResetPasswordScreen')}
                size="md"
                variant="secondary"
                style={{ marginTop: spacing[4] }}
                onPress={() => router.push('/(auth)/reset-password' as never)}
              />
              <AppButton
                title={t('backToLogin')}
                size="md"
                variant="outline"
                style={{ marginTop: spacing[2] }}
                onPress={() => router.replace('/(auth)/login')}
              />
            </View>
          )}
        </ScrollView>
      </View>
    </KeyboardAvoidingView>
  );
}

const styles = StyleSheet.create({
  container: { flex: 1 },
  scroll: { padding: spacing[5], flexGrow: 1 },
  card: { borderWidth: 1, borderRadius: 12, padding: spacing[5] },
  resetLinkBtn: {
    marginTop: spacing[3],
    minHeight: 44,
    justifyContent: 'center',
    alignItems: 'center',
  },
});
