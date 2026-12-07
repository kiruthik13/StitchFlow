import React, { useEffect, useState } from 'react';
import { KeyboardAvoidingView, Platform, ScrollView, StyleSheet, View } from 'react-native';
import { useLocalSearchParams, useRouter } from 'expo-router';
import * as Linking from 'expo-linking';
import { useTranslation } from 'react-i18next';
import { CheckCircle2, KeyRound } from 'lucide-react-native';
import { AppButton } from '../../src/design-system/components/AppButton';
import { AppCard } from '../../src/design-system/components/AppCard';
import { AppHeader } from '../../src/design-system/components/AppHeader';
import { AppInput } from '../../src/design-system/components/AppInput';
import { AppText } from '../../src/design-system/components/AppText';
import { radii } from '../../src/design-system/tokens/radii';
import { spacing } from '../../src/design-system/tokens/spacing';
import { consumePendingRecoveryDeepLink, useAuthStore } from '../../src/store/authStore';
import { parseAuthDeepLink } from '../../src/services/auth/deepLinkHandler';
import { useThemeStore } from '../../src/store/themeStore';

function extractAccessToken(rawInput: string): string | null {
  const parsed = parseAuthDeepLink(rawInput);
  if (parsed.kind === 'password_setup') return parsed.accessToken;
  const trimmed = rawInput.trim();
  if (!trimmed) return null;
  if (!trimmed.includes('access_token=') && !trimmed.includes('token_hash=')) {
    return trimmed.length >= 16 && !/\s/.test(trimmed) ? trimmed : null;
  }
  const match = trimmed.match(/[#?&]access_token=([^&\s]+)/);
  return match?.[1] ? decodeURIComponent(match[1]) : null;
}

export default function ResetPasswordScreen() {
  const { tokens } = useThemeStore();
  const { completePasswordSetup, verifyEmailToken } = useAuthStore();
  const { t } = useTranslation(['auth', 'common']);
  const router = useRouter();
  const params = useLocalSearchParams<{ token_hash?: string; type?: string; error_code?: string }>();
  const incomingUrl = Linking.useURL();

  const [tokenInput, setTokenInput] = useState('');
  const [resolvedToken, setResolvedToken] = useState<string | null>(null);
  const [verifyingLink, setVerifyingLink] = useState(false);
  const [password, setPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [successMsg, setSuccessMsg] = useState<string | null>(null);

  const applyInput = (raw: string) => {
    setTokenInput(raw);
    const parsed = parseAuthDeepLink(raw);
    if (parsed.kind === 'error') {
      setResolvedToken(null);
      setError(parsed.errorDescription || t('auth:emailLinkExpiredError'));
      return;
    }
    if (parsed.kind === 'token_hash' && (parsed.otpType === 'invite' || parsed.otpType === 'recovery')) {
      setError(null);
      setVerifyingLink(true);
      void verifyEmailToken(parsed.tokenHash, parsed.otpType)
        .then((res) => {
          if (res.accessToken) {
            setResolvedToken(res.accessToken);
            setError(null);
          } else {
            setError(res.message || t('auth:missingRecoveryTokenError'));
          }
        })
        .catch((err: any) => {
          setResolvedToken(null);
          setError(err?.message || t('auth:emailLinkExpiredError'));
        })
        .finally(() => setVerifyingLink(false));
      return;
    }
    const extracted = extractAccessToken(raw);
    setResolvedToken(extracted);
    setError(null);
  };

  useEffect(() => {
    const queryCandidate =
      typeof params.token_hash === 'string' && params.token_hash.trim()
        ? `stitchflow://reset-password?token_hash=${encodeURIComponent(params.token_hash)}&type=${encodeURIComponent(
            typeof params.type === 'string' ? params.type : 'recovery',
          )}`
        : typeof params.error_code === 'string' && params.error_code.trim()
          ? `stitchflow://reset-password?error_code=${encodeURIComponent(params.error_code)}`
          : '';
    const candidate = consumePendingRecoveryDeepLink() || queryCandidate || incomingUrl || '';
    if (candidate) {
      applyInput(candidate);
    }
    return () => {
      setTokenInput('');
      setResolvedToken(null);
      setPassword('');
      setConfirmPassword('');
    };
  }, [incomingUrl, params.token_hash, params.type, params.error_code]);

  const handleSubmit = async () => {
    if (loading) return;
    setError(null);
    const token = resolvedToken || extractAccessToken(tokenInput);
    if (!token) {
      setError(t('auth:missingRecoveryTokenError'));
      return;
    }
    if (password.length < 8) {
      setError(t('auth:weakPasswordError'));
      return;
    }
    if (password !== confirmPassword) {
      setError(t('auth:passwordsDoNotMatch'));
      return;
    }

    setLoading(true);
    try {
      const res = await completePasswordSetup(token, password);
      setTokenInput('');
      setResolvedToken(null);
      setPassword('');
      setConfirmPassword('');
      setSuccessMsg(res.message);
    } catch (err: any) {
      setError(err?.message || t('auth:forgotPasswordFailed'));
    } finally {
      setLoading(false);
    }
  };

  return (
    <KeyboardAvoidingView style={{ flex: 1 }} behavior={Platform.OS === 'ios' ? 'padding' : undefined}>
      <View style={[styles.container, { backgroundColor: tokens.background }]}>
        <AppHeader title={t('auth:resetPasswordTitle')} showBack />
        <ScrollView contentContainerStyle={styles.scroll} showsVerticalScrollIndicator={false}>
          {successMsg ? (
            <AppCard padding={spacing[5]} style={{ borderColor: tokens.success }}>
              <View style={styles.headerRow}>
                <CheckCircle2 size={24} color={tokens.success} strokeWidth={2.2} />
                <AppText variant="h4" bold style={{ color: tokens.successText, flex: 1 }}>
                  {t('auth:passwordSetupSuccessTitle')}
                </AppText>
              </View>
              <AppText variant="body" color="secondary" style={{ marginTop: spacing[2.5] }}>
                {successMsg}
              </AppText>
              <AppButton
                title={t('auth:backToLogin')}
                size="lg"
                fullWidth
                style={{ marginTop: spacing[4] }}
                onPress={() => router.replace('/(auth)/login')}
              />
            </AppCard>
          ) : (
            <AppCard padding={spacing[4]}>
              <View style={styles.headerRow}>
                <KeyRound size={20} color={tokens.brand} strokeWidth={2.2} />
                <AppText variant="label" bold style={{ flex: 1 }}>
                  {t('auth:resetPasswordTitle')}
                </AppText>
              </View>
              <AppText variant="caption" color="secondary" style={{ marginTop: spacing[1.5], marginBottom: spacing[3] }}>
                {t('auth:resetPasswordSubtitle')}
              </AppText>

              {verifyingLink && (
                <View style={[styles.notice, { backgroundColor: tokens.infoLight, borderColor: tokens.border }]}>
                  <AppText variant="caption" bold style={{ color: tokens.info }}>
                    {t('common:loading', { defaultValue: 'Verifying secure link...' })}
                  </AppText>
                </View>
              )}

              {resolvedToken && !verifyingLink && (
                <View style={[styles.notice, { backgroundColor: tokens.infoLight, borderColor: tokens.border }]}>
                  <AppText variant="caption" bold style={{ color: tokens.info }}>
                    {t('auth:recoveryTokenDetected')}
                  </AppText>
                </View>
              )}

              {error && (
                <AppText variant="caption" color="danger" bold style={{ marginBottom: spacing[2] }}>
                  {error}
                </AppText>
              )}

              <AppInput
                label={t('auth:recoveryLinkOrTokenLabel')}
                value={tokenInput}
                onChangeText={applyInput}
                placeholder={t('auth:recoveryLinkPlaceholder')}
                autoCapitalize="none"
              />
              <AppInput
                label={t('auth:newPasswordLabel')}
                value={password}
                onChangeText={setPassword}
                secureTextEntry
                placeholder="••••••••"
              />
              <AppInput
                label={t('auth:confirmNewPasswordLabel')}
                value={confirmPassword}
                onChangeText={setConfirmPassword}
                secureTextEntry
                placeholder="••••••••"
              />
              <AppButton
                title={t('auth:saveNewPasswordButton')}
                size="lg"
                fullWidth
                loading={loading}
                style={{ marginTop: spacing[2] }}
                onPress={handleSubmit}
              />
            </AppCard>
          )}
        </ScrollView>
      </View>
    </KeyboardAvoidingView>
  );
}

const styles = StyleSheet.create({
  container: { flex: 1 },
  scroll: { padding: spacing[4], flexGrow: 1 },
  headerRow: { flexDirection: 'row', alignItems: 'center', gap: spacing[2] },
  notice: {
    borderWidth: 1,
    borderRadius: radii.md,
    padding: spacing[3],
    marginBottom: spacing[3],
  },
});
