export type AppEnvironment = 'development' | 'preview' | 'production';

export interface AppEnv {
  port: number;
  nodeEnv: string;
  appEnv: AppEnvironment;
  supabaseUrl: string;
  supabaseAnonKey: string;
  supabaseServiceRoleKey: string;
  databaseUrl: string;
  redisUrl: string;
  corsOrigins: string[];
  appLinkDomain: string;
  androidPackageName: string;
  androidSha256Fingerprints: string[];
  emailRedirectUrl: string;
  passwordResetRedirectUrl: string;
  enrollmentInviteBaseUrl: string;
}

function normalizeAppEnv(rawAppEnv?: string, rawNodeEnv?: string): AppEnvironment {
  const candidate = (rawAppEnv || rawNodeEnv || 'development').trim().toLowerCase();
  if (candidate === 'production' || candidate === 'prod') return 'production';
  if (candidate === 'preview' || candidate === 'staging') return 'preview';
  return 'development';
}

function normalizeFingerprints(raw?: string): string[] {
  return (raw || '')
    .split(',')
    .map((fp) => fp.trim().toUpperCase())
    .filter((fp) => /^([0-9A-F]{2}:){31}[0-9A-F]{2}$/.test(fp));
}

function isLocalhostUrl(url: string): boolean {
  return /^https?:\/\/(localhost|127\.0\.0\.1|10\.0\.2\.2)(:\d+)?(\/|$)/i.test(url.trim());
}

export function loadEnv(): AppEnv {
  const nodeEnv = process.env.NODE_ENV || 'development';
  const appEnv = normalizeAppEnv(process.env.APP_ENV, nodeEnv);
  const appLinkDomain = (process.env.APP_LINK_DOMAIN || '').trim().replace(/^https?:\/\//i, '').replace(/\/+$/, '');

  const defaultHttpsCallback = appLinkDomain ? `https://${appLinkDomain}/auth/callback` : 'stitchflow://auth/callback';
  const defaultInviteBase = appLinkDomain ? `https://${appLinkDomain}/auth/invite` : 'stitchflow://register';

  const rawEmailRedirect = (process.env.EMAIL_REDIRECT_URL || '').trim();
  const rawResetRedirect = (process.env.PASSWORD_RESET_REDIRECT_URL || '').trim();
  const rawInviteBase = (process.env.ENROLLMENT_INVITE_BASE_URL || '').trim();

  const rejectLocalInNonDev = (val: string, fallback: string): string => {
    if (!val) return fallback;
    if (appEnv !== 'development' && isLocalhostUrl(val)) {
      return fallback;
    }
    return val;
  };

  const emailRedirectUrl = rejectLocalInNonDev(rawEmailRedirect, defaultHttpsCallback);
  const passwordResetRedirectUrl = rejectLocalInNonDev(rawResetRedirect, emailRedirectUrl);
  const enrollmentInviteBaseUrl = rejectLocalInNonDev(rawInviteBase, defaultInviteBase);

  return {
    port: parseInt(process.env.PORT || '3000', 10),
    nodeEnv,
    appEnv,
    supabaseUrl: process.env.SUPABASE_URL || '',
    supabaseAnonKey: process.env.SUPABASE_ANON_KEY || '',
    supabaseServiceRoleKey: process.env.SUPABASE_SERVICE_ROLE_KEY || '',
    databaseUrl: process.env.DATABASE_URL || '',
    redisUrl: process.env.REDIS_URL || 'redis://localhost:6379',
    corsOrigins: (process.env.CORS_ORIGINS || 'http://localhost:8081')
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean),
    appLinkDomain,
    androidPackageName: (process.env.ANDROID_PACKAGE_NAME || 'com.stitchflow.app').trim(),
    androidSha256Fingerprints: normalizeFingerprints(process.env.ANDROID_SHA256_CERT_FINGERPRINTS),
    emailRedirectUrl,
    passwordResetRedirectUrl,
    enrollmentInviteBaseUrl,
  };
}
