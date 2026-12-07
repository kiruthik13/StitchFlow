import { create } from 'zustand';
import AsyncStorage from '@react-native-async-storage/async-storage';
import { User, UserRole } from '../core/types';
import { DEMO_USERS } from '../fixtures/mockData';
import { useNotificationStore } from './notificationStore';
import {
  apiRequest,
  ApiError,
  getStoredSession,
  saveStoredSession,
} from '../services/api/apiClient';

export interface RegisterPayload {
  employeeId: string;
  name: string;
  email: string;
  password?: string;
  organizationId?: string;
  factoryId?: string;
  organizationCode?: string;
  factoryCode?: string;
  enrollmentToken?: string;
  phone?: string;
  designation?: string;
  requestedRole?: 'supervisor' | 'operator' | 'qc-inspector' | 'store-dispatch' | 'packing-staff';
  idempotencyKey?: string;
}

export interface RegisterResult {
  id?: string;
  requestId?: string;
  employeeId?: string;
  accountStatus: string;
  requestStatus?: string;
  resolvedRole?: UserRole;
  requiresApproval?: boolean;
  verificationEmailSent?: boolean;
  verificationWarning?: string | null;
  statusToken?: string;
  message: string;
}

export interface RegistrationStatusResult {
  requestId: string;
  employeeId: string;
  factoryCode?: string | null;
  factoryName?: string | null;
  status: string;
  role?: UserRole | null;
  setupEmailSent?: boolean;
  rejectionReason?: string | null;
  resubmissionAllowed?: boolean | null;
  createdAt?: string;
  approvedAt?: string | null;
  rejectedAt?: string | null;
  activatedAt?: string | null;
}

interface AuthMeResponse {
  id: string;
  email: string;
  employeeId: string;
  name: string;
  role: UserRole;
  accountStatus: 'pending' | 'active' | 'suspended' | 'rejected';
  organizationId: string;
  assignedFactoryIds: string[];
  primaryFactoryId?: string;
  primaryFactoryName?: string;
  primaryLineId?: string;
  primaryLineName?: string;
  permissions: string[];
}

interface AuthState {
  user: User | null;
  serverPermissions: string[];
  isAuthenticated: boolean;
  isDemoMode: boolean;
  isLoading: boolean;

  login: (email: string, password: string) => Promise<void>;
  register: (payload: RegisterPayload) => Promise<RegisterResult>;
  checkRegistrationStatus: (requestId: string, statusToken: string) => Promise<RegistrationStatusResult>;
  resendVerification: (email: string) => Promise<{ sent: boolean; message: string }>;
  forgotPassword: (email: string) => Promise<{ message: string }>;
  verifyEmailToken: (
    tokenHash: string,
    type: 'invite' | 'recovery' | 'signup' | 'email',
  ) => Promise<{ verified: boolean; type: string; accessToken?: string; message: string }>;
  completePasswordSetup: (accessToken: string, password: string) => Promise<{ updated: boolean; accountActivated: boolean; message: string }>;
  demoLogin: (role: UserRole) => Promise<void>;
  logout: () => Promise<void>;
  initialize: () => Promise<void>;
}

const AUTH_STORAGE_KEY = '@stitchflow_auth';
const RECENT_LOGINS_KEY = '@stitchflow_recent_logins_v1';

let ephemeralRecoveryLink: string | null = null;
export function setPendingRecoveryDeepLink(url: string | null): void {
  ephemeralRecoveryLink = url;
}
export function consumePendingRecoveryDeepLink(): string | null {
  const val = ephemeralRecoveryLink;
  ephemeralRecoveryLink = null;
  return val;
}

let pendingAuthRoute: string | null = null;
export function setPendingAuthDeepLinkRoute(route: string | null): void {
  pendingAuthRoute = route;
}
export function consumePendingAuthDeepLinkRoute(): string | null {
  const val = pendingAuthRoute;
  pendingAuthRoute = null;
  return val;
}

export interface RecentLoginEntry {
  email: string;
  name: string;
  role: UserRole;
}

export async function getRecentLogins(): Promise<RecentLoginEntry[]> {
  try {
    const raw = await AsyncStorage.getItem(RECENT_LOGINS_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? (parsed as RecentLoginEntry[]) : [];
  } catch {
    return [];
  }
}

async function saveRecentLogin(entry: RecentLoginEntry): Promise<void> {
  try {
    const existing = await getRecentLogins();
    const next = [entry, ...existing.filter((item) => item.email.toLowerCase() !== entry.email.toLowerCase())].slice(0, 7);
    await AsyncStorage.setItem(RECENT_LOGINS_KEY, JSON.stringify(next));
  } catch {
    // Non-critical cache write
  }
}

export const isDemoModeAvailable = (): boolean =>
  process.env.EXPO_PUBLIC_DEMO_MODE === 'true';

function toUserModel(me: AuthMeResponse): User {
  const parts = me.name.trim().split(/\s+/);
  const initials =
    parts.length >= 2
      ? `${parts[0][0]}${parts[parts.length - 1][0]}`.toUpperCase()
      : me.name.slice(0, 2).toUpperCase();

  return {
    id: me.id,
    employeeId: me.employeeId,
    name: me.name,
    role: me.role,
    factoryId: me.primaryFactoryId || me.assignedFactoryIds[0] || '',
    assignedFactoryIds: me.assignedFactoryIds,
    factoryName: me.primaryFactoryName || 'Assigned Factory',
    lineId: me.primaryLineId,
    lineName: me.primaryLineName,
    avatarInitials: initials || 'SF',
    shiftType: 'morning',
  };
}

export const useAuthStore = create<AuthState>((set, get) => ({
  user: null,
  serverPermissions: [],
  isAuthenticated: false,
  isDemoMode: false,
  isLoading: true,

  login: async (email: string, password: string) => {
    const loginRes = await apiRequest<{
      accessToken: string;
      refreshToken: string;
      expiresAt?: number;
    }>('/auth/login', {
      method: 'POST',
      skipAuth: true,
      timeoutMs: 30000,
      body: JSON.stringify({ email: email.trim(), password }),
    });

    await saveStoredSession({
      accessToken: loginRes.accessToken,
      refreshToken: loginRes.refreshToken,
      expiresAt: loginRes.expiresAt,
    });

    const me = await apiRequest<AuthMeResponse>('/auth/me');
    if (me.accountStatus !== 'active') {
      await saveStoredSession(null);
      throw new ApiError(403, 'ERR_ACCOUNT_INACTIVE', `Account is ${me.accountStatus}.`);
    }

    const user = toUserModel(me);
    await saveRecentLogin({ email: email.trim().toLowerCase(), name: user.name, role: user.role });
    await AsyncStorage.setItem(
      AUTH_STORAGE_KEY,
      JSON.stringify({ user, serverPermissions: me.permissions, isDemoMode: false }),
    );
    set({
      user,
      serverPermissions: me.permissions,
      isAuthenticated: true,
      isDemoMode: false,
    });
  },

  register: async (payload: RegisterPayload) => {
    return apiRequest<RegisterResult>('/auth/register', {
      method: 'POST',
      skipAuth: true,
      timeoutMs: 30000,
      body: JSON.stringify(payload),
    });
  },

  checkRegistrationStatus: async (requestId: string, statusToken: string) => {
    return apiRequest<RegistrationStatusResult>('/auth/registration-status', {
      method: 'POST',
      skipAuth: true,
      timeoutMs: 15000,
      body: JSON.stringify({ requestId: requestId.trim(), statusToken: statusToken.trim() }),
    });
  },

  resendVerification: async (email: string) => {
    return apiRequest<{ sent: boolean; message: string }>('/auth/resend-verification', {
      method: 'POST',
      skipAuth: true,
      timeoutMs: 30000,
      body: JSON.stringify({ email: email.trim().toLowerCase() }),
    });
  },

  forgotPassword: async (email: string) => {
    return apiRequest<{ message: string }>('/auth/forgot-password', {
      method: 'POST',
      skipAuth: true,
      timeoutMs: 30000,
      body: JSON.stringify({ email: email.trim().toLowerCase() }),
    });
  },

  verifyEmailToken: async (tokenHash: string, type: 'invite' | 'recovery' | 'signup' | 'email') => {
    return apiRequest<{ verified: boolean; type: string; accessToken?: string; message: string }>(
      '/auth/verify-email-token',
      {
        method: 'POST',
        skipAuth: true,
        timeoutMs: 30000,
        body: JSON.stringify({ tokenHash: tokenHash.trim(), type }),
      },
    );
  },

  completePasswordSetup: async (accessToken: string, password: string) => {
    return apiRequest<{ updated: boolean; accountActivated: boolean; message: string }>(
      '/auth/complete-password-setup',
      {
        method: 'POST',
        skipAuth: true,
        timeoutMs: 30000,
        body: JSON.stringify({ accessToken: accessToken.trim(), password }),
      },
    );
  },

  demoLogin: async (role: UserRole) => {
    if (!isDemoModeAvailable()) {
      throw new ApiError(403, 'ERR_DEMO_DISABLED', 'Demo mode is disabled in production configuration.');
    }
    const demoUser = DEMO_USERS.find((u) => u.role === role);
    if (!demoUser) return;

    await saveStoredSession(null);
    await AsyncStorage.setItem(
      AUTH_STORAGE_KEY,
      JSON.stringify({ user: demoUser, serverPermissions: [], isDemoMode: true }),
    );

    set({
      user: demoUser,
      serverPermissions: [],
      isAuthenticated: true,
      isDemoMode: true,
    });
  },

  logout: async () => {
    const { isDemoMode } = get();
    if (!isDemoMode) {
      const { unregisterCurrentDevice } = await import('../services/notifications/pushService');
      await unregisterCurrentDevice();
      await apiRequest('/auth/logout', { method: 'POST' }).catch(() => {});
    }
    await saveStoredSession(null);
    await AsyncStorage.removeItem(AUTH_STORAGE_KEY);
    useNotificationStore.getState().reset();
    set({
      user: null,
      serverPermissions: [],
      isAuthenticated: false,
      isDemoMode: false,
    });
  },

  initialize: async () => {
    try {
      const stored = await AsyncStorage.getItem(AUTH_STORAGE_KEY);
      if (!stored) {
        set({ isLoading: false });
        return;
      }

      const parsed = JSON.parse(stored);
      if (parsed.isDemoMode) {
        if (isDemoModeAvailable()) {
          set({
            user: parsed.user,
            serverPermissions: [],
            isAuthenticated: true,
            isDemoMode: true,
            isLoading: false,
          });
        } else {
          await AsyncStorage.removeItem(AUTH_STORAGE_KEY);
          set({ isLoading: false });
        }
        return;
      }

      const session = await getStoredSession();
      if (!session) {
        await AsyncStorage.removeItem(AUTH_STORAGE_KEY);
        set({ isLoading: false });
        return;
      }

      try {
        const me = await apiRequest<AuthMeResponse>('/auth/me');
        if (me.accountStatus !== 'active') {
          await saveStoredSession(null);
          await AsyncStorage.removeItem(AUTH_STORAGE_KEY);
          set({ isLoading: false });
          return;
        }
        const user = toUserModel(me);
        set({
          user,
          serverPermissions: me.permissions,
          isAuthenticated: true,
          isDemoMode: false,
          isLoading: false,
        });
      } catch (err) {
        // Only clear session on explicit auth/account rejection; keep offline error state distinct
        if (err instanceof ApiError && (err.statusCode === 401 || err.statusCode === 403)) {
          await saveStoredSession(null);
          await AsyncStorage.removeItem(AUTH_STORAGE_KEY);
          set({ isLoading: false });
        } else if (parsed?.user) {
          set({
            user: parsed.user,
            serverPermissions: Array.isArray(parsed.serverPermissions) ? parsed.serverPermissions : [],
            isAuthenticated: true,
            isDemoMode: false,
            isLoading: false,
          });
        } else {
          set({ isLoading: false });
        }
      }
    } catch {
      set({ isLoading: false });
    }
  },
}));
