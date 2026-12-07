jest.mock('@react-native-async-storage/async-storage', () => ({
  __esModule: true,
  default: { getItem: jest.fn(), setItem: jest.fn(), removeItem: jest.fn() },
}), { virtual: true });

jest.mock('expo-secure-store', () => ({
  isAvailableAsync: jest.fn().mockResolvedValue(false),
  getItemAsync: jest.fn().mockResolvedValue(null),
  setItemAsync: jest.fn().mockResolvedValue(undefined),
  deleteItemAsync: jest.fn().mockResolvedValue(undefined),
}), { virtual: true });

import { ForbiddenException, UnauthorizedException } from '@nestjs/common';
import { loadEnv } from '../src/config/env.config';
import { AppLinksController } from '../src/modules/auth/app-links.controller';
import { AuthService } from '../src/modules/auth/auth.service';
import {
  buildEnrollmentInviteUrl,
  signEnrollmentInvite,
  verifyEnrollmentInvite,
} from '../src/modules/auth/enrollment-invite';
import { AccountRequestsService } from '../src/modules/users/account-requests.service';
import { UsersService } from '../src/modules/users/users.service';
import {
  getAuthRouteForDeepLink,
  normalizeNativeIntentPath,
  parseAuthDeepLink,
} from '../../src/services/auth/deepLinkHandler';
import { consumePendingRecoveryDeepLink } from '../../src/store/authStore';

describe('Production Auth, App Links, Invites & Deep-Link Flows', () => {
  const originalEnv = { ...process.env };

  afterEach(() => {
    process.env = { ...originalEnv };
  });

  it('eliminates localhost redirect URLs in preview/production and derives HTTPS App Links', () => {
    process.env.APP_ENV = 'production';
    process.env.APP_LINK_DOMAIN = 'stitchflow-backend-production-e577ff0c.up.railway.app';
    process.env.EMAIL_REDIRECT_URL = 'http://localhost:8081/login';
    process.env.PASSWORD_RESET_REDIRECT_URL = 'http://10.0.2.2:3000/reset';
    process.env.ENROLLMENT_INVITE_BASE_URL = 'http://127.0.0.1:8081/register';
    process.env.ANDROID_SHA256_CERT_FINGERPRINTS =
      'aa:bb:cc:dd:ee:ff:00:11:22:33:44:55:66:77:88:99:aa:bb:cc:dd:ee:ff:00:11:22:33:44:55:66:77:88:99';

    const env = loadEnv();
    expect(env.appEnv).toBe('production');
    expect(env.emailRedirectUrl).toBe('https://stitchflow-backend-production-e577ff0c.up.railway.app/auth/callback');
    expect(env.passwordResetRedirectUrl).toBe('https://stitchflow-backend-production-e577ff0c.up.railway.app/auth/callback');
    expect(env.enrollmentInviteBaseUrl).toBe('https://stitchflow-backend-production-e577ff0c.up.railway.app/auth/invite');
    expect(env.androidSha256Fingerprints).toEqual([
      'AA:BB:CC:DD:EE:FF:00:11:22:33:44:55:66:77:88:99:AA:BB:CC:DD:EE:FF:00:11:22:33:44:55:66:77:88:99',
    ]);
  });

  it('serves Digital Asset Links JSON and HTTPS fallback HTML with strict security headers', () => {
    process.env.ANDROID_PACKAGE_NAME = 'com.stitchflow.app';
    process.env.ANDROID_SHA256_CERT_FINGERPRINTS =
      '11:22:33:44:55:66:77:88:99:00:11:22:33:44:55:66:77:88:99:00:11:22:33:44:55:66:77:88:99:00:11:22';

    const ctrl = new AppLinksController();
    const assetLinks = ctrl.assetLinks();
    expect(assetLinks).toEqual([
      {
        relation: ['delegate_permission/common.handle_all_urls'],
        target: {
          namespace: 'android_app',
          package_name: 'com.stitchflow.app',
          sha256_cert_fingerprints: [
            '11:22:33:44:55:66:77:88:99:00:11:22:33:44:55:66:77:88:99:00:11:22:33:44:55:66:77:88:99:00:11:22',
          ],
        },
      },
    ]);

    const headers: Record<string, string> = {};
    let sentBody = '';
    const mockRes: any = {
      setHeader: (k: string, v: string) => {
        headers[k] = v;
      },
      status: () => mockRes,
      send: (body: string) => {
        sentBody = body;
        return mockRes;
      },
    };
    ctrl.authCallbackFallback({ originalUrl: '/auth/callback?token_hash=abc123&type=recovery' } as any, mockRes);
    expect(headers['Referrer-Policy']).toBe('no-referrer');
    expect(headers['Cache-Control']).toContain('no-store');
    expect(headers['Content-Security-Policy']).toContain("script-src 'sha256-");
    expect(sentBody).toContain('stitchflow://auth/callback?token_hash=abc123&amp;type=recovery');
  });

  it('builds HTTPS invite links and enforces expiration, tampering, and revocation', async () => {
    process.env.APP_ENV = 'production';
    process.env.APP_LINK_DOMAIN = 'stitchflow-backend-production-e577ff0c.up.railway.app';
    process.env.ENROLLMENT_INVITE_SECRET = 'test-signing-secret-32-chars-minimum';

    const token = signEnrollmentInvite({
      orgId: 'org-1',
      factoryId: 'fac-1',
      orgCode: 'ORG-1',
      factoryCode: 'FAC-1',
      employeeId: 'EMP-101',
      email: 'emp101@stitchflow.com',
    });
    expect(token).toBeTruthy();
    const url = buildEnrollmentInviteUrl(token);
    expect(url).toMatch(/^https:\/\/stitchflow-backend-production-e577ff0c\.up\.railway\.app\/auth\/invite\?invite=/);

    const parsed = verifyEnrollmentInvite(token!);
    expect(parsed?.jti).toBeTruthy();
    expect(verifyEnrollmentInvite(`${token}tampered`)).toBeNull();
    expect(
      verifyEnrollmentInvite(
        signEnrollmentInvite(
          {
            orgId: 'org-1',
            factoryId: 'fac-1',
            orgCode: 'ORG-1',
            factoryCode: 'FAC-1',
            employeeId: 'EMP-101',
            email: 'emp101@stitchflow.com',
          },
          -10,
        )!,
      ),
    ).toBeNull();

    // Revocation via UsersService blocks subsequent registration
    const kv = new Map<string, unknown>();
    const mockRedis: any = {
      checkRateLimit: jest.fn().mockResolvedValue(true),
      setJson: jest.fn(async (k: string, v: unknown) => {
        kv.set(k, v);
      }),
      getJson: jest.fn(async (k: string) => kv.get(k) ?? null),
    };
    const mockAudit: any = { record: jest.fn().mockResolvedValue(undefined) };
    const usersService = new UsersService({} as any, mockRedis, mockAudit);

    // Cross-factory revocation attempt must fail
    await expect(
      usersService.revokeEnrollmentInvite(
        {
          id: 'fm-2',
          organizationId: 'org-1',
          assignedFactoryIds: ['fac-2'],
          role: 'factory-manager',
          employeeId: 'EMP-FM2',
          name: 'FM2',
          permissions: ['CAN_MANAGE_USERS'],
        } as any,
        { inviteToken: token! },
      ),
    ).rejects.toThrow(ForbiddenException);

    // Authorized revocation succeeds and blocks registration
    const revRes = await usersService.revokeEnrollmentInvite(
      {
        id: 'fm-1',
        organizationId: 'org-1',
        assignedFactoryIds: ['fac-1'],
        role: 'factory-manager',
        employeeId: 'EMP-FM1',
        name: 'FM1',
        permissions: ['CAN_MANAGE_USERS'],
      } as any,
      { inviteToken: token! },
    );
    expect(revRes.revoked).toBe(true);

    const reqService = new AccountRequestsService({ query: jest.fn() } as any, mockRedis, mockAudit);
    await expect(
      reqService.submitRegistrationRequest({
        employeeId: 'EMP-101',
        name: 'Test Employee',
        email: 'emp101@stitchflow.com',
        enrollmentToken: token!,
      }),
    ).rejects.toThrow(ForbiddenException);
  });

  it('verifies token_hash OTP links on backend without leaking login sessions on signup', async () => {
    const verifyOtp = jest.fn();
    const signOut = jest.fn().mockResolvedValue({});
    const mockDb: any = {
      getSupabasePublic: () => ({ auth: { verifyOtp } }),
      getSupabaseAdmin: () => ({ auth: { admin: { signOut } } }),
      query: jest.fn().mockResolvedValue({
        rows: [
          {
            id: 'user-1',
            organization_id: 'org-1',
            employee_id: 'EMP-101',
            name: 'Emp 101',
            role_code: 'operator',
            account_status: 'active',
          },
        ],
      }),
    };
    const authService = new AuthService(mockDb, {} as any, { record: jest.fn() } as any);

    verifyOtp.mockResolvedValueOnce({ data: { user: null }, error: { message: 'Token expired' } });
    await expect(
      authService.verifyEmailToken({ tokenHash: 'expired-hash-12345678', type: 'recovery' }),
    ).rejects.toThrow(UnauthorizedException);

    verifyOtp.mockResolvedValueOnce({
      data: { user: { id: 'user-1' }, session: { access_token: 'recovery-jwt-token' } },
      error: null,
    });
    const recoveryRes = await authService.verifyEmailToken({
      tokenHash: 'valid-recovery-hash-12345',
      type: 'recovery',
    });
    expect(recoveryRes.accessToken).toBe('recovery-jwt-token');

    verifyOtp.mockResolvedValueOnce({
      data: { user: { id: 'user-1' }, session: { access_token: 'signup-jwt-token' } },
      error: null,
    });
    const signupRes = await authService.verifyEmailToken({
      tokenHash: 'valid-signup-hash-123456',
      type: 'signup',
    });
    expect(signupRes.verified).toBe(true);
    expect((signupRes as any).accessToken).toBeUndefined();
    expect(signOut).toHaveBeenCalledWith('signup-jwt-token', 'local');
  });

  it('parses HTTPS App Links and stitchflow:// deep links across cold-start and warm-start routes', () => {
    const inviteParsed = parseAuthDeepLink(
      'https://stitchflow-backend-production-e577ff0c.up.railway.app/auth/invite?invite=tok123.sig456',
    );
    expect(inviteParsed.kind).toBe('invite_enroll');
    expect(getAuthRouteForDeepLink(inviteParsed)).toBe('/(auth)/register?invite=tok123.sig456');

    const tokenHashParsed = parseAuthDeepLink(
      'https://stitchflow-backend-production-e577ff0c.up.railway.app/auth/callback?token_hash=hash_abc&type=invite',
    );
    expect(tokenHashParsed.kind).toBe('token_hash');
    expect(getAuthRouteForDeepLink(tokenHashParsed)).toBe('/(auth)/reset-password?token_hash=hash_abc&type=invite');

    const implicitParsed = parseAuthDeepLink(
      'stitchflow://auth/callback#access_token=jwt_xyz&type=recovery',
    );
    expect(implicitParsed.kind).toBe('password_setup');
    expect(getAuthRouteForDeepLink(implicitParsed)).toBe('/(auth)/reset-password');

    const expiredParsed = parseAuthDeepLink(
      'https://stitchflow-backend-production-e577ff0c.up.railway.app/auth/callback#error=access_denied&error_code=otp_expired',
    );
    expect(expiredParsed.kind).toBe('error');
    expect(getAuthRouteForDeepLink(expiredParsed)).toBe('/(auth)/login?error_code=otp_expired');
  });

  it('normalizes stitchflow:/// and HTTPS/custom-scheme auth URLs via +native-intent before Expo Router matching', () => {
    expect(normalizeNativeIntentPath('stitchflow:///')).toBe('/');
    expect(normalizeNativeIntentPath('stitchflow://')).toBe('/');
    expect(normalizeNativeIntentPath('stitchflow://auth/callback')).toBe('/');

    expect(
      normalizeNativeIntentPath(
        'https://stitchflow-backend-production-e577ff0c.up.railway.app/auth/callback?token_hash=th_123&type=invite',
      ),
    ).toBe('/reset-password?token_hash=th_123&type=invite');

    expect(
      normalizeNativeIntentPath('stitchflow://auth/callback?token_hash=th_456&type=recovery'),
    ).toBe('/reset-password?token_hash=th_456&type=recovery');

    expect(
      normalizeNativeIntentPath(
        'https://stitchflow-backend-production-e577ff0c.up.railway.app/auth/callback?token_hash=th_789&type=signup',
      ),
    ).toBe('/login?token_hash=th_789&type=signup');

    expect(
      normalizeNativeIntentPath(
        'https://stitchflow-backend-production-e577ff0c.up.railway.app/auth/invite?invite=tok_1.sig_2',
      ),
    ).toBe('/register?invite=tok_1.sig_2');

    expect(
      normalizeNativeIntentPath('stitchflow://auth/callback#access_token=jwt_secret_abc&type=invite'),
    ).toBe('/reset-password');
    expect(consumePendingRecoveryDeepLink()).toBe('stitchflow://auth/callback#access_token=jwt_secret_abc&type=invite');

    expect(
      normalizeNativeIntentPath('stitchflow://login?error=access_denied&error_code=otp_expired'),
    ).toBe('/login?error_code=otp_expired');

    expect(normalizeNativeIntentPath('/jobs/123')).toBe('/jobs/123');
  });
});
