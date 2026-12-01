import React, { useEffect, useMemo, useState } from 'react';
import {
  KeyboardAvoidingView,
  Platform,
  ScrollView,
  StyleSheet,
  TouchableOpacity,
  View,
} from 'react-native';
import { useLocalSearchParams, useRouter } from 'expo-router';
import * as Linking from 'expo-linking';
import { useTranslation } from 'react-i18next';
import {
  Briefcase,
  CheckCircle2,
  ClipboardCheck,
  Cog,
  Crown,
  Package,
  ShieldCheck,
  Truck,
  Users,
} from 'lucide-react-native';
import { UserRole } from '../../src/core/types';
import { AppButton } from '../../src/design-system/components/AppButton';
import { AppCard } from '../../src/design-system/components/AppCard';
import { AppHeader } from '../../src/design-system/components/AppHeader';
import { AppInput } from '../../src/design-system/components/AppInput';
import { AppText } from '../../src/design-system/components/AppText';
import { StatusBadge } from '../../src/design-system/components/StatusBadge';
import { radii } from '../../src/design-system/tokens/radii';
import { spacing } from '../../src/design-system/tokens/spacing';
import { RegisterResult, useAuthStore } from '../../src/store/authStore';
import { useThemeStore } from '../../src/store/themeStore';

interface ParsedInvitePreview {
  token: string;
  orgCode: string;
  factoryCode: string;
  factoryName?: string;
  employeeId: string;
  email: string;
}

const B64_CHARS = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';

function decodeBase64UrlUtf8(input: string): string | null {
  try {
    const base64 = input.replace(/-/g, '+').replace(/_/g, '/');
    const pad = base64.length % 4;
    const padded = pad ? base64 + '='.repeat(4 - pad) : base64;
    const bytes: number[] = [];
    for (let i = 0; i < padded.length; i += 4) {
      const c1 = B64_CHARS.indexOf(padded[i]);
      const c2 = B64_CHARS.indexOf(padded[i + 1]);
      const c3 = padded[i + 2] === '=' ? -1 : B64_CHARS.indexOf(padded[i + 2]);
      const c4 = padded[i + 3] === '=' ? -1 : B64_CHARS.indexOf(padded[i + 3]);
      if (c1 < 0 || c2 < 0) return null;
      bytes.push((c1 << 2) | (c2 >> 4));
      if (c3 >= 0) bytes.push(((c2 & 15) << 4) | (c3 >> 2));
      if (c4 >= 0) bytes.push(((c3 & 3) << 6) | c4);
    }
    if (typeof TextDecoder !== 'undefined') {
      return new TextDecoder().decode(new Uint8Array(bytes));
    }
    return decodeURIComponent(
      bytes.map((b) => `%${b.toString(16).padStart(2, '0')}`).join(''),
    );
  } catch {
    return null;
  }
}

type InviteParseResult =
  | { status: 'empty' }
  | { status: 'valid'; preview: ParsedInvitePreview }
  | { status: 'expired' }
  | { status: 'invalid' };

function parseInviteInput(rawInput: string): InviteParseResult {
  const trimmed = rawInput.trim();
  if (!trimmed) return { status: 'empty' };
  let token = trimmed;
  if (trimmed.includes('invite=')) {
    const match = trimmed.match(/[?&]invite=([^&\s]+)/);
    if (match?.[1]) {
      token = decodeURIComponent(match[1]);
    }
  }
  const parts = token.split('.');
  if (parts.length !== 2 || !parts[0] || !parts[1]) return { status: 'invalid' };
  const json = decodeBase64UrlUtf8(parts[0]);
  if (!json) return { status: 'invalid' };
  try {
    const parsed = JSON.parse(json);
    if (!parsed?.orgCode || !parsed?.factoryCode || !parsed?.employeeId || !parsed?.email) {
      return { status: 'invalid' };
    }
    if (Number.isInteger(parsed.exp) && parsed.exp < Math.floor(Date.now() / 1000)) {
      return { status: 'expired' };
    }
    return {
      status: 'valid',
      preview: {
        token,
        orgCode: String(parsed.orgCode).trim().toUpperCase(),
        factoryCode: String(parsed.factoryCode).trim().toUpperCase(),
        factoryName: parsed.factoryName ? String(parsed.factoryName) : undefined,
        employeeId: String(parsed.employeeId).trim().toUpperCase(),
        email: String(parsed.email).trim().toLowerCase(),
      },
    };
  } catch {
    return { status: 'invalid' };
  }
}

const INITIAL_ORG_CODE = (process.env.EXPO_PUBLIC_DEFAULT_ORG_CODE || '').trim().toUpperCase();
const INITIAL_FACTORY_CODE = (process.env.EXPO_PUBLIC_DEFAULT_FACTORY_CODE || '').trim().toUpperCase();
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

interface RoleConfig {
  role: UserRole;
  isManagement: boolean;
  icon: (color: string) => React.ReactNode;
  primaryOptionsLabelKey: 'machineTypeLabel' | 'lineOrSectionLabel' | 'qcGateLabel' | 'storeZoneLabel' | 'packingBayLabel' | 'managementScopeLabel';
  primaryOptions: string[];
  secondaryOptionsLabelKey: 'shiftLabel' | 'aqlStandardLabel';
  secondaryOptions: string[];
  defaultNotePlaceholder: string;
}

const ROLE_CONFIGS: RoleConfig[] = [
  {
    role: 'operator',
    isManagement: false,
    icon: (c) => <Cog size={18} color={c} strokeWidth={2} />,
    primaryOptionsLabelKey: 'machineTypeLabel',
    primaryOptions: ['Single Needle', 'Overlock', 'Flatlock', 'Cutting', 'Kaja / Ironing'],
    secondaryOptionsLabelKey: 'shiftLabel',
    secondaryOptions: ['Morning', 'General', 'Night'],
    defaultNotePlaceholder: 'e.g. Line 1 · Station 04',
  },
  {
    role: 'supervisor',
    isManagement: false,
    icon: (c) => <Users size={18} color={c} strokeWidth={2} />,
    primaryOptionsLabelKey: 'lineOrSectionLabel',
    primaryOptions: ['Line 1', 'Line 2', 'Line 3', 'Cutting Floor', 'Finishing'],
    secondaryOptionsLabelKey: 'shiftLabel',
    secondaryOptions: ['Morning', 'General', 'Night'],
    defaultNotePlaceholder: 'e.g. 25 Operators · Polo Line',
  },
  {
    role: 'qc-inspector',
    isManagement: false,
    icon: (c) => <ClipboardCheck size={18} color={c} strokeWidth={2} />,
    primaryOptionsLabelKey: 'qcGateLabel',
    primaryOptions: ['Inline QC', 'Endline QC', 'Measurement', 'Final AQL'],
    secondaryOptionsLabelKey: 'aqlStandardLabel',
    secondaryOptions: ['AQL 1.5', 'AQL 2.5', 'AQL 4.0'],
    defaultNotePlaceholder: 'e.g. Line 1 & 2 Endline Gate',
  },
  {
    role: 'store-dispatch',
    isManagement: false,
    icon: (c) => <Truck size={18} color={c} strokeWidth={2} />,
    primaryOptionsLabelKey: 'storeZoneLabel',
    primaryOptions: ['Raw Materials', 'Cut Stock', 'Finished Goods', 'Dispatch Bay'],
    secondaryOptionsLabelKey: 'shiftLabel',
    secondaryOptions: ['General', 'Morning', 'Night'],
    defaultNotePlaceholder: 'e.g. GRN & Gate Pass Desk',
  },
  {
    role: 'packing-staff',
    isManagement: false,
    icon: (c) => <Package size={18} color={c} strokeWidth={2} />,
    primaryOptionsLabelKey: 'packingBayLabel',
    primaryOptions: ['Packing Bay A', 'Packing Bay B', 'Export Bay', 'Store Handover'],
    secondaryOptionsLabelKey: 'shiftLabel',
    secondaryOptions: ['Morning', 'General', 'Night'],
    defaultNotePlaceholder: 'e.g. Carton Sealing & Labeling',
  },
  {
    role: 'factory-manager',
    isManagement: true,
    icon: (c) => <Briefcase size={18} color={c} strokeWidth={2} />,
    primaryOptionsLabelKey: 'managementScopeLabel',
    primaryOptions: ['Main Factory Unit', 'All Production Lines', 'Store & Dispatch'],
    secondaryOptionsLabelKey: 'shiftLabel',
    secondaryOptions: ['All Shifts', 'Day Shift', 'Night Shift'],
    defaultNotePlaceholder: 'e.g. Factory Operations Head',
  },
  {
    role: 'md',
    isManagement: true,
    icon: (c) => <Crown size={18} color={c} strokeWidth={2} />,
    primaryOptionsLabelKey: 'managementScopeLabel',
    primaryOptions: ['Multi-Factory Org', 'Executive Oversight'],
    secondaryOptionsLabelKey: 'shiftLabel',
    secondaryOptions: ['All Shifts'],
    defaultNotePlaceholder: 'e.g. Managing Director',
  },
];

export default function RegisterScreen() {
  const { tokens } = useThemeStore();
  const { register, resendVerification } = useAuthStore();
  const { t } = useTranslation(['auth', 'common']);
  const router = useRouter();
  const params = useLocalSearchParams<{ invite?: string }>();
  const incomingUrl = Linking.useURL();

  const [selectedRole, setSelectedRole] = useState<UserRole>('operator');
  const activeConfig = useMemo(
    () => ROLE_CONFIGS.find((item) => item.role === selectedRole) ?? ROLE_CONFIGS[0],
    [selectedRole],
  );

  const [primaryOpt, setPrimaryOpt] = useState(ROLE_CONFIGS[0].primaryOptions[0]);
  const [secondaryOpt, setSecondaryOpt] = useState(ROLE_CONFIGS[0].secondaryOptions[0]);
  const [roleNote, setRoleNote] = useState('');

  const [inviteInput, setInviteInput] = useState('');
  const [invitePreview, setInvitePreview] = useState<ParsedInvitePreview | null>(null);
  const [inviteError, setInviteError] = useState<string | null>(null);
  const [organizationCode, setOrganizationCode] = useState(INITIAL_ORG_CODE);
  const [factoryCode, setFactoryCode] = useState(INITIAL_FACTORY_CODE);
  const [employeeId, setEmployeeId] = useState('');
  const [name, setName] = useState('');
  const [email, setEmail] = useState('');
  const [phone, setPhone] = useState('');
  const [password, setPassword] = useState('');
  const [confirmPwd, setConfirmPwd] = useState('');
  const [loading, setLoading] = useState(false);
  const [resendLoading, setResendLoading] = useState(false);
  const [resendFeedback, setResendFeedback] = useState<{ text: string; isError?: boolean } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [submittedResult, setSubmittedResult] = useState<RegisterResult | null>(null);

  const applyInvite = (raw: string) => {
    setInviteInput(raw);
    const parsed = parseInviteInput(raw);
    if (parsed.status === 'valid') {
      setInvitePreview(parsed.preview);
      setInviteError(null);
      setOrganizationCode(parsed.preview.orgCode);
      setFactoryCode(parsed.preview.factoryCode);
      setEmployeeId(parsed.preview.employeeId);
      setEmail(parsed.preview.email);
      setError(null);
    } else if (parsed.status === 'expired') {
      setInvitePreview(null);
      setInviteError(t('auth:inviteExpiredError'));
    } else if (parsed.status === 'invalid') {
      setInvitePreview(null);
      setInviteError(t('auth:inviteInvalidError'));
    } else {
      setInvitePreview(null);
      setInviteError(null);
    }
  };

  useEffect(() => {
    if (typeof params.invite === 'string' && params.invite.trim()) {
      applyInvite(params.invite);
    }
  }, [params.invite]);

  useEffect(() => {
    if (incomingUrl && incomingUrl.includes('invite=')) {
      applyInvite(incomingUrl);
    }
  }, [incomingUrl]);

  const handleClearInvite = () => {
    setInviteInput('');
    setInvitePreview(null);
    setInviteError(null);
  };

  const handleSelectRole = (cfg: RoleConfig) => {
    setSelectedRole(cfg.role);
    setPrimaryOpt(cfg.primaryOptions[0]);
    setSecondaryOpt(cfg.secondaryOptions[0]);
    setRoleNote('');
    setError(null);
  };

  const buildDesignation = () => {
    const parts = [
      t(`common:roles.${selectedRole}`),
      primaryOpt,
      secondaryOpt,
      roleNote.trim(),
    ].filter(Boolean);
    return parts.join(' · ').slice(0, 120);
  };

  const handleRegister = async () => {
    if (loading) return;
    setError(null);

    const normalizedOrgCode = organizationCode.trim().toUpperCase();
    const normalizedFactoryCode = factoryCode.trim().toUpperCase();
    const normalizedEmployeeId = employeeId.trim().toUpperCase();
    const normalizedEmail = email.trim().toLowerCase();

    if (inviteInput.trim() && !invitePreview) {
      setError(inviteError || t('auth:inviteInvalidError'));
      return;
    }
    if (!invitePreview && (!normalizedOrgCode || !normalizedFactoryCode)) {
      setError(t('auth:missingOrgFactoryError'));
      return;
    }
    if (!normalizedEmployeeId || normalizedEmployeeId.length < 2 || !name.trim() || !normalizedEmail || password.length < 8) {
      setError(t('auth:fillAllRequiredFields'));
      return;
    }
    if (!EMAIL_RE.test(normalizedEmail)) {
      setError(t('auth:invalidEmailFormat'));
      return;
    }
    if (password !== confirmPwd) {
      setError(t('auth:passwordsDoNotMatch'));
      return;
    }
    setLoading(true);
    try {
      const requestedRole = activeConfig.isManagement
        ? undefined
        : (selectedRole as 'supervisor' | 'operator' | 'qc-inspector' | 'store-dispatch' | 'packing-staff');

      const res = await register({
        employeeId: normalizedEmployeeId,
        name: name.trim(),
        email: normalizedEmail,
        password,
        ...(invitePreview
          ? { enrollmentToken: invitePreview.token }
          : { organizationCode: normalizedOrgCode, factoryCode: normalizedFactoryCode }),
        phone: phone.trim() || undefined,
        designation: buildDesignation(),
        requestedRole,
      });
      setSubmittedResult(res);
      setResendFeedback(null);
    } catch (err: any) {
      if (err?.errorCode === 'ERR_ENROLLMENT_REQUIRED') {
        setError(t('auth:enrollmentRequiredError'));
      } else if (err?.errorCode === 'ERR_DUPLICATE_EMPLOYEE_ID') {
        setError(t('auth:duplicateEmployeeError'));
      } else if (err?.errorCode === 'ERR_RATE_LIMITED') {
        setError(t('auth:rateLimitedError'));
      } else {
        setError(err?.message || t('auth:registrationFailed'));
      }
    } finally {
      setLoading(false);
    }
  };

  const handleResendVerification = async () => {
    if (resendLoading) return;
    const normalizedEmail = email.trim().toLowerCase();
    if (!normalizedEmail) return;
    setResendLoading(true);
    setResendFeedback(null);
    try {
      await resendVerification(normalizedEmail);
      setResendFeedback({ text: t('auth:resendVerificationSuccess') });
    } catch (err: any) {
      setResendFeedback({
        text: err?.message || t('auth:resendVerificationFailed'),
        isError: true,
      });
    } finally {
      setResendLoading(false);
    }
  };

  return (
    <KeyboardAvoidingView style={{ flex: 1 }} behavior={Platform.OS === 'ios' ? 'padding' : undefined}>
      <View style={[styles.container, { backgroundColor: tokens.background }]}>
        <AppHeader title={t('register')} showBack />
        <ScrollView contentContainerStyle={styles.scroll} showsVerticalScrollIndicator={false}>
          {submittedResult ? (
            <AppCard padding={spacing[5]} style={{ borderColor: tokens.success }}>
              <View style={styles.successHeader}>
                <CheckCircle2 size={24} color={tokens.success} strokeWidth={2.2} />
                <AppText variant="h4" bold style={{ color: tokens.successText, flex: 1 }}>
                  {t('auth:registrationSubmittedTitle')}
                </AppText>
                <StatusBadge label={t('auth:pendingApprovalBadge')} variant="warning" size="sm" />
              </View>
              <AppText variant="body" color="secondary" style={{ marginTop: spacing[2] }}>
                {submittedResult.message}
              </AppText>
              <View
                style={[
                  styles.noticeBox,
                  {
                    backgroundColor: submittedResult.verificationEmailSent === false ? tokens.warningLight : tokens.infoLight,
                    borderColor: tokens.border,
                  },
                ]}
              >
                <AppText variant="caption" bold style={{ color: submittedResult.verificationEmailSent === false ? tokens.warningText : tokens.info }}>
                  {submittedResult.verificationEmailSent === false
                    ? (submittedResult.verificationWarning || t('auth:emailVerificationPendingNotice'))
                    : t('auth:emailVerificationSentNotice')}
                </AppText>
                <AppText variant="caption" color="secondary" style={{ marginTop: spacing[1.5] }}>
                  {t('auth:emailVerificationSteps')}
                </AppText>
              </View>
              <View style={[styles.summaryBox, { backgroundColor: tokens.surfaceSecondary, borderColor: tokens.border }]}>
                <AppText variant="caption" color="secondary">
                  {organizationCode.trim().toUpperCase()} · {factoryCode.trim().toUpperCase()}
                </AppText>
                <AppText variant="caption" color="secondary" style={{ marginTop: 2 }}>
                  {t('auth:selectedRoleLabel')}: {t(`common:roles.${selectedRole}`)}
                </AppText>
                <AppText variant="code" mono bold style={{ marginTop: 2 }}>
                  {(submittedResult.employeeId || employeeId.trim().toUpperCase())} · {buildDesignation()}
                </AppText>
                <AppText variant="caption" color="secondary" style={{ marginTop: 2 }}>
                  {email.trim().toLowerCase()}
                </AppText>
              </View>
              {resendFeedback && (
                <AppText
                  variant="caption"
                  bold
                  style={{
                    marginTop: spacing[3],
                    color: resendFeedback.isError ? tokens.danger : tokens.successText,
                  }}
                >
                  {resendFeedback.text}
                </AppText>
              )}
              <AppButton
                title={t('auth:resendVerificationButton')}
                variant="secondary"
                loading={resendLoading}
                style={{ marginTop: spacing[3] }}
                onPress={handleResendVerification}
              />
              <AppButton
                title={t('auth:backToLogin')}
                variant="outline"
                style={{ marginTop: spacing[2.5] }}
                onPress={() => router.back()}
              />
            </AppCard>
          ) : (
            <View style={{ gap: spacing[3.5] }}>
              {/* Step 1: 7-Role Selector */}
              <AppCard padding={spacing[4]}>
                <AppText variant="label" bold style={{ marginBottom: spacing[2.5] }}>
                  {t('auth:selectYourRole')}
                </AppText>
                <View style={styles.roleGrid}>
                  {ROLE_CONFIGS.map((cfg) => {
                    const active = cfg.role === selectedRole;
                    return (
                      <TouchableOpacity
                        key={cfg.role}
                        activeOpacity={0.85}
                        onPress={() => handleSelectRole(cfg)}
                        style={[
                          styles.roleTile,
                          {
                            backgroundColor: active ? tokens.brandLight : tokens.surfaceSecondary,
                            borderColor: active ? tokens.brand : tokens.border,
                          },
                        ]}
                      >
                        <View style={styles.roleTileTop}>
                          {cfg.icon(active ? tokens.brand : tokens.textSecondary)}
                          {cfg.isManagement && (
                            <ShieldCheck size={14} color={tokens.warningText} strokeWidth={2} />
                          )}
                        </View>
                        <AppText
                          variant="bodySmall"
                          bold={active}
                          style={{ color: active ? tokens.brand : tokens.textPrimary, marginTop: spacing[1] }}
                          numberOfLines={1}
                        >
                          {t(`common:roles.${cfg.role}`)}
                        </AppText>
                        <AppText variant="caption" color="secondary" numberOfLines={2} style={{ marginTop: 2 }}>
                          {t(`common:roleDescriptions.${cfg.role}`)}
                        </AppText>
                      </TouchableOpacity>
                    );
                  })}
                </View>

                {/* Governance Notice for selected role */}
                <View
                  style={[
                    styles.noticeBox,
                    {
                      backgroundColor: activeConfig.isManagement ? tokens.warningLight : tokens.infoLight,
                      borderColor: tokens.border,
                    },
                  ]}
                >
                  <StatusBadge
                    label={activeConfig.isManagement ? 'MD APPROVAL' : 'FM APPROVAL'}
                    variant={activeConfig.isManagement ? 'warning' : 'info'}
                    size="sm"
                  />
                  <AppText variant="caption" color="secondary" style={{ marginTop: spacing[1.5] }}>
                    {activeConfig.isManagement ? t('auth:managementApprovalNote') : t('auth:floorApprovalNote')}
                  </AppText>
                </View>
              </AppCard>

              {/* Step 2: Dynamic Role-Specific Onboarding Fields */}
              <AppCard padding={spacing[4]}>
                <AppText variant="label" bold style={{ marginBottom: spacing[2.5] }}>
                  {t('auth:roleSpecificDetails')}
                </AppText>

                <AppText variant="caption" color="secondary" style={{ marginBottom: spacing[1.5] }}>
                  {t(`auth:${activeConfig.primaryOptionsLabelKey}`)}
                </AppText>
                <View style={styles.chipRow}>
                  {activeConfig.primaryOptions.map((opt) => {
                    const selected = primaryOpt === opt;
                    return (
                      <TouchableOpacity
                        key={opt}
                        onPress={() => setPrimaryOpt(opt)}
                        style={[
                          styles.chip,
                          {
                            backgroundColor: selected ? tokens.brand : tokens.surfaceSecondary,
                            borderColor: selected ? tokens.brand : tokens.border,
                          },
                        ]}
                      >
                        <AppText
                          variant="caption"
                          bold={selected}
                          style={{ color: selected ? tokens.textInverse : tokens.textPrimary }}
                        >
                          {opt}
                        </AppText>
                      </TouchableOpacity>
                    );
                  })}
                </View>

                <AppText variant="caption" color="secondary" style={{ marginTop: spacing[3], marginBottom: spacing[1.5] }}>
                  {t(`auth:${activeConfig.secondaryOptionsLabelKey}`)}
                </AppText>
                <View style={styles.chipRow}>
                  {activeConfig.secondaryOptions.map((opt) => {
                    const selected = secondaryOpt === opt;
                    return (
                      <TouchableOpacity
                        key={opt}
                        onPress={() => setSecondaryOpt(opt)}
                        style={[
                          styles.chip,
                          {
                            backgroundColor: selected ? tokens.brand : tokens.surfaceSecondary,
                            borderColor: selected ? tokens.brand : tokens.border,
                          },
                        ]}
                      >
                        <AppText
                          variant="caption"
                          bold={selected}
                          style={{ color: selected ? tokens.textInverse : tokens.textPrimary }}
                        >
                          {opt}
                        </AppText>
                      </TouchableOpacity>
                    );
                  })}
                </View>

                <View style={{ marginTop: spacing[3] }}>
                  <AppInput
                    label={t('common:remarks')}
                    value={roleNote}
                    onChangeText={setRoleNote}
                    placeholder={activeConfig.defaultNotePlaceholder}
                  />
                </View>
              </AppCard>

              {/* Step 3: Employee Identity & Security */}
              <AppCard padding={spacing[4]}>
                <AppText variant="label" bold style={{ marginBottom: spacing[2] }}>
                  {t('auth:identityAndCredentials')}
                </AppText>
                <View style={[styles.noticeBox, { backgroundColor: tokens.surfaceSecondary, borderColor: tokens.border, marginTop: 0, marginBottom: spacing[3] }]}>
                  <AppText variant="caption" color="secondary">
                    {t('auth:rosterPrecheckHint')}
                  </AppText>
                </View>
                {error && (
                  <AppText variant="caption" color="danger" bold style={{ marginBottom: spacing[2] }}>
                    {error}
                  </AppText>
                )}
                <AppInput
                  label={t('auth:inviteLinkLabel')}
                  value={inviteInput}
                  onChangeText={applyInvite}
                  placeholder={t('auth:inviteLinkPlaceholder')}
                  autoCapitalize="none"
                  error={inviteError || undefined}
                />
                {invitePreview && (
                  <View style={[styles.noticeBox, { backgroundColor: tokens.infoLight, borderColor: tokens.border, marginTop: 0, marginBottom: spacing[3] }]}>
                    <AppText variant="caption" color="secondary">
                      {t('auth:inviteLoadedNotice')}
                    </AppText>
                    <TouchableOpacity
                      onPress={handleClearInvite}
                      style={{ marginTop: spacing[1.5], minHeight: 44, justifyContent: 'center' }}
                    >
                      <AppText variant="caption" color="brand" bold>
                        {t('auth:clearInvite')}
                      </AppText>
                    </TouchableOpacity>
                  </View>
                )}
                {!invitePreview && (
                  <AppText variant="caption" color="secondary" style={{ marginBottom: spacing[2] }}>
                    {t('auth:manualFallbackLabel')}
                  </AppText>
                )}
                <AppInput
                  label={t('auth:organizationCodeLabel')}
                  value={organizationCode}
                  onChangeText={(v) => setOrganizationCode(v.toUpperCase())}
                  placeholder="ORG-STITCH-DEMO"
                  autoCapitalize="characters"
                  editable={!invitePreview}
                />
                <AppInput
                  label={t('auth:factoryCodeLabel')}
                  value={factoryCode}
                  onChangeText={(v) => setFactoryCode(v.toUpperCase())}
                  placeholder="FAC-TPR-1"
                  autoCapitalize="characters"
                  editable={!invitePreview}
                />
                <AppInput
                  label={t('auth:employeeIdLabel')}
                  value={employeeId}
                  onChangeText={(v) => setEmployeeId(v.toUpperCase())}
                  placeholder="EMP-1042"
                  autoCapitalize="characters"
                  editable={!invitePreview}
                />
                <AppText variant="caption" color="secondary" style={{ marginTop: -spacing[1.5], marginBottom: spacing[2.5] }}>
                  {t('auth:employeeIdHint')}
                </AppText>
                <AppInput
                  label={t('fullName')}
                  value={name}
                  onChangeText={setName}
                  placeholder="Full name"
                />
                <AppInput
                  label={t('emailOrId')}
                  value={email}
                  onChangeText={setEmail}
                  placeholder="employee@stitchflow.com"
                  autoCapitalize="none"
                  keyboardType="email-address"
                  editable={!invitePreview}
                />
                <AppInput
                  label={t('auth:phoneLabel')}
                  value={phone}
                  onChangeText={setPhone}
                  placeholder="+91 98765 43210"
                  keyboardType="phone-pad"
                />
                <AppInput
                  label={t('password')}
                  value={password}
                  onChangeText={setPassword}
                  secureTextEntry
                  placeholder="••••••••"
                />
                <AppInput
                  label={t('confirmPassword')}
                  value={confirmPwd}
                  onChangeText={setConfirmPwd}
                  secureTextEntry
                  placeholder="••••••••"
                />
                <AppButton
                  title={t('registerButton')}
                  size="lg"
                  fullWidth
                  loading={loading}
                  style={{ marginTop: spacing[2] }}
                  onPress={handleRegister}
                />
              </AppCard>
            </View>
          )}

          <View style={styles.loginRow}>
            <AppText variant="body" color="secondary">{t('alreadyHaveAccount')} </AppText>
            <TouchableOpacity onPress={() => router.back()}>
              <AppText variant="body" color="brand" bold>{t('login')}</AppText>
            </TouchableOpacity>
          </View>
        </ScrollView>
      </View>
    </KeyboardAvoidingView>
  );
}

const styles = StyleSheet.create({
  container: { flex: 1 },
  scroll: { padding: spacing[4], flexGrow: 1, paddingBottom: spacing[8] },
  roleGrid: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: spacing[2],
  },
  roleTile: {
    flexGrow: 1,
    flexBasis: '47%',
    borderWidth: 1,
    borderRadius: radii.md,
    padding: spacing[3],
    minHeight: 88,
  },
  roleTileTop: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
  },
  noticeBox: {
    marginTop: spacing[3],
    borderWidth: 1,
    borderRadius: radii.md,
    padding: spacing[3],
    alignItems: 'flex-start',
  },
  chipRow: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: spacing[2],
  },
  chip: {
    borderWidth: 1,
    borderRadius: radii.full,
    paddingHorizontal: spacing[3],
    paddingVertical: spacing[1.5],
    minHeight: 36,
    justifyContent: 'center',
  },
  successHeader: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing[2],
  },
  summaryBox: {
    marginTop: spacing[3],
    borderWidth: 1,
    borderRadius: radii.md,
    padding: spacing[3],
  },
  loginRow: {
    flexDirection: 'row',
    justifyContent: 'center',
    marginTop: spacing[4],
  },
});
