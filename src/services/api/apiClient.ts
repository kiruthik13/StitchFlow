import AsyncStorage from '@react-native-async-storage/async-storage';
import * as SecureStore from 'expo-secure-store';

const SESSION_KEY = 'stitchflow_session_v1';
const LEGACY_SESSION_KEY = '@stitchflow_session';
const PRODUCTION_FALLBACK_API_BASE_URL = 'https://stitchflow-backend-production-e577ff0c.up.railway.app/api/v1';

export interface StoredSession {
  accessToken: string;
  refreshToken: string;
  expiresAt?: number;
}

export class ApiError extends Error {
  statusCode: number;
  errorCode: string;
  requestId?: string;

  constructor(statusCode: number, errorCode: string, message: string, requestId?: string) {
    super(message);
    this.statusCode = statusCode;
    this.errorCode = errorCode;
    this.requestId = requestId;
  }
}

function isDevRuntime(): boolean {
  const appEnv = (process.env.EXPO_PUBLIC_APP_ENV || '').trim().toLowerCase();
  if (appEnv === 'production' || appEnv === 'preview') return false;
  return Boolean((globalThis as { __DEV__?: boolean }).__DEV__);
}

export function getApiBaseUrl(): string {
  const configured = (process.env.EXPO_PUBLIC_API_BASE_URL || '').trim();
  if (configured) {
    if (!isDevRuntime() && /^https?:\/\/(localhost|127\.0\.0\.1|10\.0\.2\.2)(:\d+)?(\/|$)/i.test(configured)) {
      return PRODUCTION_FALLBACK_API_BASE_URL;
    }
    return configured.replace(/\/+$/, '');
  }
  return (isDevRuntime() ? 'http://10.0.2.2:3000/api/v1' : PRODUCTION_FALLBACK_API_BASE_URL).replace(/\/+$/, '');
}

async function canUseSecureStore(): Promise<boolean> {
  try {
    if (typeof SecureStore.isAvailableAsync === 'function') {
      return await SecureStore.isAvailableAsync();
    }
    return typeof SecureStore.getItemAsync === 'function';
  } catch {
    return false;
  }
}

export async function getStoredSession(): Promise<StoredSession | null> {
  try {
    if (await canUseSecureStore()) {
      const secureRaw = await SecureStore.getItemAsync(SESSION_KEY);
      if (secureRaw) {
        return JSON.parse(secureRaw) as StoredSession;
      }
      // One-time migration from legacy plaintext AsyncStorage key if present
      const legacyRaw = await AsyncStorage.getItem(LEGACY_SESSION_KEY);
      if (legacyRaw) {
        await SecureStore.setItemAsync(SESSION_KEY, legacyRaw);
        await AsyncStorage.removeItem(LEGACY_SESSION_KEY);
        return JSON.parse(legacyRaw) as StoredSession;
      }
      return null;
    }
    const raw = await AsyncStorage.getItem(LEGACY_SESSION_KEY);
    return raw ? (JSON.parse(raw) as StoredSession) : null;
  } catch {
    return null;
  }
}

export async function saveStoredSession(session: StoredSession | null): Promise<void> {
  const secureAvailable = await canUseSecureStore();
  if (!session) {
    if (secureAvailable) {
      await SecureStore.deleteItemAsync(SESSION_KEY).catch(() => {});
    }
    await AsyncStorage.removeItem(LEGACY_SESSION_KEY).catch(() => {});
    return;
  }

  const serialized = JSON.stringify(session);
  if (secureAvailable) {
    await SecureStore.setItemAsync(SESSION_KEY, serialized);
    await AsyncStorage.removeItem(LEGACY_SESSION_KEY).catch(() => {});
    return;
  }
  await AsyncStorage.setItem(LEGACY_SESSION_KEY, serialized);
}

let inFlightRefresh: Promise<StoredSession | null> | null = null;

async function refreshAccessToken(refreshToken: string): Promise<StoredSession | null> {
  if (inFlightRefresh) return inFlightRefresh;
  inFlightRefresh = (async () => {
    try {
      const res = await fetch(`${getApiBaseUrl()}/auth/refresh`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ refreshToken }),
      });
      if (!res.ok) return null;
      const data = await res.json();
      const next: StoredSession = {
        accessToken: data.accessToken,
        refreshToken: data.refreshToken,
        expiresAt: data.expiresAt,
      };
      await saveStoredSession(next);
      return next;
    } catch {
      return null;
    } finally {
      inFlightRefresh = null;
    }
  })();
  return inFlightRefresh;
}

export async function refreshStoredAccessToken(): Promise<string | null> {
  const session = await getStoredSession();
  if (!session?.refreshToken) return null;
  const refreshed = await refreshAccessToken(session.refreshToken);
  return refreshed?.accessToken ?? null;
}

export async function apiRequest<T>(
  path: string,
  options: RequestInit & { skipAuth?: boolean; timeoutMs?: number } = {},
): Promise<T> {
  const { skipAuth = false, timeoutMs = 15000, headers, signal: externalSignal, ...rest } = options;
  const session = skipAuth ? null : await getStoredSession();

  const execute = async (token?: string): Promise<Response> => {
    const controller = new AbortController();
    let timedOut = false;
    const onExternalAbort = () => controller.abort();
    if (externalSignal) {
      if (externalSignal.aborted) {
        throw new ApiError(0, 'ERR_REQUEST_CANCELLED', 'Request cancelled');
      }
      externalSignal.addEventListener('abort', onExternalAbort, { once: true });
    }
    const timer = setTimeout(() => {
      timedOut = true;
      controller.abort();
    }, timeoutMs);
    try {
      return await fetch(`${getApiBaseUrl()}${path}`, {
        ...rest,
        signal: controller.signal,
        headers: {
          ...(rest.body instanceof FormData ? {} : { 'Content-Type': 'application/json' }),
          ...(token ? { Authorization: `Bearer ${token}` } : {}),
          ...(headers as Record<string, string>),
        },
      });
    } catch (err: any) {
      if (err?.name === 'AbortError') {
        if (!timedOut && externalSignal?.aborted) {
          throw new ApiError(0, 'ERR_REQUEST_CANCELLED', 'Request cancelled');
        }
        throw new ApiError(0, 'ERR_REQUEST_TIMEOUT', 'StitchFlow server took too long to respond. Please try again.');
      }
      throw new ApiError(0, 'ERR_NETWORK_UNAVAILABLE', 'Unable to reach StitchFlow server.');
    } finally {
      clearTimeout(timer);
      externalSignal?.removeEventListener('abort', onExternalAbort);
    }
  };

  let res = await execute(session?.accessToken);

  if (res.status === 401 && !skipAuth && session?.refreshToken) {
    const refreshed = await refreshAccessToken(session.refreshToken);
    if (refreshed) {
      res = await execute(refreshed.accessToken);
    } else {
      await saveStoredSession(null);
    }
  }

  const text = await res.text();
  let body: any = {};
  if (text) {
    try {
      body = JSON.parse(text);
    } catch {
      body = { message: text };
    }
  }

  if (!res.ok) {
    const msg = Array.isArray(body?.message) ? body.message.join(', ') : body?.message || 'Request failed';
    const requestId = res.headers?.get?.('x-request-id') ?? body?.requestId ?? undefined;
    throw new ApiError(res.status, body?.errorCode || 'ERR_REQUEST_FAILED', msg, requestId);
  }

  return body as T;
}
