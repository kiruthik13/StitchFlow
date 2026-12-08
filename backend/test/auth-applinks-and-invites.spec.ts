jest.mock('@react-native-async-storage/async-storage', () => ({
  __esModule: true,
  default: {
    getItem: jest.fn().mockResolvedValue(null),
    setItem: jest.fn().mockResolvedValue(undefined),
    removeItem: jest.fn().mockResolvedValue(undefined),
  },
}), { virtual: true });

jest.mock('expo-secure-store', () => ({
  isAvailableAsync: jest.fn().mockResolvedValue(false),
  getItemAsync: jest.fn().mockResolvedValue(null),
  setItemAsync: jest.fn().mockResolvedValue(undefined),
  deleteItemAsync: jest.fn().mockResolvedValue(undefined),
}), { virtual: true });

import { ForbiddenException, UnauthorizedException } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { PermissionsGuard } from '../src/common/guards/permissions.guard';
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

  it('supports Method A direct MD/FM invitations, blocks FM escalation/cross-factory, and revokes requests', async () => {
    const mockAudit: any = { record: jest.fn().mockResolvedValue(undefined) };
    const mockRedis: any = {
      checkRateLimit: jest.fn().mockResolvedValue(true),
      setJson: jest.fn().mockResolvedValue(undefined),
      getJson: jest.fn().mockResolvedValue(null),
      del: jest.fn().mockResolvedValue(undefined),
      invalidateUserAuthCache: jest.fn().mockResolvedValue(undefined),
    };
    const mockAdminInvite = jest.fn().mockResolvedValue({
      data: { user: { id: 'auth-u-99' } },
      error: null,
    });

    const queries: string[] = [];
    const mockClient: any = {
      query: jest.fn(async (sql: string) => {
        queries.push(sql);
        if (sql.includes('FROM public.factories f')) {
          return { rows: [{ id: 'fac-1', portfolio_md_id: 'md-1' }], rowCount: 1 };
        }
        if (sql.includes('FROM public.profiles') && sql.includes('LIMIT 1')) {
          return { rows: [] };
        }
        if (sql.includes('FROM public.employee_enrollment') && sql.includes('LIMIT 1')) {
          return { rows: [] };
        }
        if (sql.includes('FROM auth.users') && sql.includes('LIMIT 1')) {
          return { rows: [] };
        }
        if (sql.includes('JOIN public.user_assignments ua')) {
          return { rows: [{ role_code: 'md', is_md_owner: true, line_id: null }] };
        }
        if (sql.includes('FROM public.account_creation_requests') && sql.includes('LIMIT 1')) {
          return { rows: [] };
        }
        if (sql.includes('INSERT INTO public.account_creation_requests')) {
          return { rows: [{ id: 'req-direct-1' }] };
        }
        if (sql.includes('FROM public.account_creation_requests WHERE id = $1 FOR UPDATE')) {
          return {
            rows: [
              {
                id: 'req-direct-1',
                organization_id: 'org-1',
                factory_id: 'fac-1',
                employee_id: 'EMP-999',
                full_name: 'Direct Emp',
                email: 'direct@stitchflow.com',
                requested_role: 'operator',
                resolved_role: 'operator',
                status: 'PENDING_APPROVAL',
                provisioning_attempts: 0,
                supabase_user_id: null,
                provisioned_profile_id: null,
              },
            ],
          };
        }
        if (sql.includes('FROM public.factories f') || sql.includes('INSERT INTO public.profiles')) {
          return { rows: [{ id: 'auth-u-99' }] };
        }
        if (sql.includes("SET status = 'EXPIRED'")) {
          return { rows: [{ id: 'req-direct-1', status: 'EXPIRED', employee_id: 'EMP-999', organization_id: 'org-1', factory_id: 'fac-1', full_name: 'Direct Emp', email: 'direct@stitchflow.com', resolved_role: 'operator', approved_role: 'operator', supabase_user_id: 'auth-u-99', provisioned_profile_id: 'auth-u-99', setup_email_sent_at: null }] };
        }
        return { rows: [{ id: 'row-1', status: 'AWAITING_VERIFICATION', employee_id: 'EMP-999', organization_id: 'org-1', factory_id: 'fac-1', full_name: 'Direct Emp', email: 'direct@stitchflow.com', resolved_role: 'operator', approved_role: 'operator', supabase_user_id: 'auth-u-99', provisioned_profile_id: 'auth-u-99', setup_email_sent_at: new Date().toISOString() }] };
      }),
    };
    const mockDb: any = {
      withTransaction: jest.fn(async (fn: (c: any) => any) => fn(mockClient)),
      query: jest.fn(async (sql: string) => {
        if (sql.includes('FROM public.account_creation_requests')) {
          return {
            rows: [
              {
                id: 'req-direct-1',
                organization_id: 'org-1',
                factory_id: 'fac-1',
                employee_id: 'EMP-999',
                full_name: 'Direct Emp',
                email: 'direct@stitchflow.com',
                status: 'AWAITING_VERIFICATION',
                supabase_user_id: 'auth-u-99',
                provisioned_profile_id: 'auth-u-99',
              },
            ],
          };
        }
        return { rows: [{ id: 'aud-1', action: 'DIRECT_EMPLOYEE_INVITATION_CREATED', actor_name: 'MD', actor_role: 'md', actor_employee_id: 'EMP-MD', reason: null, result: 'success', previous_values: null, new_values: {}, created_at: new Date().toISOString() }] };
      }),
      getSupabaseAdmin: () => ({
        auth: {
          admin: {
            inviteUserByEmail: mockAdminInvite,
            updateUserById: jest.fn().mockResolvedValue({}),
          },
        },
      }),
    };

    const service = new AccountRequestsService(mockDb, mockRedis, mockAudit);
    const fmActor: any = {
      id: 'fm-1',
      organizationId: 'org-1',
      assignedFactoryIds: ['fac-1'],
      role: 'factory-manager',
      employeeId: 'EMP-FM1',
      email: 'fm1@stitchflow.com',
      name: 'FM 1',
      permissions: ['CAN_MANAGE_USERS'],
    };

    // FM cannot invite another Factory Manager (role escalation blocked)
    await expect(
      service.inviteEmployeeDirectly(fmActor, {
        employeeId: 'EMP-999',
        fullName: 'Direct Emp',
        email: 'direct@stitchflow.com',
        factoryId: 'fac-1',
        role: 'factory-manager',
      }),
    ).rejects.toThrow(ForbiddenException);

    // FM cannot invite to unassigned factory
    await expect(
      service.inviteEmployeeDirectly(fmActor, {
        employeeId: 'EMP-999',
        fullName: 'Direct Emp',
        email: 'direct@stitchflow.com',
        factoryId: 'fac-other',
        role: 'operator',
      }),
    ).rejects.toThrow(ForbiddenException);

    // Authorized MD direct invitation succeeds and sends inviteUserByEmail
    const mdActor: any = {
      id: 'md-1',
      organizationId: 'org-1',
      assignedFactoryIds: ['fac-1'],
      role: 'md',
      employeeId: 'EMP-MD1',
      email: 'md1@stitchflow.com',
      name: 'MD 1',
      permissions: ['CAN_MANAGE_USERS'],
    };
    const invited = await service.inviteEmployeeDirectly(mdActor, {
      employeeId: 'EMP-999',
      fullName: 'Direct Emp',
      email: 'direct@stitchflow.com',
      factoryId: 'fac-1',
      role: 'operator',
    });
    expect(invited).toBeTruthy();
    expect(mockAdminInvite).toHaveBeenCalledTimes(1);

    // Audit history returns scoped entries
    const auditHistory = await service.getRequestAuditHistory(mdActor, 'req-direct-1');
    expect(auditHistory.items.length).toBeGreaterThan(0);

    // Revoking awaiting request clears Redis grant and transitions to EXPIRED
    mockClient.query.mockImplementationOnce(async () => ({
      rows: [
        {
          id: 'req-direct-1',
          organization_id: 'org-1',
          factory_id: 'fac-1',
          employee_id: 'EMP-999',
          email: 'direct@stitchflow.com',
          status: 'AWAITING_VERIFICATION',
          resolved_role: 'operator',
          approved_role: 'operator',
          supabase_user_id: 'auth-u-99',
          provisioned_profile_id: 'auth-u-99',
        },
      ],
    }));
    const revoked = await service.revokeRequest(mdActor, 'req-direct-1', { reason: 'Left company' });
    expect(revoked.status).toBe('EXPIRED');
    expect(mockRedis.del).toHaveBeenCalledWith('sf:auth:purpose_grant:auth-u-99');
  });

  it('persists sessions in SecureStore and deduplicates concurrent refresh requests', async () => {
    const SecureStore = require('expo-secure-store');
    const storeMap = new Map<string, string>();
    SecureStore.isAvailableAsync.mockResolvedValue(true);
    SecureStore.getItemAsync.mockImplementation(async (k: string) => storeMap.get(k) ?? null);
    SecureStore.setItemAsync.mockImplementation(async (k: string, v: string) => {
      storeMap.set(k, v);
    });
    SecureStore.deleteItemAsync.mockImplementation(async (k: string) => {
      storeMap.delete(k);
    });

    const { apiRequest, getStoredSession, saveStoredSession } = require('../../src/services/api/apiClient');
    await saveStoredSession({ accessToken: 'old-access', refreshToken: 'ref-1' });
    expect(storeMap.has('stitchflow_session_v1')).toBe(true);
    expect((await getStoredSession())?.accessToken).toBe('old-access');

    let refreshCount = 0;
    const origFetch = global.fetch;
    global.fetch = jest.fn(async (url: string, init?: any) => {
      if (String(url).endsWith('/auth/refresh')) {
        refreshCount += 1;
        return new Response(
          JSON.stringify({ accessToken: 'new-access', refreshToken: 'ref-2', expiresAt: 9999999999 }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        );
      }
      const auth = init?.headers?.Authorization;
      if (auth === 'Bearer old-access') {
        return new Response(JSON.stringify({ message: 'Expired' }), { status: 401 });
      }
      return new Response(JSON.stringify({ ok: true }), { status: 200 });
    }) as any;

    try {
      const [r1, r2] = await Promise.all([apiRequest('/auth/me'), apiRequest('/auth/me')]);
      expect(r1).toEqual({ ok: true });
      expect(r2).toEqual({ ok: true });
      expect(refreshCount).toBe(1);
    } finally {
      global.fetch = origFetch;
    }
  });

  it('blocks supervisor with 403 across all account approval, rejection, revocation, listing, and direct invite endpoints + PermissionsGuard', async () => {
    const supActor: any = {
      id: 'sup-1',
      organizationId: 'org-1',
      assignedFactoryIds: ['fac-1'],
      primaryFactoryId: 'fac-1',
      role: 'supervisor',
      employeeId: 'EMP-SUP1',
      email: 'sup1@stitchflow.com',
      name: 'Supervisor 1',
      permissions: ['CAN_APPROVE_SUBORDINATE_ACCOUNTS', 'CAN_VIEW_PRODUCTION'],
    };

    const reflector = {
      getAllAndOverride: jest.fn((key: string) =>
        key === 'permissions' ? ['CAN_MANAGE_USERS'] : undefined,
      ),
    } as unknown as Reflector;
    const guard = new PermissionsGuard(reflector);
    const execCtx = {
      getHandler: () => (() => {}),
      getClass: () => class {},
      switchToHttp: () => ({ getRequest: () => ({ user: supActor }) }),
    } as never;
    expect(() => guard.canActivate(execCtx)).toThrow(ForbiddenException);

    const pendingReq = {
      id: 'req-1',
      organization_id: 'org-1',
      factory_id: 'fac-1',
      employee_id: 'EMP-99',
      email: 'emp99@stitchflow.com',
      status: 'PENDING_APPROVAL',
      resolved_role: 'operator',
      approved_role: null,
      provisioned_profile_id: null,
      supabase_user_id: null,
    };
    const mockDb: any = {
      query: jest.fn(),
      withTransaction: jest.fn(async (cb: any) =>
        cb({ query: jest.fn().mockResolvedValue({ rows: [pendingReq] }) }),
      ),
      getSupabaseAdmin: jest.fn(),
    };
    const mockRedis: any = { get: jest.fn(), set: jest.fn(), del: jest.fn() };
    const service = new AccountRequestsService(mockDb, mockRedis, { record: jest.fn() } as any);

    await expect(service.listRequests(supActor, {})).rejects.toThrow(ForbiddenException);
    await expect(service.getPendingCount(supActor)).rejects.toThrow(ForbiddenException);
    await expect(service.getRequestDetails(supActor, 'req-1')).rejects.toThrow(ForbiddenException);
    await expect(service.approveRequest(supActor, 'req-1', {})).rejects.toThrow(ForbiddenException);
    await expect(
      service.rejectRequest(supActor, 'req-1', { reason: 'No access' }),
    ).rejects.toThrow(ForbiddenException);
    await expect(
      service.revokeRequest(supActor, 'req-1', { reason: 'No access' }),
    ).rejects.toThrow(ForbiddenException);
    await expect(
      service.inviteEmployeeDirectly(supActor, {
        employeeId: 'EMP-NEW',
        fullName: 'New Emp',
        email: 'new@stitchflow.com',
        factoryId: 'fac-1',
        role: 'operator',
      }),
    ).rejects.toThrow(ForbiddenException);
    expect(mockDb.getSupabaseAdmin).not.toHaveBeenCalled();
  });

  it('allows employee self-registration without pre-existing roster entry as unverified pending request and establishes enrollment upon MD/FM approval', async () => {
    const clientQueries: Array<{ sql: string; params: unknown[] }> = [];
    const mockClient = {
      query: jest.fn(async (sql: string, params: unknown[] = []) => {
        clientQueries.push({ sql, params });
        if (sql.includes('INSERT INTO public.account_creation_requests')) {
          return { rows: [{ id: 'req-self-1', created_at: '2026-12-07T00:00:00Z' }] };
        }
        return { rows: [] };
      }),
    };
    const mockDb: any = {
      query: jest.fn(async (sql: string) => {
        if (sql.includes('FROM employee_enrollment')) return { rows: [] };
        if (sql.includes('FROM public.factories f')) {
          return {
            rows: [
              {
                organization_id: 'org-1',
                factory_id: 'fac-1',
                organization_code: 'ORG-SF',
                factory_code: 'FAC-1',
                factory_name: 'Tirupur Unit 1',
              },
            ],
          };
        }
        if (sql.includes('FROM md_factory_assignments')) return { rows: [{ profile_id: 'md-1' }] };
        if (sql.includes('FROM profiles')) return { rows: [] };
        if (sql.includes('FROM account_creation_requests')) return { rows: [] };
        if (sql.includes("role_code = 'factory-manager'")) return { rows: [{ id: 'fm-1' }] };
        return { rows: [] };
      }),
      withTransaction: jest.fn(async (cb: any) => cb(mockClient)),
      getSupabaseAdmin: jest.fn(),
    };
    const outbox: any = { enqueueInTransaction: jest.fn(), scheduleDrain: jest.fn() };
    const service = new AccountRequestsService(
      mockDb,
      { get: jest.fn(), set: jest.fn(), del: jest.fn(), checkRateLimit: jest.fn().mockResolvedValue(true) } as any,
      { record: jest.fn() } as any,
      outbox,
    );

    const submitted = await service.submitRegistrationRequest({
      employeeId: 'EMP-SELF-1',
      name: 'Self Registered Worker',
      email: 'self.worker@stitchflow.com',
      organizationCode: 'ORG-SF',
      factoryCode: 'FAC-1',
    });

    expect(submitted.requestStatus).toBe('PENDING_APPROVAL');
    expect(submitted.resolvedRole).toBeNull();
    expect(
      clientQueries.some(
        (q) => q.sql.includes('INSERT INTO public.account_creation_requests') && q.params.includes(false),
      ),
    ).toBe(true);
    expect(mockDb.getSupabaseAdmin).not.toHaveBeenCalled();

    // Now MD approves and establishes enrollment + provisions account
    const pendingRow = {
      id: 'req-self-1',
      organization_id: 'org-1',
      factory_id: 'fac-1',
      employee_id: 'EMP-SELF-1',
      full_name: 'Self Registered Worker',
      email: 'self.worker@stitchflow.com',
      phone: null,
      designation: null,
      requested_role: 'operator',
      resolved_role: null,
      approved_role: null,
      enrollment_verified: false,
      unit_id: null,
      department_id: null,
      line_id: null,
      workstation_id: null,
      portfolio_md_id: 'md-1',
      assigned_approver_id: 'fm-1',
      status: 'PENDING_APPROVAL',
      supabase_user_id: null,
      provisioned_profile_id: null,
    };

    const approvalQueries: string[] = [];
    const approvalClient = {
      query: jest.fn(async (sql: string) => {
        approvalQueries.push(sql);
        if (sql.includes('FOR UPDATE')) return { rows: [pendingRow] };
        if (sql.includes('FROM public.profiles p')) {
          return { rows: [{ is_md_owner: true, line_id: null, role_code: 'md' }] };
        }
        if (sql.includes('FROM public.factories')) return { rows: [{ id: 'fac-1' }], rowCount: 1 };
        return { rows: [] };
      }),
    };
    const mockAdminInvite = jest.fn().mockResolvedValue({
      data: { user: { id: 'auth-self-1' } },
      error: null,
    });
    const approvalDb: any = {
      query: jest.fn(),
      withTransaction: jest.fn(async (cb: any) => cb(approvalClient)),
      getSupabaseAdmin: jest.fn(() => ({ auth: { admin: { inviteUserByEmail: mockAdminInvite } } })),
    };
    const approvalService = new AccountRequestsService(
      approvalDb,
      {
        get: jest.fn(),
        set: jest.fn(),
        del: jest.fn(),
        checkRateLimit: jest.fn().mockResolvedValue(true),
        invalidateUserAuthCache: jest.fn().mockResolvedValue(undefined),
      } as any,
      { record: jest.fn() } as any,
      outbox,
    );
    const mdActor: any = {
      id: 'md-1',
      organizationId: 'org-1',
      assignedFactoryIds: ['fac-1'],
      role: 'md',
      employeeId: 'EMP-MD1',
      email: 'md1@stitchflow.com',
      name: 'MD 1',
      permissions: ['CAN_MANAGE_USERS'],
    };

    const approved = await approvalService.approveRequest(mdActor, 'req-self-1', {
      role: 'operator',
    });
    expect(approved.status).toBe('AWAITING_VERIFICATION');
    expect(approved.approvedRole).toBe('operator');
    expect(approvalQueries.some((q) => q.includes('INSERT INTO public.employee_enrollment'))).toBe(true);
    expect(approvalQueries.some((q) => q.includes('enrollment_verified = TRUE'))).toBe(true);
    expect(mockAdminInvite).toHaveBeenCalledTimes(1);
  });
});
