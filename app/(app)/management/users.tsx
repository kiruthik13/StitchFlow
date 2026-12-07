import React, { useState } from 'react';
import { View, FlatList, StyleSheet, Alert, TouchableOpacity, ScrollView, Share } from 'react-native';
import { showConfirmSheet } from '../../../src/store/actionFeedbackStore';
import { useRouter } from 'expo-router';
import { useTranslation } from 'react-i18next';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { UserRole } from '../../../src/core/types';
import { useThemeStore } from '../../../src/store/themeStore';
import { useAuthStore } from '../../../src/store/authStore';
import { apiRequest } from '../../../src/services/api/apiClient';
import { getLocalizedApiError } from '../../../src/utils/errorTranslator';
import { AppHeader } from '../../../src/design-system/components/AppHeader';
import { AppText } from '../../../src/design-system/components/AppText';
import { AppCard } from '../../../src/design-system/components/AppCard';
import { AppButton } from '../../../src/design-system/components/AppButton';
import { AppInput } from '../../../src/design-system/components/AppInput';
import { FilterBar } from '../../../src/design-system/components/FilterBar';
import { SearchField } from '../../../src/design-system/components/SearchField';
import {
  DetailField,
  SectionHeader,
  StructuredRecordCard,
  SummaryStrip,
} from '../../../src/design-system/components/StructuredRecordCard';
import { radii } from '../../../src/design-system/tokens/radii';
import { spacing } from '../../../src/design-system/tokens/spacing';
import { formatDateTime } from '../../../src/utils/formatters';

const DEMO_USERS = [
  { id: 'usr-1', empId: 'EMP-0101', name: 'Arun Kumar', role: 'supervisor', line: 'Line 1', shift: 'Morning', status: 'Active' },
  { id: 'usr-2', empId: 'EMP-0205', name: 'Kavitha Selvam', role: 'operator', line: 'Line 1', shift: 'Morning', status: 'Active' },
  { id: 'usr-3', empId: 'EMP-0302', name: 'Meena Sundaram', role: 'qc-inspector', line: 'Endline QC', shift: 'Morning', status: 'Active' },
  { id: 'usr-4', empId: 'EMP-0410', name: 'Senthil Nathan', role: 'store-dispatch', line: 'Main Store', shift: 'General', status: 'Active' },
  { id: 'usr-5', empId: 'EMP-0504', name: 'Anitha Raj', role: 'packing-staff', line: 'Packing Bay', shift: 'Morning', status: 'Active' },
];

const FLOOR_ROLES: UserRole[] = ['operator', 'supervisor', 'qc-inspector', 'store-dispatch', 'packing-staff'];
const SUPERVISOR_ASSIGNABLE_ROLES: UserRole[] = ['operator', 'qc-inspector', 'store-dispatch', 'packing-staff'];
// Ordinary MDs may appoint Factory Managers and floor staff within their own portfolio, never peer MDs.
const ALL_ROLES: UserRole[] = ['factory-manager', ...FLOOR_ROLES];
const MULTI_FACTORY_ROLES = new Set<UserRole>(['factory-manager']);

interface AccountRequestItem {
  id: string;
  organizationId: string;
  organizationCode?: string | null;
  factoryId: string;
  factoryCode?: string | null;
  factoryName?: string | null;
  employeeId: string;
  fullName: string;
  email: string;
  phone?: string | null;
  designation?: string | null;
  requestedRole?: string | null;
  resolvedRole?: string | null;
  approvedRole?: string | null;
  status: string;
  lastProvisioningError?: string | null;
  setupEmailSent?: boolean;
  rejectionReason?: string | null;
  resubmissionAllowed?: boolean | null;
  createdAt?: string | null;
  approvedAt?: string | null;
  rejectedAt?: string | null;
  activatedAt?: string | null;
}

interface RosterItem {
  employeeId: string;
  email: string;
  factoryId: string;
  factoryCode?: string;
  factoryName: string;
  organizationCode?: string;
  organizationName?: string;
  isActive: boolean;
  profileId?: string | null;
  registeredName?: string | null;
  roleCode?: string | null;
  accountStatus?: string | null;
  registrationStatus?: string | null;
  inviteToken?: string | null;
  inviteUrl?: string | null;
}

interface UserAccount {
  id: string;
  employee_id: string;
  name: string;
  email: string;
  phone?: string | null;
  designation?: string | null;
  role_code: string;
  requested_role?: string | null;
  account_status: string;
  factory_id?: string | null;
  factory_name?: string | null;
  factory_ids?: string[];
  factory_names?: string[];
  line_name?: string | null;
  email_confirmed?: boolean | null;
  created_at?: string | null;
  approved_at?: string | null;
}

interface FactorySummary {
  id: string;
  code: string;
  name: string;
}

export default function UserManagementScreen() {
  const { tokens } = useThemeStore();
  const router = useRouter();
  const insets = useSafeAreaInsets();
  const { t } = useTranslation(['production', 'common', 'errors']);
  const { isDemoMode, user, serverPermissions } = useAuthStore();
  const [selectedFactoryId, setSelectedFactoryId] = useState<string | undefined>(user?.factoryId || undefined);
  const queryClient = useQueryClient();

  const canManageUsers =
    user?.role === 'md' ||
    user?.role === 'factory-manager' ||
    serverPermissions.includes('CAN_MANAGE_USERS');
  const canApproveRequests = canManageUsers;

  const [search, setSearch] = useState('');
  const [liveTab, setLiveTab] = useState<'requests' | 'users' | 'roster'>('requests');
  const [requestStatusFilter, setRequestStatusFilter] = useState<'PENDING_APPROVAL' | 'PROVISIONING_FAILED' | 'AWAITING_VERIFICATION' | 'ACTIVE' | 'REJECTED' | 'all'>('PENDING_APPROVAL');
  const [rejectingRequestId, setRejectingRequestId] = useState<string | null>(null);
  const [rejectReasonInput, setRejectReasonInput] = useState('');
  const [rejectResubmission, setRejectResubmission] = useState(true);
  const [rosterFilter, setRosterFilter] = useState<'all' | 'unregistered' | 'pending' | 'active' | 'inactive'>('all');
  const [empIdInput, setEmpIdInput] = useState('');
  const [emailInput, setEmailInput] = useState('');
  const [intendedRoleInput, setIntendedRoleInput] = useState<UserRole | undefined>(undefined);
  const [provisionError, setProvisionError] = useState<string | null>(null);
  const [provisionedResult, setProvisionedResult] = useState<RosterItem | null>(null);
  const [roleSelections, setRoleSelections] = useState<Record<string, UserRole>>({});
  const [factorySelections, setFactorySelections] = useState<Record<string, string[]>>({});
  const [showDirectInvite, setShowDirectInvite] = useState(false);
  const [inviteEmpId, setInviteEmpId] = useState('');
  const [inviteName, setInviteName] = useState('');
  const [inviteEmail, setInviteEmail] = useState('');
  const [inviteRole, setInviteRole] = useState<UserRole>('operator');
  const [auditRequestId, setAuditRequestId] = useState<string | null>(null);

  const assignableRoles =
    user?.role === 'md'
      ? ALL_ROLES
      : user?.role === 'factory-manager'
      ? FLOOR_ROLES
      : SUPERVISOR_ASSIGNABLE_ROLES;

  const factoriesQuery = useQuery({
    queryKey: ['management-factories', user?.id],
    enabled: !isDemoMode && canManageUsers,
    queryFn: () => apiRequest<FactorySummary[]>('/factories'),
  });

  const authorizedFactories = factoriesQuery.data ?? [];
  const factoryId = selectedFactoryId || user?.factoryId || authorizedFactories[0]?.id;
  const activeFactory = authorizedFactories.find((f) => f.id === factoryId);

  const requestsQuery = useQuery({
    queryKey: ['users-registration-requests', user?.id, requestStatusFilter, factoryId],
    enabled: !isDemoMode && canApproveRequests,
    queryFn: () => {
      const qs = new URLSearchParams();
      if (requestStatusFilter !== 'all') qs.set('status', requestStatusFilter);
      if (factoryId && user?.role === 'md') qs.set('factoryId', factoryId);
      const q = qs.toString();
      return apiRequest<{ items: AccountRequestItem[]; total: number }>(
        `/users/registration-requests${q ? `?${q}` : ''}`,
      );
    },
  });

  const rosterQuery = useQuery({
    queryKey: ['users-roster', user?.id, factoryId],
    enabled: !isDemoMode && canManageUsers,
    queryFn: () => apiRequest<RosterItem[]>(factoryId ? `/users/roster?factoryId=${encodeURIComponent(factoryId)}` : '/users/roster'),
  });

  const usersQuery = useQuery({
    queryKey: ['users-accounts', user?.id],
    enabled: !isDemoMode && canManageUsers,
    queryFn: () => apiRequest<UserAccount[]>('/users'),
  });

  const invalidateRegistrationData = () => {
    void queryClient.invalidateQueries({ queryKey: ['users-registration-requests', user?.id] });
    void queryClient.invalidateQueries({ queryKey: ['users-accounts', user?.id] });
    void queryClient.invalidateQueries({ queryKey: ['users-roster', user?.id, factoryId] });
  };

  const approveRegistrationRequest = useMutation({
    mutationFn: ({
      id,
      role,
      targetFactoryId,
      targetFactoryIds,
    }: {
      id: string;
      role?: UserRole;
      targetFactoryId?: string | null;
      targetFactoryIds?: string[];
    }) =>
      apiRequest(`/users/registration-requests/${id}/approve`, {
        method: 'POST',
        body: JSON.stringify({
          ...(role ? { role } : {}),
          ...(targetFactoryId ? { factoryId: targetFactoryId } : {}),
          ...(targetFactoryIds && targetFactoryIds.length > 0 ? { factoryIds: targetFactoryIds } : {}),
        }),
      }),
    onSuccess: invalidateRegistrationData,
    onError: (err: Error) => Alert.alert(t('errors:serverError'), getLocalizedApiError(err)),
  });

  const rejectRegistrationRequest = useMutation({
    mutationFn: ({ id, reason, resubmissionAllowed }: { id: string; reason: string; resubmissionAllowed: boolean }) =>
      apiRequest(`/users/registration-requests/${id}/reject`, {
        method: 'POST',
        body: JSON.stringify({ reason: reason.trim(), resubmissionAllowed }),
      }),
    onSuccess: () => {
      setRejectingRequestId(null);
      setRejectReasonInput('');
      setRejectResubmission(true);
      invalidateRegistrationData();
    },
    onError: (err: Error) => Alert.alert(t('errors:serverError'), getLocalizedApiError(err)),
  });

  const retryProvisioning = useMutation({
    mutationFn: (id: string) =>
      apiRequest(`/users/registration-requests/${id}/retry-provisioning`, { method: 'POST' }),
    onSuccess: invalidateRegistrationData,
    onError: (err: Error) => Alert.alert(t('errors:serverError'), getLocalizedApiError(err)),
  });

  const resendSetupEmail = useMutation({
    mutationFn: (id: string) =>
      apiRequest(`/users/registration-requests/${id}/resend-setup`, { method: 'POST' }),
    onSuccess: () => {
      Alert.alert(t('common:done'), t('production:resendSetupEmail'));
      invalidateRegistrationData();
    },
    onError: (err: Error) => Alert.alert(t('errors:serverError'), getLocalizedApiError(err)),
  });

  const revokeRequest = useMutation({
    mutationFn: (id: string) =>
      apiRequest(`/users/registration-requests/${id}/revoke`, {
        method: 'POST',
        body: JSON.stringify({ reason: 'Revoked by administrator' }),
      }),
    onSuccess: invalidateRegistrationData,
    onError: (err: Error) => Alert.alert(t('common:error'), getLocalizedApiError(err)),
  });

  const cancelRequest = useMutation({
    mutationFn: (id: string) =>
      apiRequest(`/users/registration-requests/${id}/cancel`, {
        method: 'POST',
        body: JSON.stringify({ reason: 'Cancelled by administrator' }),
      }),
    onSuccess: () => {
      invalidateRegistrationData();
      Alert.alert(t('common:done'), t('auth:requestCancelledSuccess'));
    },
    onError: (err: Error) => Alert.alert(t('common:error'), getLocalizedApiError(err)),
  });

  const closeAccount = useMutation({
    mutationFn: (id: string) =>
      apiRequest(`/users/${id}/close`, {
        method: 'POST',
        body: JSON.stringify({ reason: 'Authorized closure for email reuse' }),
      }),
    onSuccess: () => {
      invalidateRegistrationData();
      Alert.alert(t('common:done'), t('auth:accountClosedSuccess'));
    },
    onError: (err: Error) => Alert.alert(t('common:error'), getLocalizedApiError(err)),
  });

  const checkEligibility = useMutation({
    mutationFn: () => {
      const params = new URLSearchParams();
      if (inviteEmpId.trim()) params.set('employeeId', inviteEmpId.trim().toUpperCase());
      if (inviteEmail.trim()) params.set('email', inviteEmail.trim().toLowerCase());
      const targetFac = factoryId || authorizedFactories[0]?.id;
      if (targetFac) params.set('factoryId', targetFac);
      return apiRequest<{
        eligible: boolean;
        errorCode: string | null;
        conflictingScope: string;
        message: string;
      }>(`/users/reregistration-eligibility?${params.toString()}`);
    },
    onSuccess: (res) => {
      if (res.eligible) {
        Alert.alert(t('common:done'), t('auth:eligibleForInvite'));
      } else {
        const keyMap: Record<string, string> = {
          ERR_CROSS_PORTFOLIO_CONFLICT: 'errors:crossPortfolioConflict',
          ERR_DUPLICATE_REQUEST: 'errors:duplicateRequest',
          ERR_ACCOUNT_ALREADY_ACTIVE: 'errors:accountAlreadyActive',
          ERR_ACCOUNT_AWAITING_VERIFICATION: 'errors:accountAwaitingVerification',
          ERR_ACCOUNT_SUSPENDED: 'errors:accountSuspended',
          ERR_ACCOUNT_PROVISIONING_FAILED: 'errors:provisioningFailed',
        };
        Alert.alert(t('common:error'), res.errorCode && keyMap[res.errorCode] ? t(keyMap[res.errorCode]) : t('errors:conflictError'));
      }
    },
    onError: (err: Error) => Alert.alert(t('common:error'), getLocalizedApiError(err)),
  });

  const directInvite = useMutation({
    mutationFn: () =>
      apiRequest('/users/invite', {
        method: 'POST',
        body: JSON.stringify({
          employeeId: inviteEmpId.trim().toUpperCase(),
          fullName: inviteName.trim(),
          email: inviteEmail.trim().toLowerCase(),
          factoryId: factoryId || authorizedFactories[0]?.id,
          role: inviteRole,
        }),
      }),
    onSuccess: () => {
      setShowDirectInvite(false);
      setInviteEmpId('');
      setInviteName('');
      setInviteEmail('');
      invalidateRegistrationData();
      Alert.alert(t('common:done'), t('production:rosterProvisionSuccess'));
    },
    onError: (err: Error) => Alert.alert(t('common:error'), getLocalizedApiError(err)),
  });

  const revokeRosterInvite = useMutation({
    mutationFn: (inviteToken: string) =>
      apiRequest('/users/roster/revoke-invite', {
        method: 'POST',
        body: JSON.stringify({ inviteToken }),
      }),
    onSuccess: () => {
      Alert.alert(t('common:done'), t('common:success'));
      invalidateRegistrationData();
    },
    onError: (err: Error) => Alert.alert(t('errors:serverError'), getLocalizedApiError(err)),
  });

  const auditQuery = useQuery({
    queryKey: ['registration-request-audit', user?.id, auditRequestId],
    enabled: !isDemoMode && canApproveRequests && !!auditRequestId,
    queryFn: () =>
      apiRequest<{
        requestId: string;
        items: Array<{ id: string; action: string; actorName: string | null; actorRole: string | null; reason: string | null; createdAt: string }>;
      }>(`/users/registration-requests/${auditRequestId}/audit`),
  });

  const provision = useMutation({
    mutationFn: () => apiRequest<RosterItem>('/users/roster', {
      method: 'POST',
      body: JSON.stringify({
        employeeId: empIdInput.trim().toUpperCase(),
        email: emailInput.trim().toLowerCase(),
        factoryId,
        ...(intendedRoleInput ? { intendedRole: intendedRoleInput } : {}),
      }),
    }),
    onMutate: () => {
      setProvisionError(null);
      setProvisionedResult(null);
    },
    onSuccess: (created) => {
      setEmpIdInput('');
      setEmailInput('');
      setIntendedRoleInput(undefined);
      setProvisionError(null);
      setProvisionedResult(created);
      void queryClient.invalidateQueries({ queryKey: ['users-roster', user?.id, factoryId] });
    },
    onError: (err: Error) => {
      setProvisionedResult(null);
      const localizedErr = getLocalizedApiError(err);
      setProvisionError(localizedErr);
      Alert.alert(t('errors:serverError'), localizedErr);
    },
  });

  const toggleRoster = useMutation({
    mutationFn: ({ employeeId, isActive }: { employeeId: string; isActive: boolean }) =>
      apiRequest(`/users/roster/${encodeURIComponent(employeeId)}`, {
        method: 'PATCH',
        body: JSON.stringify({ isActive }),
      }),
    onSuccess: () => void queryClient.invalidateQueries({ queryKey: ['users-roster', user?.id, factoryId] }),
    onError: (err: Error) => Alert.alert(t('errors:serverError'), getLocalizedApiError(err)),
  });

  const approveAccount = useMutation({
    mutationFn: ({
      id,
      decision,
      role,
      targetFactoryId,
      targetFactoryIds,
    }: {
      id: string;
      decision: 'active' | 'rejected';
      role?: UserRole;
      targetFactoryId?: string | null;
      targetFactoryIds?: string[];
    }) =>
      apiRequest(`/users/${id}/approval`, {
        method: 'PATCH',
        body: JSON.stringify({
          decision,
          ...(role ? { role } : {}),
          ...(targetFactoryId ? { factoryId: targetFactoryId } : {}),
          ...(targetFactoryIds && targetFactoryIds.length > 0 ? { factoryIds: targetFactoryIds } : {}),
        }),
      }),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: ['users-accounts', user?.id] });
      void queryClient.invalidateQueries({ queryKey: ['users-roster', user?.id, factoryId] });
    },
    onError: (err: Error) => Alert.alert(t('errors:serverError'), getLocalizedApiError(err)),
  });

  const updateUserFactories = useMutation({
    mutationFn: ({ id, factoryIds, primaryFactoryId }: { id: string; factoryIds: string[]; primaryFactoryId?: string }) =>
      apiRequest(`/users/${id}/factories`, {
        method: 'PATCH',
        body: JSON.stringify({ factoryIds, ...(primaryFactoryId ? { primaryFactoryId } : {}) }),
      }),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: ['users-accounts', user?.id] });
      void queryClient.invalidateQueries({ queryKey: ['users-roster', user?.id, factoryId] });
    },
    onError: (err: Error) => Alert.alert(t('errors:serverError'), getLocalizedApiError(err)),
  });

  const handleShareInvite = async (item: RosterItem) => {
    const lines = [
      `StitchFlow Employee Onboarding`,
      ...(item.organizationCode ? [`Organization Code: ${item.organizationCode}`] : []),
      `Factory: ${item.factoryName}${item.factoryCode ? ` (${item.factoryCode})` : ''}`,
      `Employee ID: ${item.employeeId}`,
      `Email: ${item.email}`,
      ...(item.inviteUrl ? [`Invite Link: ${item.inviteUrl}`] : []),
    ];
    try {
      await Share.share({ message: lines.join('\n') });
    } catch {
      Alert.alert(item.employeeId, lines.join('\n'));
    }
  };

  const handleFreshInvite = async (employeeId: string) => {
    const refreshed = await rosterQuery.refetch();
    const updatedItem = refreshed.data?.find((item) => item.employeeId === employeeId);
    if (updatedItem) {
      await handleShareInvite(updatedItem);
    }
  };

  const updateAccountStatus = useMutation({
    mutationFn: ({ id, status }: { id: string; status: 'active' | 'suspended' }) =>
      apiRequest(`/users/${id}/status`, {
        method: 'PATCH',
        body: JSON.stringify({ status }),
      }),
    onSuccess: () => void queryClient.invalidateQueries({ queryKey: ['users-accounts', user?.id] }),
    onError: (err: Error) => Alert.alert(t('errors:serverError'), getLocalizedApiError(err)),
  });

  if (isDemoMode) {
    const filtered = DEMO_USERS.filter((u) =>
      u.name.toLowerCase().includes(search.toLowerCase()) ||
      u.empId.toLowerCase().includes(search.toLowerCase()) ||
      u.role.toLowerCase().includes(search.toLowerCase())
    );

    return (
      <View style={[styles.flex, { backgroundColor: tokens.background }]}>
        <AppHeader title={t('production:floorAccess')} subtitle={t('production:rosterProvisioning')} showBack onBack={() => router.back()} />
        <View style={{ padding: spacing[4], paddingBottom: spacing[2] }}>
          <SearchField value={search} onChangeText={setSearch} placeholder={t('common:search')} />
        </View>
        <FlatList
          data={filtered}
          keyExtractor={(item) => item.id}
          contentContainerStyle={[styles.scroll, { paddingBottom: insets.bottom + spacing[8] }]}
          ItemSeparatorComponent={() => <View style={{ height: spacing[2.5] }} />}
          renderItem={({ item }) => (
            <StructuredRecordCard
              code={item.empId}
              title={item.name}
              subtitle={t(`common:roles.${item.role}`)}
              status={{ label: item.status.toUpperCase(), variant: 'success', dot: true }}
              fields={[
                { label: t('common:line'), value: item.line },
                { label: t('common:shift'), value: item.shift },
              ]}
            >
              <AppButton
                title={t('common:edit')}
                size="sm"
                variant="outline"
                onPress={() => Alert.alert(item.name, t(`common:roles.${item.role}`))}
              />
            </StructuredRecordCard>
          )}
        />
      </View>
    );
  }

  const term = search.toLowerCase();
  const requestsList = requestsQuery.data?.items ?? [];
  const rosterList = rosterQuery.data ?? [];
  const usersList = usersQuery.data ?? [];

  const filteredRequests = requestsList.filter((r) =>
    r.fullName.toLowerCase().includes(term) ||
    r.employeeId.toLowerCase().includes(term) ||
    r.email.toLowerCase().includes(term) ||
    (r.resolvedRole ?? r.requestedRole ?? '').toLowerCase().includes(term)
  );

  const filteredRoster = rosterList.filter((r) => {
    const matchesTerm =
      r.employeeId.toLowerCase().includes(term) ||
      r.email.toLowerCase().includes(term) ||
      (r.registeredName ?? '').toLowerCase().includes(term) ||
      (r.factoryName ?? '').toLowerCase().includes(term);
    if (!matchesTerm) return false;
    if (rosterFilter === 'unregistered') return !r.profileId;
    if (rosterFilter === 'pending') return r.accountStatus === 'pending';
    if (rosterFilter === 'active') return r.isActive;
    if (rosterFilter === 'inactive') return !r.isActive;
    return true;
  });
  const filteredUsers = usersList.filter((u) =>
    u.name.toLowerCase().includes(term) ||
    u.employee_id.toLowerCase().includes(term) ||
    u.role_code.toLowerCase().includes(term) ||
    (u.designation ?? '').toLowerCase().includes(term)
  );

  const pendingCount = usersList.filter(u => u.account_status === 'pending').length;
  const activeCount = usersList.filter(u => u.account_status === 'active').length;
  const suspendedCount = usersList.filter(u => u.account_status === 'suspended').length;

  return (
    <View style={[styles.flex, { backgroundColor: tokens.background }]}>
      <AppHeader
        title={canManageUsers ? t('production:floorAccess') : t('production:registrationApprovals')}
        subtitle={
          liveTab === 'requests'
            ? t('production:registrationApprovals')
            : liveTab === 'roster'
            ? t('production:rosterProvisioning')
            : t('production:registeredUsers')
        }
        showBack
        onBack={() => router.back()}
      />
      <View style={{ padding: spacing[4], paddingBottom: spacing[2], gap: spacing[2] }}>
        <FilterBar
          options={[
            { key: 'requests', label: `${t('production:registrationRequestsTab')} (${requestsList.length})` },
            ...(canManageUsers
              ? [
                  { key: 'users', label: `${t('production:registeredUsers')} (${usersList.length})` },
                  { key: 'roster', label: `${t('production:rosterProvisioning')} (${rosterList.length})` },
                ]
              : []),
          ]}
          selected={liveTab}
          onSelect={(k) => setLiveTab(k as 'requests' | 'users' | 'roster')}
        />
        <SearchField value={search} onChangeText={setSearch} placeholder={t('common:search')} />
      </View>

      <ScrollView contentContainerStyle={[styles.scroll, { paddingBottom: insets.bottom + spacing[8] }]}>
        {liveTab === 'requests' ? (
          <View style={{ gap: spacing[3] }}>
            {canManageUsers && (user?.role === 'md' || user?.role === 'factory-manager') && factoryId && (
              <AppCard padding={spacing[3]}>
                <View style={{ flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center' }}>
                  <AppText variant="label" bold>
                    {t('production:directInviteEmployee', { defaultValue: 'Invite Employee (Email Setup)' })}
                  </AppText>
                  <AppButton
                    title={showDirectInvite ? t('common:cancel') : t('common:add', { defaultValue: 'Invite' })}
                    size="sm"
                    variant={showDirectInvite ? 'outline' : 'primary'}
                    onPress={() => setShowDirectInvite((v) => !v)}
                  />
                </View>
                {showDirectInvite && (
                  <View style={{ gap: spacing[2], marginTop: spacing[3] }}>
                    <AppInput
                      label={t('production:employeeIdLabel')}
                      value={inviteEmpId}
                      onChangeText={(v) => setInviteEmpId(v.toUpperCase())}
                      placeholder="EMP-1055"
                      autoCapitalize="characters"
                    />
                    <AppInput
                      label={t('common:name', { defaultValue: 'Full Name' })}
                      value={inviteName}
                      onChangeText={setInviteName}
                      placeholder="Employee Name"
                    />
                    <AppInput
                      label={t('production:emailLabel')}
                      value={inviteEmail}
                      onChangeText={setInviteEmail}
                      placeholder="employee@factory.com"
                      autoCapitalize="none"
                      keyboardType="email-address"
                    />
                    <View style={styles.roleChipRow}>
                      {assignableRoles.map((rOpt) => {
                        const selected = inviteRole === rOpt;
                        return (
                          <TouchableOpacity
                            key={rOpt}
                            onPress={() => setInviteRole(rOpt)}
                            style={[
                              styles.roleChip,
                              {
                                minHeight: 44,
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
                              {t(`common:roles.${rOpt}`)}
                            </AppText>
                          </TouchableOpacity>
                        );
                      })}
                    </View>
                    <View style={{ flexDirection: 'row', gap: spacing[2] }}>
                      <View style={{ flex: 1 }}>
                        <AppButton
                          title={t('auth:checkEligibility')}
                          variant="outline"
                          loading={checkEligibility.isPending}
                          disabled={checkEligibility.isPending || (!inviteEmpId.trim() && !inviteEmail.trim())}
                          onPress={() => checkEligibility.mutate()}
                        />
                      </View>
                      <View style={{ flex: 1 }}>
                        <AppButton
                          title={t('production:sendInviteEmail')}
                          loading={directInvite.isPending}
                          disabled={directInvite.isPending || !inviteEmpId.trim() || !inviteName.trim() || !inviteEmail.trim()}
                          onPress={() => directInvite.mutate()}
                        />
                      </View>
                    </View>
                  </View>
                )}
              </AppCard>
            )}
            <FilterBar
              options={[
                { key: 'PENDING_APPROVAL', label: t('common:pending') },
                { key: 'PROVISIONING_FAILED', label: 'Failed' },
                { key: 'AWAITING_VERIFICATION', label: 'Awaiting Setup' },
                { key: 'ACTIVE', label: t('common:active') },
                { key: 'REJECTED', label: t('common:rejected') },
                { key: 'all', label: t('production:filterAll') },
              ]}
              selected={requestStatusFilter}
              onSelect={(k) => setRequestStatusFilter(k as typeof requestStatusFilter)}
            />
            {requestsQuery.isLoading && <AppText>{t('common:loading')}</AppText>}
            {requestsQuery.isError && (
              <AppCard padding={spacing[3]}>
                <AppText variant="caption" color="danger" bold>
                  {(requestsQuery.error as Error)?.message || t('errors:serverError')}
                </AppText>
              </AppCard>
            )}
            <SectionHeader title={t('production:registrationApprovals')} count={filteredRequests.length} />
            {filteredRequests.map((req) => {
              const targetDefaultRole = (
                assignableRoles.includes((req.approvedRole ?? req.resolvedRole ?? req.requestedRole) as UserRole)
                  ? (req.approvedRole ?? req.resolvedRole ?? req.requestedRole)
                  : assignableRoles[assignableRoles.length - 1]
              ) as UserRole;
              const chosenRole = roleSelections[req.id] ?? targetDefaultRole;
              const chosenFactories = factorySelections[req.id] ?? [req.factoryId];
              const isActionable = req.status === 'PENDING_APPROVAL';
              const reqStatusVariant =
                req.status === 'ACTIVE'
                  ? ('success' as const)
                  : req.status === 'REJECTED' || req.status === 'PROVISIONING_FAILED' || req.status === 'EXPIRED'
                  ? ('danger' as const)
                  : ('warning' as const);
              const reqFields: DetailField[] = [
                { label: t('production:emailLabel'), value: req.email, fullWidth: true },
                {
                  label: t('common:factory'),
                  value: req.factoryCode ? `${req.factoryName ?? ''} (${req.factoryCode})` : (req.factoryName ?? req.factoryId),
                },
                {
                  label: t('common:role'),
                  value: req.approvedRole ?? req.resolvedRole ?? req.requestedRole ?? '—',
                  tone: 'brand',
                },
              ];
              if (req.phone) reqFields.push({ label: t('production:phoneLabel'), value: req.phone, mono: true });
              if (req.rejectionReason) reqFields.push({ label: t('common:remarks'), value: req.rejectionReason, fullWidth: true });
              if (req.lastProvisioningError) reqFields.push({ label: t('errors:serverError'), value: req.lastProvisioningError, fullWidth: true });

              return (
                <StructuredRecordCard
                  key={req.id}
                  code={req.employeeId}
                  title={req.fullName}
                  subtitle={req.designation || undefined}
                  status={{ label: req.status, variant: reqStatusVariant, dot: true }}
                  fields={reqFields}
                >
                  {isActionable && (
                    <View style={{ gap: spacing[2] }}>
                      <AppText variant="caption" color="secondary" bold>{t('common:role')}</AppText>
                      <View style={styles.roleChipRow}>
                        {assignableRoles.map((roleOpt) => {
                          const selected = chosenRole === roleOpt;
                          return (
                            <TouchableOpacity
                              key={roleOpt}
                              onPress={() => setRoleSelections((prev) => ({ ...prev, [req.id]: roleOpt }))}
                              style={[
                                styles.roleChip,
                                {
                                  minHeight: 44,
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
                                {t(`common:roles.${roleOpt}`)}
                              </AppText>
                            </TouchableOpacity>
                          );
                        })}
                      </View>
                      {user?.role === 'md' && authorizedFactories.length > 1 && chosenRole === 'factory-manager' && (
                        <View style={styles.roleChipRow}>
                          {authorizedFactories.map((fac) => {
                            const selected = chosenFactories.includes(fac.id);
                            return (
                              <TouchableOpacity
                                key={fac.id}
                                onPress={() =>
                                  setFactorySelections((prev) => {
                                    const cur = prev[req.id] ?? [req.factoryId];
                                    const exists = cur.includes(fac.id);
                                    if (exists && cur.length <= 1) return prev;
                                    return {
                                      ...prev,
                                      [req.id]: exists ? cur.filter((x) => x !== fac.id) : [...cur, fac.id],
                                    };
                                  })
                                }
                                style={[
                                  styles.roleChip,
                                  {
                                    minHeight: 44,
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
                                  {fac.code}
                                </AppText>
                              </TouchableOpacity>
                            );
                          })}
                        </View>
                      )}
                      {rejectingRequestId === req.id ? (
                        <View style={{ gap: spacing[2] }}>
                          <AppInput
                            label={t('production:rejectionReasonLabel')}
                            value={rejectReasonInput}
                            onChangeText={setRejectReasonInput}
                            placeholder={t('production:rejectionReasonPlaceholder')}
                          />
                          <TouchableOpacity
                            onPress={() => setRejectResubmission((v) => !v)}
                            style={{ minHeight: 44, justifyContent: 'center' }}
                          >
                            <AppText variant="caption" bold style={{ color: tokens.brand }}>
                              {rejectResubmission ? '☑' : '☐'} {t('production:allowResubmission')}
                            </AppText>
                          </TouchableOpacity>
                          <View style={{ flexDirection: 'row', gap: spacing[2] }}>
                            <View style={{ flex: 1 }}>
                              <AppButton
                                title={t('production:confirmRejectTitle')}
                                size="sm"
                                variant="danger"
                                loading={rejectRegistrationRequest.isPending}
                                disabled={rejectRegistrationRequest.isPending || rejectReasonInput.trim().length < 3}
                                onPress={() =>
                                  rejectRegistrationRequest.mutate({
                                    id: req.id,
                                    reason: rejectReasonInput,
                                    resubmissionAllowed: rejectResubmission,
                                  })
                                }
                              />
                            </View>
                            <View style={{ flex: 1 }}>
                              <AppButton
                                title={t('common:cancel')}
                                size="sm"
                                variant="outline"
                                onPress={() => {
                                  setRejectingRequestId(null);
                                  setRejectReasonInput('');
                                }}
                              />
                            </View>
                          </View>
                        </View>
                      ) : (
                        <View style={{ flexDirection: 'row', gap: spacing[2] }}>
                          <View style={{ flex: 1 }}>
                            <AppButton
                              title={t('production:approveUser')}
                              size="sm"
                              loading={approveRegistrationRequest.isPending}
                              disabled={approveRegistrationRequest.isPending}
                              onPress={() =>
                                approveRegistrationRequest.mutate({
                                  id: req.id,
                                  role: chosenRole,
                                  targetFactoryId: chosenFactories[0] ?? req.factoryId,
                                  targetFactoryIds: chosenRole === 'factory-manager' ? chosenFactories : [req.factoryId],
                                })
                              }
                            />
                          </View>
                          <View style={{ flex: 1 }}>
                            <AppButton
                              title={t('common:reject')}
                              size="sm"
                              variant="outline"
                              disabled={approveRegistrationRequest.isPending}
                              onPress={() => {
                                setRejectingRequestId(req.id);
                                setRejectReasonInput('');
                                setRejectResubmission(true);
                              }}
                            />
                          </View>
                          <View style={{ flex: 1 }}>
                            <AppButton
                              title={t('auth:cancelPendingRequest')}
                              size="sm"
                              variant="outline"
                              disabled={cancelRequest.isPending}
                              onPress={() =>
                                showConfirmSheet({
                                  title: t('auth:cancelRequestConfirmTitle'),
                                  message: t('auth:cancelRequestConfirmMsg'),
                                  confirmLabel: t('auth:cancelPendingRequest'),
                                  cancelLabel: t('common:cancel'),
                                  onConfirm: () => cancelRequest.mutate(req.id),
                                })
                              }
                            />
                          </View>
                        </View>
                      )}
                    </View>
                  )}
                  {req.status === 'PROVISIONING_FAILED' && (
                    <View style={{ flexDirection: 'row', gap: spacing[2] }}>
                      <View style={{ flex: 1 }}>
                        <AppButton
                          title={t('production:retryProvisioning')}
                          size="sm"
                          loading={retryProvisioning.isPending}
                          onPress={() => retryProvisioning.mutate(req.id)}
                        />
                      </View>
                      <View style={{ flex: 1 }}>
                        <AppButton
                          title={t('common:revoke', { defaultValue: 'Revoke' })}
                          size="sm"
                          variant="outline"
                          disabled={revokeRequest.isPending}
                          onPress={() => revokeRequest.mutate(req.id)}
                        />
                      </View>
                    </View>
                  )}
                  {req.status === 'AWAITING_VERIFICATION' && (
                    <View style={{ flexDirection: 'row', gap: spacing[2] }}>
                      <View style={{ flex: 1 }}>
                        <AppButton
                          title={t('production:resendSetupEmail')}
                          size="sm"
                          variant="secondary"
                          loading={resendSetupEmail.isPending}
                          onPress={() => resendSetupEmail.mutate(req.id)}
                        />
                      </View>
                      <View style={{ flex: 1 }}>
                        <AppButton
                          title={t('common:revoke', { defaultValue: 'Revoke' })}
                          size="sm"
                          variant="outline"
                          disabled={revokeRequest.isPending}
                          onPress={() =>
                            showConfirmSheet({
                              title: t('common:revoke', { defaultValue: 'Revoke Invitation' }),
                              message: `Revoke pending invitation for ${req.employeeId}?`,
                              variant: 'danger',
                              confirmLabel: t('common:revoke', { defaultValue: 'Revoke' }),
                              cancelLabel: t('common:cancel'),
                              onConfirm: () => revokeRequest.mutate(req.id),
                            })
                          }
                        />
                      </View>
                    </View>
                  )}
                  <AppButton
                    title={auditRequestId === req.id ? t('common:close') : t('production:auditHistory', { defaultValue: 'Audit History' })}
                    size="sm"
                    variant="outline"
                    style={{ marginTop: spacing[1] }}
                    onPress={() => setAuditRequestId(auditRequestId === req.id ? null : req.id)}
                  />
                  {auditRequestId === req.id && (
                    <View style={{ marginTop: spacing[2], gap: spacing[1] }}>
                      {auditQuery.isLoading && <AppText variant="caption">{t('common:loading')}</AppText>}
                      {(auditQuery.data?.items ?? []).map((entry) => (
                        <AppText key={entry.id} variant="caption" color="secondary">
                          {entry.action} · {entry.actorName ?? 'System'} ({entry.actorRole ?? '-'}) · {formatDateTime(entry.createdAt)}
                          {entry.reason ? ` — ${entry.reason}` : ''}
                        </AppText>
                      ))}
                    </View>
                  )}
                </StructuredRecordCard>
              );
            })}
          </View>
        ) : liveTab === 'roster' ? (
          <View style={{ gap: spacing[3] }}>
            <SummaryStrip
              metrics={[
                { label: t('production:rosterProvisioning'), value: rosterList.length, tone: 'brand' },
                { label: t('common:active'), value: rosterList.filter(r => r.isActive).length, tone: 'success' },
                { label: t('production:registeredUsers'), value: rosterList.filter(r => !!r.profileId).length, tone: 'default' },
              ]}
            />
            {authorizedFactories.length > 1 && (
              <View style={styles.roleChipRow}>
                {authorizedFactories.map((f) => {
                  const selected = f.id === factoryId;
                  return (
                    <TouchableOpacity
                      key={f.id}
                      onPress={() => setSelectedFactoryId(f.id)}
                      style={[
                        styles.roleChip,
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
                        {f.name} ({f.code})
                      </AppText>
                    </TouchableOpacity>
                  );
                })}
              </View>
            )}
            <FilterBar
              options={[
                { key: 'all', label: t('production:filterAll') },
                { key: 'unregistered', label: t('production:filterNotRegistered') },
                { key: 'pending', label: t('common:pending') },
                { key: 'active', label: t('common:active') },
                { key: 'inactive', label: t('production:inactiveMaster') },
              ]}
              selected={rosterFilter}
              onSelect={(k) => setRosterFilter(k as 'all' | 'unregistered' | 'pending' | 'active' | 'inactive')}
            />
            {factoryId && (
              <AppCard padding={spacing[4]}>
                <AppText variant="h4" bold style={{ marginBottom: spacing[1] }}>{t('production:provisionEmployee')}</AppText>
                {activeFactory && (
                  <AppText variant="caption" color="secondary" style={{ marginBottom: spacing[2] }}>
                    {t('common:factory')}: {activeFactory.name} ({activeFactory.code})
                  </AppText>
                )}
                <AppInput label={t('production:employeeIdLabel')} value={empIdInput} onChangeText={(v) => setEmpIdInput(v.toUpperCase())} placeholder="EMP-0102" autoCapitalize="characters" />
                <AppInput label={t('production:emailLabel')} value={emailInput} onChangeText={setEmailInput} placeholder="worker@factory.com" autoCapitalize="none" keyboardType="email-address" />
                <AppText variant="caption" color="secondary" bold style={{ marginBottom: spacing[1] }}>
                  {t('production:intendedRoleOptional')}
                </AppText>
                <View style={[styles.roleChipRow, { marginBottom: spacing[2.5] }]}>
                  {ALL_ROLES.map((rOpt) => {
                    const selected = intendedRoleInput === rOpt;
                    return (
                      <TouchableOpacity
                        key={rOpt}
                        onPress={() => setIntendedRoleInput(selected ? undefined : rOpt)}
                        style={[
                          styles.roleChip,
                          {
                            minHeight: 44,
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
                          {t(`common:roles.${rOpt}`)}
                        </AppText>
                      </TouchableOpacity>
                    );
                  })}
                </View>
                {provisionError && (
                  <AppText variant="caption" color="danger" bold style={{ marginBottom: spacing[2] }}>
                    {provisionError}
                  </AppText>
                )}
                <AppButton
                  title={t('production:provisionEmployee')}
                  loading={provision.isPending}
                  disabled={provision.isPending || !empIdInput.trim() || !emailInput.trim() || !factoryId}
                  onPress={() => provision.mutate()}
                />
                {provisionedResult && (
                  <View
                    style={{
                      marginTop: spacing[3],
                      padding: spacing[3],
                      borderRadius: radii.md,
                      borderWidth: 1,
                      borderColor: tokens.success,
                      backgroundColor: tokens.surfaceSecondary,
                      gap: spacing[1.5],
                    }}
                  >
                    <AppText variant="caption" bold style={{ color: tokens.successText }}>
                      {t('production:rosterProvisionSuccess')}
                    </AppText>
                    <AppText variant="codeSmall" mono>
                      {provisionedResult.organizationCode ?? 'ORG'} · {provisionedResult.factoryName}{provisionedResult.factoryCode ? ` (${provisionedResult.factoryCode})` : ''}
                    </AppText>
                    <AppText variant="codeSmall" mono bold>
                      {provisionedResult.employeeId} · {provisionedResult.email}
                    </AppText>
                    {provisionedResult.inviteUrl && (
                      <>
                        <AppText variant="caption" color="secondary" style={{ marginTop: spacing[1] }}>
                          {t('production:generatedInviteLabel')}
                        </AppText>
                        <AppText variant="codeSmall" mono numberOfLines={2}>
                          {provisionedResult.inviteUrl}
                        </AppText>
                      </>
                    )}
                    <AppButton
                      title={t('production:shareInvite')}
                      size="sm"
                      variant="secondary"
                      style={{ marginTop: spacing[1] }}
                      onPress={() => void handleShareInvite(provisionedResult)}
                    />
                  </View>
                )}
              </AppCard>
            )}
            {rosterQuery.isLoading && <AppText>{t('common:loading')}</AppText>}
            <SectionHeader title={t('production:rosterProvisioning')} count={filteredRoster.length} />
            {filteredRoster.map((item) => {
              const fields: DetailField[] = [
                { label: t('production:emailLabel'), value: item.email, fullWidth: true },
                { label: t('common:factory'), value: item.factoryCode ? `${item.factoryName} (${item.factoryCode})` : item.factoryName },
                {
                  label: t('common:status'),
                  value: item.registeredName
                    ? `${item.registeredName} (${item.accountStatus ?? 'pending'})`
                    : t('production:filterNotRegistered'),
                },
              ];
              if (item.organizationCode) {
                fields.push({ label: t('production:organizationCodeLabel'), value: item.organizationCode, mono: true });
              }
              return (
                <StructuredRecordCard
                  key={item.employeeId}
                  code={item.employeeId}
                  title={item.registeredName || item.email}
                  subtitle={item.roleCode ? t(`common:roles.${item.roleCode}`, { defaultValue: item.roleCode }) : undefined}
                  status={{
                    label: item.isActive ? 'ACTIVE' : 'INACTIVE',
                    variant: item.isActive ? 'success' : 'warning',
                    dot: true,
                  }}
                  fields={fields}
                >
                  <View style={{ flexDirection: 'row', gap: spacing[2] }}>
                    <View style={{ flex: 1 }}>
                      <AppButton
                        title={item.isActive ? t('production:suspendUser') : t('production:activateUser')}
                        size="sm"
                        variant="outline"
                        onPress={() => toggleRoster.mutate({ employeeId: item.employeeId, isActive: !item.isActive })}
                      />
                    </View>
                    {item.isActive && !item.profileId && (
                      <View style={{ flex: 1 }}>
                        <AppButton
                          title={t('production:freshInvite')}
                          size="sm"
                          variant="secondary"
                          onPress={() => void handleFreshInvite(item.employeeId)}
                        />
                      </View>
                    )}
                    {item.isActive && !item.profileId && item.inviteToken && (
                      <View style={{ flex: 1 }}>
                        <AppButton
                          title={t('common:revoke', { defaultValue: 'Revoke' })}
                          size="sm"
                          variant="outline"
                          disabled={revokeRosterInvite.isPending}
                          onPress={() => revokeRosterInvite.mutate(item.inviteToken!)}
                        />
                      </View>
                    )}
                  </View>
                </StructuredRecordCard>
              );
            })}
          </View>
        ) : (
          <View style={{ gap: spacing[3] }}>
            <SummaryStrip
              metrics={[
                { label: t('production:registeredUsers'), value: usersList.length, tone: 'brand' },
                { label: t('common:pending'), value: pendingCount, tone: pendingCount > 0 ? 'warning' : 'default' },
                { label: t('common:active'), value: activeCount, tone: 'success' },
                { label: t('production:suspendUser'), value: suspendedCount, tone: suspendedCount > 0 ? 'danger' : 'default' },
              ]}
            />
            {usersQuery.isLoading && <AppText>{t('common:loading')}</AppText>}
            <SectionHeader title={t('production:registeredUsers')} count={filteredUsers.length} />
            {filteredUsers.map((u) => {
              const designationHint = (u.designation ?? '').toLowerCase();
              const inferredRole: UserRole | undefined =
                !u.requested_role && user?.role === 'md'
                  ? designationHint.includes('factory manager')
                    ? 'factory-manager'
                    : undefined
                  : undefined;
              const defaultRequested = (
                assignableRoles.includes((u.requested_role as UserRole))
                  ? u.requested_role
                  : inferredRole && assignableRoles.includes(inferredRole)
                  ? inferredRole
                  : assignableRoles.includes(u.role_code as UserRole)
                  ? u.role_code
                  : 'operator'
              ) as UserRole;
              const chosenRole = roleSelections[u.id] ?? defaultRequested;

              const statusBadge =
                u.account_status === 'active'
                  ? { label: 'ACTIVE', variant: 'success' as const, dot: true }
                  : u.account_status === 'pending'
                  ? { label: 'PENDING APPROVAL', variant: 'warning' as const, dot: true }
                  : { label: u.account_status.toUpperCase(), variant: 'danger' as const, dot: true };

              const defaultFactories = (
                u.factory_ids && u.factory_ids.length > 0
                  ? u.factory_ids
                  : u.factory_id
                  ? [u.factory_id]
                  : []
              );
              const chosenFactories = factorySelections[u.id] ?? defaultFactories;

              const toggleFactorySelection = (targetFacId: string, roleForUser: UserRole) => {
                setFactorySelections((prev) => {
                  const cur = prev[u.id] ?? defaultFactories;
                  if (!MULTI_FACTORY_ROLES.has(roleForUser)) {
                    return { ...prev, [u.id]: [targetFacId] };
                  }
                  const exists = cur.includes(targetFacId);
                  if (exists && cur.length <= 1) return prev;
                  const next = exists ? cur.filter((idVal) => idVal !== targetFacId) : [...cur, targetFacId];
                  return { ...prev, [u.id]: next };
                });
              };

              const fields: DetailField[] = [
                { label: t('production:emailLabel'), value: u.email, fullWidth: true },
                {
                  label: t('common:role'),
                  value: t(`common:roles.${u.role_code}`, { defaultValue: u.role_code }),
                  tone: 'brand',
                },
                {
                  label: t('common:factory'),
                  value: (u.factory_names && u.factory_names.length > 0 ? u.factory_names.join(', ') : u.factory_name) || '—',
                },
              ];
              if (u.phone) {
                fields.push({ label: t('production:phoneLabel'), value: u.phone, mono: true });
              }
              if (u.line_name) {
                fields.push({ label: t('common:line'), value: u.line_name });
              }
              if (u.account_status === 'pending' && typeof u.email_confirmed === 'boolean') {
                fields.push({
                  label: t('common:status'),
                  value: u.email_confirmed ? t('production:emailVerified') : t('production:emailUnverified'),
                  tone: u.email_confirmed ? 'success' : 'warning',
                });
              }
              if (u.created_at) {
                fields.push({ label: t('common:date'), value: formatDateTime(u.created_at) });
              }
              if (u.approved_at) {
                fields.push({ label: t('common:approved'), value: formatDateTime(u.approved_at), tone: 'success' });
              }

              return (
                <StructuredRecordCard
                  key={u.id}
                  code={u.employee_id}
                  title={u.name}
                  subtitle={u.requested_role && u.account_status === 'pending'
                    ? `Requested: ${t(`common:roles.${u.requested_role}`, { defaultValue: u.requested_role })}`
                    : inferredRole && u.account_status === 'pending'
                    ? `Requested: ${t(`common:roles.${inferredRole}`)}`
                    : undefined}
                  status={statusBadge}
                  fields={fields}
                  highlight={
                    u.designation
                      ? { label: t('common:details'), value: u.designation, tone: 'info' }
                      : undefined
                  }
                >
                  {u.account_status === 'pending' && (
                    <View style={{ gap: spacing[2] }}>
                      <AppText variant="caption" color="secondary" bold>
                        {t('common:role')}
                      </AppText>
                      <View style={styles.roleChipRow}>
                        {assignableRoles.map((roleOpt) => {
                          const selected = chosenRole === roleOpt;
                          return (
                            <TouchableOpacity
                              key={roleOpt}
                              onPress={() => {
                                setRoleSelections((prev) => ({ ...prev, [u.id]: roleOpt }));
                                if (!MULTI_FACTORY_ROLES.has(roleOpt)) {
                                  const singleId = (factorySelections[u.id] ?? defaultFactories)[0] ?? u.factory_id;
                                  if (singleId) {
                                    setFactorySelections((prev) => ({ ...prev, [u.id]: [singleId] }));
                                  }
                                }
                              }}
                              style={[
                                styles.roleChip,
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
                                {t(`common:roles.${roleOpt}`)}
                              </AppText>
                            </TouchableOpacity>
                          );
                        })}
                      </View>
                      {user?.role === 'md' && authorizedFactories.length > 1 && (
                        <>
                          <AppText variant="caption" color="secondary" bold>
                            {t('common:factory')}
                          </AppText>
                          <View style={styles.roleChipRow}>
                            {authorizedFactories.map((fac) => {
                              const selected = chosenFactories.includes(fac.id);
                              return (
                                <TouchableOpacity
                                  key={fac.id}
                                  onPress={() => toggleFactorySelection(fac.id, chosenRole)}
                                  style={[
                                    styles.roleChip,
                                    {
                                      minHeight: 44,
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
                                    {fac.code}
                                  </AppText>
                                </TouchableOpacity>
                              );
                            })}
                          </View>
                        </>
                      )}
                      <View style={{ flexDirection: 'row', gap: spacing[2] }}>
                        <View style={{ flex: 1 }}>
                          <AppButton
                            title={t('production:approveUser')}
                            size="sm"
                            disabled={approveAccount.isPending}
                            onPress={() =>
                              approveAccount.mutate({
                                id: u.id,
                                decision: 'active',
                                role: chosenRole,
                                targetFactoryId: chosenFactories[0] ?? u.factory_id,
                                targetFactoryIds: chosenFactories,
                              })
                            }
                          />
                        </View>
                        <View style={{ flex: 1 }}>
                          <AppButton
                            title={t('common:reject')}
                            size="sm"
                            variant="outline"
                            disabled={approveAccount.isPending}
                            onPress={() =>
                              showConfirmSheet({
                                title: t('common:reject'),
                                message: 'Reject this employee account request? They will not be granted system access.',
                                details: [
                                  { label: 'Employee', value: u.name },
                                  { label: 'Employee ID', value: u.employee_id },
                                  { label: 'Role', value: u.role_code },
                                ],
                                variant: 'danger',
                                confirmLabel: t('common:reject'),
                                cancelLabel: t('common:cancel'),
                                onConfirm: async () => {
                                  await approveAccount.mutateAsync({ id: u.id, decision: 'rejected', targetFactoryId: u.factory_id });
                                },
                              })
                            }
                          />
                        </View>
                      </View>
                    </View>
                  )}
                  {u.account_status === 'active' && u.id !== user?.id && (
                    <View style={{ gap: spacing[2] }}>
                      {user?.role === 'md' && authorizedFactories.length > 1 && u.role_code !== 'md' && (
                        <View style={{ gap: spacing[1.5] }}>
                          <AppText variant="caption" color="secondary" bold>
                            {t('common:factory')}
                          </AppText>
                          <View style={styles.roleChipRow}>
                            {authorizedFactories.map((fac) => {
                              const selected = chosenFactories.includes(fac.id);
                              return (
                                <TouchableOpacity
                                  key={fac.id}
                                  onPress={() => toggleFactorySelection(fac.id, u.role_code as UserRole)}
                                  style={[
                                    styles.roleChip,
                                    {
                                      minHeight: 44,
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
                                    {fac.code}
                                  </AppText>
                                </TouchableOpacity>
                              );
                            })}
                          </View>
                          {factorySelections[u.id] && (
                            <AppButton
                              title={`${t('common:save')} ${t('common:factory')}`}
                              size="sm"
                              disabled={updateUserFactories.isPending || chosenFactories.length === 0}
                              onPress={() =>
                                updateUserFactories.mutate({
                                  id: u.id,
                                  factoryIds: chosenFactories,
                                  primaryFactoryId: chosenFactories.includes(u.factory_id ?? '') ? u.factory_id! : chosenFactories[0],
                                })
                              }
                            />
                          )}
                        </View>
                      )}
                      <AppButton
                        title={t('production:suspendUser')}
                        size="sm"
                        variant="outline"
                        disabled={updateAccountStatus.isPending}
                        onPress={() => updateAccountStatus.mutate({ id: u.id, status: 'suspended' })}
                      />
                      {u.role_code !== 'md' && (
                        <AppButton
                          title={t('auth:closeAccountForReuse')}
                          size="sm"
                          variant="danger"
                          disabled={closeAccount.isPending}
                          onPress={() =>
                            showConfirmSheet({
                              title: t('auth:closeAccountConfirmTitle'),
                              message: t('auth:closeAccountConfirmMsg'),
                              confirmLabel: t('auth:closeAccountForReuse'),
                              cancelLabel: t('common:cancel'),
                              onConfirm: () => closeAccount.mutate(u.id),
                            })
                          }
                        />
                      )}
                    </View>
                  )}
                  {u.account_status === 'suspended' && (
                    <View style={{ gap: spacing[2] }}>
                      <AppButton
                        title={t('production:activateUser')}
                        size="sm"
                        variant="outline"
                        disabled={updateAccountStatus.isPending}
                        onPress={() => updateAccountStatus.mutate({ id: u.id, status: 'active' })}
                      />
                      {u.role_code !== 'md' && (
                        <AppButton
                          title={t('auth:closeAccountForReuse')}
                          size="sm"
                          variant="danger"
                          disabled={closeAccount.isPending}
                          onPress={() =>
                            showConfirmSheet({
                              title: t('auth:closeAccountConfirmTitle'),
                              message: t('auth:closeAccountConfirmMsg'),
                              confirmLabel: t('auth:closeAccountForReuse'),
                              cancelLabel: t('common:cancel'),
                              onConfirm: () => closeAccount.mutate(u.id),
                            })
                          }
                        />
                      )}
                    </View>
                  )}
                </StructuredRecordCard>
              );
            })}
          </View>
        )}
      </ScrollView>
    </View>
  );
}

const styles = StyleSheet.create({
  flex: { flex: 1 },
  scroll: { padding: spacing[4] },
  roleChipRow: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: spacing[1.5],
  },
  roleChip: {
    borderWidth: 1,
    borderRadius: radii.full,
    paddingHorizontal: spacing[2.5],
    paddingVertical: spacing[1],
    minHeight: 32,
    justifyContent: 'center',
  },
});
