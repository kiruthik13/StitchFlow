import React, { useEffect, useState } from 'react';
import {
  View,
  ScrollView,
  StyleSheet,
  TouchableOpacity,
  KeyboardAvoidingView,
  Platform,
} from 'react-native';
import { useLocalSearchParams, useRouter } from 'expo-router';
import * as Linking from 'expo-linking';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { useTranslation } from 'react-i18next';
import { useThemeStore } from '../../src/store/themeStore';
import { getRecentLogins, RecentLoginEntry, setPendingRecoveryDeepLink, useAuthStore, isDemoModeAvailable } from '../../src/store/authStore';
import { parseAuthDeepLink } from '../../src/services/auth/deepLinkHandler';
import { UserRole } from '../../src/core/types';
import { AppText } from '../../src/design-system/components/AppText';
import { AppButton } from '../../src/design-system/components/AppButton';
import { AppInput } from '../../src/design-system/components/AppInput';
import { AppCard } from '../../src/design-system/components/AppCard';
import { LanguageSwitcher } from '../../src/design-system/components/LanguageSwitcher';
import { StitchFlowLogo } from '../../src/design-system/components/branding/StitchFlowLogo';
import { StitchFlowWordmark } from '../../src/design-system/components/branding/StitchFlowWordmark';
import { spacing } from '../../src/design-system/tokens/spacing';
import { radii } from '../../src/design-system/tokens/radii';
import {
  Lock,
  Mail,
  Eye,
  EyeOff,
  Users,
  ChevronRight,
  Building2,
  Factory,
  UserCheck,
  Scissors,
  ShieldCheck,
  Warehouse,
  PackageCheck,
  AlertTriangle,
} from 'lucide-react-native';

const ROLE_ICONS: Record<UserRole, any> = {
  md: Building2,
  'factory-manager': Factory,
  supervisor: UserCheck,
  operator: Scissors,
  'qc-inspector': ShieldCheck,
  'store-dispatch': Warehouse,
  'packing-staff': PackageCheck,
};

const DEMO_ROLES: UserRole[] = [
  'md',
  'factory-manager',
  'supervisor',
  'operator',
  'qc-inspector',
  'store-dispatch',
  'packing-staff',
];

export default function LoginScreen() {
  const { tokens, mode } = useThemeStore();
  const { login, demoLogin, resendVerification, verifyEmailToken } = useAuthStore();
  const { t } = useTranslation(['auth', 'common']);
  const router = useRouter();
  const params = useLocalSearchParams<{
    verified?: string;
    token_hash?: string;
    type?: string;
    error?: string;
    error_code?: string;
    error_description?: string;
  }>();
  const incomingUrl = Linking.useURL();
  const insets = useSafeAreaInsets();
  const demoEnabled = isDemoModeAvailable();

  const [showDemo, setShowDemo] = useState(false);
  const [loading, setLoading] = useState(false);
  const [resendLoading, setResendLoading] = useState(false);
  const [showPassword, setShowPassword] = useState(false);
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [authError, setAuthError] = useState<string | null>(null);
  const [canResendVerification, setCanResendVerification] = useState(false);
  const [infoNotice, setInfoNotice] = useState<string | null>(null);
  const [recentLogins, setRecentLogins] = useState<RecentLoginEntry[]>([]);

  useEffect(() => {
    void getRecentLogins().then((items) => {
      setRecentLogins(items);
      if (items.length > 0 && !email) {
        setEmail(items[0].email);
      }
    });
  }, []);

  useEffect(() => {
    const queryErrorCode = typeof params.error_code === 'string' ? params.error_code : '';
    const queryError = typeof params.error === 'string' ? params.error : '';
    const queryTokenHash = typeof params.token_hash === 'string' ? params.token_hash : '';
    const queryType = typeof params.type === 'string' ? params.type : '';
    const rawUrl = incomingUrl || '';
    const parsed = parseAuthDeepLink(rawUrl);

    if (
      queryErrorCode === 'otp_expired' ||
      queryError === 'access_denied' ||
      parsed.kind === 'error'
    ) {
      setAuthError(t('auth:emailLinkExpiredError'));
      setCanResendVerification(true);
      setInfoNotice(null);
      return;
    }

    if (
      parsed.kind === 'password_setup' ||
      (parsed.kind === 'token_hash' && (parsed.otpType === 'invite' || parsed.otpType === 'recovery'))
    ) {
      setPendingRecoveryDeepLink(rawUrl);
      router.replace('/(auth)/reset-password' as never);
      return;
    }

    const tokenHash = queryTokenHash || (parsed.kind === 'token_hash' ? parsed.tokenHash : '');
    const otpType = (queryType || (parsed.kind === 'token_hash' ? parsed.otpType : '')) as 'signup' | 'email';
    if (tokenHash && (otpType === 'signup' || otpType === 'email')) {
      void verifyEmailToken(tokenHash, otpType)
        .then((res) => {
          setInfoNotice(res.message || t('auth:emailVerifiedSuccessNotice'));
          setAuthError(null);
          setCanResendVerification(false);
        })
        .catch((err: any) => {
          setAuthError(err?.message || t('auth:emailLinkExpiredError'));
          setCanResendVerification(true);
          setInfoNotice(null);
        });
      return;
    }

    if (params.verified === 'true' || parsed.kind === 'email_verified') {
      setInfoNotice(t('auth:emailVerifiedSuccessNotice'));
      setAuthError(null);
      setCanResendVerification(false);
    }
  }, [params.verified, params.token_hash, params.type, params.error, params.error_code, incomingUrl, t, router, verifyEmailToken]);

  const handleRealLogin = async () => {
    setAuthError(null);
    setInfoNotice(null);
    setCanResendVerification(false);
    if (!email.trim() || !password) {
      setAuthError(t('auth:enterCredentials'));
      return;
    }
    setLoading(true);
    try {
      await login(email, password);
      router.replace('/(app)/(tabs)');
    } catch (err: any) {
      setAuthError(err?.message || t('auth:loginFailed'));
      if (err?.errorCode === 'ERR_EMAIL_UNVERIFIED') {
        setCanResendVerification(true);
      }
    } finally {
      setLoading(false);
    }
  };

  const handleResendFromLogin = async () => {
    if (resendLoading) return;
    const trimmed = email.trim().toLowerCase();
    if (!trimmed) {
      setAuthError(t('auth:emailRequired'));
      return;
    }
    setResendLoading(true);
    setInfoNotice(null);
    try {
      await resendVerification(trimmed);
      setAuthError(null);
      setCanResendVerification(false);
      setInfoNotice(t('auth:resendVerificationSuccess'));
    } catch (err: any) {
      setAuthError(err?.message || t('auth:resendVerificationFailed'));
    } finally {
      setResendLoading(false);
    }
  };

  const handleDemoLogin = async (role: UserRole) => {
    setLoading(true);
    try {
      await demoLogin(role);
      router.replace('/(app)/(tabs)');
    } catch (err: any) {
      setAuthError(err?.message || t('auth:loginFailed'));
    } finally {
      setLoading(false);
    }
  };

  return (
    <KeyboardAvoidingView
      style={{ flex: 1 }}
      behavior={Platform.OS === 'ios' ? 'padding' : undefined}
    >
      <View style={[styles.container, { backgroundColor: tokens.background }]}>
        <ScrollView
          contentContainerStyle={[
            styles.scroll,
            { paddingTop: insets.top + spacing[4], paddingBottom: insets.bottom + spacing[6] },
          ]}
          showsVerticalScrollIndicator={false}
        >
          {/* Top Bar with Language Switcher */}
          <View style={styles.topBar}>
            <LanguageSwitcher compact />
          </View>

          {/* Brand Header */}
          <View style={styles.brandHeader}>
            <StitchFlowLogo variant="full" size={58} />
          </View>

          {/* Authentication Card */}
          <AppCard padding={spacing[5]} style={styles.authCard}>
            <AppText variant="h3" bold style={{ color: tokens.textPrimary, marginBottom: spacing[1] }}>
              {t('login')}
            </AppText>
            <AppText variant="bodySmall" color="secondary" style={{ marginBottom: spacing[4] }}>
              {t('roleSelectionHint')}
            </AppText>

            {recentLogins.length > 0 && (
              <ScrollView horizontal showsHorizontalScrollIndicator={false} style={{ marginBottom: spacing[3] }}>
                <View style={{ flexDirection: 'row', gap: spacing[2] }}>
                  {recentLogins.map((item) => {
                    const active = email.trim().toLowerCase() === item.email;
                    return (
                      <TouchableOpacity
                        key={item.email}
                        onPress={() => setEmail(item.email)}
                        activeOpacity={0.75}
                        style={{
                          paddingHorizontal: spacing[3],
                          paddingVertical: spacing[1.5],
                          borderRadius: radii.md,
                          borderWidth: 1,
                          borderColor: active ? tokens.brand : tokens.border,
                          backgroundColor: active ? tokens.brandLight : tokens.surfaceSecondary,
                        }}
                      >
                        <AppText variant="caption" bold style={{ color: active ? tokens.brand : tokens.textPrimary }}>
                          {t(`common:roles.${item.role}`)}
                        </AppText>
                        <AppText variant="caption" color="secondary">
                          {item.email}
                        </AppText>
                      </TouchableOpacity>
                    );
                  })}
                </View>
              </ScrollView>
            )}

            <AppInput
              label={t('emailOrId')}
              value={email}
              onChangeText={setEmail}
              placeholder="employee@stitchflow.com"
              autoCapitalize="none"
              keyboardType="email-address"
              leftIcon={<Mail size={18} color={tokens.textSecondary} strokeWidth={2} />}
            />

            <AppInput
              label={t('password')}
              value={password}
              onChangeText={setPassword}
              placeholder="••••••••"
              secureTextEntry={!showPassword}
              leftIcon={<Lock size={18} color={tokens.textSecondary} strokeWidth={2} />}
              rightIcon={
                <TouchableOpacity
                  onPress={() => setShowPassword(!showPassword)}
                  activeOpacity={0.7}
                  style={{ padding: 4 }}
                >
                  {showPassword ? (
                    <EyeOff size={18} color={tokens.textSecondary} strokeWidth={2} />
                  ) : (
                    <Eye size={18} color={tokens.textSecondary} strokeWidth={2} />
                  )}
                </TouchableOpacity>
              }
            />

            <TouchableOpacity
              style={styles.forgotBtn}
              activeOpacity={0.7}
              onPress={() => router.push('/(auth)/forgot-password')}
            >
              <AppText variant="label" bold style={{ color: mode === 'dark' ? tokens.signatureLime : tokens.brand }}>
                {t('forgotPassword')}
              </AppText>
            </TouchableOpacity>

            {infoNotice && (
              <View style={[styles.demoBadge, { backgroundColor: tokens.infoLight, marginBottom: spacing[3] }]}>
                <AppText variant="caption" bold style={{ color: tokens.info, flexShrink: 1 }}>
                  {infoNotice}
                </AppText>
              </View>
            )}

            {authError && (
              <View style={[styles.demoBadge, { backgroundColor: tokens.dangerLight, marginBottom: spacing[3] }]}>
                <AlertTriangle size={14} color={tokens.danger} strokeWidth={2.4} />
                <AppText variant="caption" bold style={{ color: tokens.danger, marginLeft: 6, flexShrink: 1 }}>
                  {authError}
                </AppText>
              </View>
            )}

            {canResendVerification && (
              <AppButton
                title={t('auth:resendVerificationButton')}
                variant="outline"
                size="md"
                fullWidth
                loading={resendLoading}
                onPress={handleResendFromLogin}
                style={{ marginBottom: spacing[3] }}
              />
            )}

            <AppButton
              title={t('loginButton')}
              variant="primary"
              size="lg"
              fullWidth
              loading={loading}
              onPress={handleRealLogin}
              style={{ marginBottom: demoEnabled ? spacing[3] : 0 }}
            />

            {demoEnabled && (
              <>
                {/* Divider */}
                <View style={[styles.divider, { borderTopColor: tokens.border }]}>
                  <AppText variant="caption" color="secondary">
                    {t('orContinueWith')}
                  </AppText>
                </View>

                {/* Demo Login Button */}
                <AppButton
                  title={t('demoLogin')}
                  variant="secondary"
                  size="lg"
                  fullWidth
                  leftIcon={<Users size={18} color={tokens.textPrimary} strokeWidth={2.2} />}
                  onPress={() => setShowDemo(!showDemo)}
                />
              </>
            )}
          </AppCard>

          {/* Demo Role Selector Modal / Container */}
          {demoEnabled && showDemo && (
            <View style={[styles.demoCard, { backgroundColor: tokens.surface, borderColor: mode === 'dark' ? tokens.signatureLime : tokens.brand }]}>
              <View style={[styles.demoBadge, { backgroundColor: tokens.warningLight }]}>
                <AlertTriangle size={14} color={tokens.warning} strokeWidth={2.4} />
                <AppText variant="caption" bold style={{ color: tokens.warning, marginLeft: 4, flexShrink: 1 }}>
                  {t('common:demoBadgeHint')}
                </AppText>
              </View>

              <AppText variant="h4" bold style={{ color: tokens.textPrimary, marginBottom: spacing[3] }}>
                {t('selectDemoRole')}
              </AppText>

              <View style={styles.roleList}>
                {DEMO_ROLES.map((role) => {
                  const IconComponent = ROLE_ICONS[role];
                  return (
                    <TouchableOpacity
                      key={role}
                      onPress={() => handleDemoLogin(role)}
                      disabled={loading}
                      activeOpacity={0.7}
                      style={[
                        styles.roleRow,
                        {
                          borderColor: tokens.border,
                          backgroundColor: tokens.surfaceSecondary,
                        },
                      ]}
                    >
                      <View style={[styles.roleIconWrap, { backgroundColor: tokens.brandLight }]}>
                        <IconComponent
                          size={18}
                          color={mode === 'dark' ? tokens.signatureLime : tokens.primaryDeep}
                          strokeWidth={2.2}
                        />
                      </View>
                      <View style={{ flex: 1, marginLeft: spacing[3] }}>
                        <AppText variant="label" bold style={{ color: tokens.textPrimary }}>
                          {t(`common:roles.${role}`)}
                        </AppText>
                        <AppText variant="caption" color="secondary" numberOfLines={1}>
                          {t(`common:roleDescriptions.${role}`)}
                        </AppText>
                      </View>
                      <ChevronRight size={18} color={tokens.textSecondary} strokeWidth={2.2} />
                    </TouchableOpacity>
                  );
                })}
              </View>
            </View>
          )}

          {/* Register Link */}
          <View style={styles.registerRow}>
            <AppText variant="bodySmall" color="secondary">
              {t('noAccount')}{' '}
            </AppText>
            <TouchableOpacity onPress={() => router.push('/(auth)/register')} activeOpacity={0.7}>
              <AppText variant="bodySmall" bold style={{ color: mode === 'dark' ? tokens.signatureLime : tokens.brand }}>
                {t('register')}
              </AppText>
            </TouchableOpacity>
          </View>
        </ScrollView>
      </View>
    </KeyboardAvoidingView>
  );
}

const styles = StyleSheet.create({
  container: { flex: 1 },
  scroll: { paddingHorizontal: spacing[5], flexGrow: 1 },
  topBar: {
    alignItems: 'flex-end',
    marginBottom: spacing[2],
  },
  brandHeader: {
    alignItems: 'center',
    marginBottom: spacing[5],
  },
  authCard: {
    marginBottom: spacing[4],
  },
  forgotBtn: {
    alignSelf: 'flex-end',
    marginBottom: spacing[3.5],
  },
  divider: {
    borderTopWidth: 1,
    alignItems: 'center',
    paddingTop: spacing[3],
    marginBottom: spacing[3],
  },
  demoCard: {
    borderWidth: 1.5,
    borderRadius: 14,
    padding: spacing[4],
    marginBottom: spacing[4],
  },
  demoBadge: {
    flexDirection: 'row',
    alignItems: 'center',
    paddingHorizontal: spacing[2.5],
    paddingVertical: spacing[1.5],
    borderRadius: 8,
    marginBottom: spacing[3],
  },
  roleList: {
    gap: spacing[2],
  },
  roleRow: {
    flexDirection: 'row',
    alignItems: 'center',
    padding: spacing[3],
    borderRadius: 10,
    borderWidth: 1,
  },
  roleIconWrap: {
    width: 36,
    height: 36,
    borderRadius: 8,
    alignItems: 'center',
    justifyContent: 'center',
  },
  registerRow: {
    flexDirection: 'row',
    justifyContent: 'center',
    marginTop: spacing[2],
    marginBottom: spacing[4],
  },
});
