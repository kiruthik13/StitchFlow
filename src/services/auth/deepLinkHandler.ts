import { setPendingRecoveryDeepLink } from '../../store/authStore';

export type AuthOtpType = 'invite' | 'recovery' | 'signup' | 'email';

export type ParsedAuthDeepLink =
  | { kind: 'invite_enroll'; inviteToken: string; rawUrl: string }
  | { kind: 'token_hash'; tokenHash: string; otpType: AuthOtpType; rawUrl: string }
  | { kind: 'password_setup'; accessToken: string; otpType: 'invite' | 'recovery'; rawUrl: string }
  | { kind: 'email_verified'; rawUrl: string }
  | { kind: 'error'; errorCode: string; errorDescription?: string; rawUrl: string }
  | { kind: 'none' };

function parseParams(segment: string): Record<string, string> {
  const result: Record<string, string> = {};
  if (!segment) return result;
  const cleaned = segment.replace(/^[?#]/, '');
  for (const part of cleaned.split('&')) {
    if (!part) continue;
    const eq = part.indexOf('=');
    const key = eq >= 0 ? part.slice(0, eq) : part;
    const val = eq >= 0 ? part.slice(eq + 1) : '';
    try {
      result[decodeURIComponent(key)] = decodeURIComponent(val.replace(/\+/g, ' '));
    } catch {
      result[key] = val;
    }
  }
  return result;
}

export function parseAuthDeepLink(rawUrl?: string | null): ParsedAuthDeepLink {
  const trimmed = (rawUrl || '').trim();
  if (!trimmed) return { kind: 'none' };

  const hashIdx = trimmed.indexOf('#');
  const beforeHash = hashIdx >= 0 ? trimmed.slice(0, hashIdx) : trimmed;
  const hashPart = hashIdx >= 0 ? trimmed.slice(hashIdx + 1) : '';

  const qIdx = beforeHash.indexOf('?');
  const pathPart = (qIdx >= 0 ? beforeHash.slice(0, qIdx) : beforeHash).toLowerCase();
  const queryPart = qIdx >= 0 ? beforeHash.slice(qIdx + 1) : '';

  const queryParams = parseParams(queryPart);
  const hashParams = parseParams(hashPart);
  const merged = { ...queryParams, ...hashParams };

  if (merged.error || merged.error_code) {
    return {
      kind: 'error',
      errorCode: merged.error_code || merged.error || 'access_denied',
      errorDescription: merged.error_description,
      rawUrl: trimmed,
    };
  }

  if (merged.invite && merged.invite.trim()) {
    return {
      kind: 'invite_enroll',
      inviteToken: merged.invite.trim(),
      rawUrl: trimmed,
    };
  }

  if (merged.token_hash && merged.token_hash.trim()) {
    const rawType = (merged.type || '').toLowerCase();
    const otpType: AuthOtpType =
      rawType === 'invite' || rawType === 'recovery' || rawType === 'signup' || rawType === 'email'
        ? rawType
        : pathPart.includes('reset-password')
          ? 'recovery'
          : 'invite';
    return {
      kind: 'token_hash',
      tokenHash: merged.token_hash.trim(),
      otpType,
      rawUrl: trimmed,
    };
  }

  if (merged.access_token && merged.access_token.trim()) {
    const rawType = (merged.type || '').toLowerCase();
    if (rawType === 'signup' || rawType === 'email') {
      return { kind: 'email_verified', rawUrl: trimmed };
    }
    const otpType: 'invite' | 'recovery' =
      rawType === 'invite' ? 'invite' : 'recovery';
    return {
      kind: 'password_setup',
      accessToken: merged.access_token.trim(),
      otpType,
      rawUrl: trimmed,
    };
  }

  if (merged.verified === 'true') {
    return { kind: 'email_verified', rawUrl: trimmed };
  }

  if (pathPart.endsWith('/auth/reset-password') || pathPart.endsWith('/reset-password')) {
    return { kind: 'error', errorCode: 'missing_token', rawUrl: trimmed };
  }

  return { kind: 'none' };
}

export function getAuthRouteForDeepLink(parsed: ParsedAuthDeepLink, useGroupPrefix = true): string | null {
  const prefix = useGroupPrefix ? '/(auth)' : '';
  switch (parsed.kind) {
    case 'invite_enroll':
      return `${prefix}/register?invite=${encodeURIComponent(parsed.inviteToken)}`;
    case 'token_hash':
      if (parsed.otpType === 'signup' || parsed.otpType === 'email') {
        return `${prefix}/login?token_hash=${encodeURIComponent(parsed.tokenHash)}&type=${encodeURIComponent(parsed.otpType)}`;
      }
      return `${prefix}/reset-password?token_hash=${encodeURIComponent(parsed.tokenHash)}&type=${encodeURIComponent(parsed.otpType)}`;
    case 'password_setup':
      return `${prefix}/reset-password`;
    case 'email_verified':
      return `${prefix}/login?verified=true`;
    case 'error':
      return `${prefix}/login?error_code=${encodeURIComponent(parsed.errorCode)}`;
    default:
      return null;
  }
}

/**
 * Normalizes incoming native URLs for Expo Router's `app/+native-intent.tsx` (`redirectSystemPath`)
 * before route matching occurs, preventing "Unmatched Route" errors on `stitchflow:///` or `/auth/callback`.
 */
export function normalizeNativeIntentPath(rawPath: string): string {
  const trimmed = (rawPath || '').trim();
  if (!trimmed || /^stitchflow:\/\/\/?$/i.test(trimmed)) {
    return '/';
  }

  const parsed = parseAuthDeepLink(trimmed);
  if (parsed.kind !== 'none') {
    if (parsed.kind === 'password_setup') {
      // Pass #access_token ephemerally in memory — never place raw JWTs in Expo Router URLs or logs
      setPendingRecoveryDeepLink(trimmed);
    }
    return getAuthRouteForDeepLink(parsed, false) ?? '/';
  }

  // Normalize bare custom-scheme root/auth paths without auth payloads
  const withoutScheme = trimmed
    .replace(/^stitchflow:\/\/\/?/i, '/')
    .replace(/^https?:\/\/[^/]+/i, '');
  if (!withoutScheme || withoutScheme === '/' || withoutScheme.startsWith('/auth/callback')) {
    return '/';
  }
  if (withoutScheme.startsWith('/auth/invite')) {
    return '/register';
  }
  if (withoutScheme.startsWith('/auth/reset-password')) {
    return '/reset-password';
  }
  return trimmed;
}
