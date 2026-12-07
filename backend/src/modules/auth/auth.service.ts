import {
  ConflictException,
  ForbiddenException,
  HttpException,
  HttpStatus,
  Injectable,
  Logger,
  Optional,
  UnauthorizedException,
} from '@nestjs/common';
import * as crypto from 'crypto';
import { loadEnv } from '../../config/env.config';
import { DatabaseService } from '../../database/database.service';
import { AuditService } from '../audit/audit.service';
import { NotificationOutboxService } from '../notifications/notification-outbox.service';
import { RedisService } from '../redis/redis.service';
import { AccountRequestsService } from '../users/account-requests.service';
import {
  CompletePasswordSetupDto,
  ForgotPasswordDto,
  LoginDto,
  RefreshTokenDto,
  RegisterEmployeeDto,
  RegistrationStatusLookupDto,
  ResendVerificationDto,
  VerifyEmailTokenDto,
} from './auth.dto';

const GENERIC_FORGOT_PASSWORD_MESSAGE =
  'If an eligible account exists for this email address, password reset instructions will be sent.';

@Injectable()
export class AuthService {
  private readonly logger = new Logger(AuthService.name);
  constructor(
    private readonly db: DatabaseService,
    private readonly redis: RedisService,
    private readonly audit: AuditService,
    @Optional() private readonly outbox?: NotificationOutboxService,
    @Optional() private readonly accountRequests?: AccountRequestsService,
  ) {}

  private get requestsService(): AccountRequestsService {
    return (
      this.accountRequests ??
      new AccountRequestsService(this.db, this.redis, this.audit, this.outbox)
    );
  }

  async login(dto: LoginDto) {
    const email = dto.email.trim().toLowerCase();
    const allowed = await this.redis.checkRateLimit(`sf:rl:login:${email}`, 10, 60);
    if (!allowed) {
      throw new HttpException(
        { errorCode: 'ERR_RATE_LIMITED', message: 'Too many login attempts. Please wait a minute.' },
        HttpStatus.TOO_MANY_REQUESTS,
      );
    }

    const supabase = this.db.getSupabasePublic();
    const { data, error } = await supabase.auth.signInWithPassword({
      email,
      password: dto.password,
    });

    if (error || !data.session || !data.user) {
      throw new UnauthorizedException({
        errorCode: 'ERR_INVALID_CREDENTIALS',
        message: 'Invalid email or password',
      });
    }

    if (!data.user.email_confirmed_at) {
      throw new ForbiddenException({ errorCode: 'ERR_EMAIL_UNVERIFIED', message: 'Verify your email before continuing' });
    }

    const profileRes = await this.db.query<{
      id: string;
      organization_id: string;
      employee_id: string;
      name: string;
      role_code: string;
      account_status: string;
    }>(
      `SELECT id, organization_id, employee_id, name, role_code, account_status
       FROM public.profiles WHERE id = $1`,
      [data.user.id],
    );

    const profile = profileRes.rows[0];
    if (!profile) {
      throw new UnauthorizedException({
        errorCode: 'ERR_PROFILE_NOT_FOUND',
        message: 'Employee profile not found',
      });
    }

    if (profile.account_status === 'pending') {
      const activated = await this.tryFinalizeApprovedAccountOnVerifiedLogin(profile);
      if (activated) {
        profile.account_status = 'active';
      }
    }

    if (profile.account_status !== 'active') {
      throw new ForbiddenException({
        errorCode: 'ERR_ACCOUNT_INACTIVE',
        message: `Account status is ${profile.account_status}. Approval required.`,
      });
    }

    await this.audit.record({
      organizationId: profile.organization_id,
      actorId: profile.id,
      actorEmployeeId: profile.employee_id,
      actorName: profile.name,
      actorRole: profile.role_code,
      action: 'AUTH_LOGIN',
      entityType: 'profile',
      entityId: profile.id,
      result: 'success',
    });

    return {
      accessToken: data.session.access_token,
      refreshToken: data.session.refresh_token,
      expiresAt: data.session.expires_at,
      user: {
        id: profile.id,
        employeeId: profile.employee_id,
        name: profile.name,
        role: profile.role_code,
        organizationId: profile.organization_id,
      },
    };
  }

  async register(dto: RegisterEmployeeDto) {
    return this.requestsService.submitRegistrationRequest(dto);
  }

  async lookupRegistrationStatus(dto: RegistrationStatusLookupDto) {
    return this.requestsService.lookupRequestStatusByToken(dto.requestId, dto.statusToken);
  }

  async resendVerification(dto: ResendVerificationDto) {
    const email = dto.email.trim().toLowerCase();
    const allowed = await this.redis.checkRateLimit(`sf:rl:resend:${email}`, 3, 300);
    if (!allowed) {
      throw new HttpException(
        { errorCode: 'ERR_RATE_LIMITED', message: 'Too many verification email requests. Please wait a few minutes.' },
        HttpStatus.TOO_MANY_REQUESTS,
      );
    }

    const profileRes = await this.db.query<{ id: string; account_status: string }>(
      `SELECT id, account_status FROM public.profiles WHERE LOWER(btrim(email)) = $1`,
      [email],
    );
    const profile = profileRes.rows[0];
    if (profile && profile.account_status === 'pending') {
      const { data, error } = await this.db.getSupabaseAdmin().auth.admin.getUserById(profile.id);
      if (!error && data.user && !data.user.email_confirmed_at) {
        const result = await this.sendSignupVerificationEmail(email);
        if (!result.sent) {
          throw new HttpException(
            {
              errorCode: 'ERR_VERIFICATION_EMAIL_FAILED',
              message: result.warning || 'Unable to send verification email right now. Please try again shortly.',
            },
            HttpStatus.SERVICE_UNAVAILABLE,
          );
        }
      }
    }

    return {
      sent: true,
      message: 'If an account is awaiting email verification, a confirmation link has been sent.',
    };
  }

  private async tryFinalizeApprovedAccountOnVerifiedLogin(profile: {
    id: string;
    organization_id: string;
    employee_id: string;
    name: string;
    role_code: string;
  }): Promise<boolean> {
    try {
      const reqCheck = await this.db.query<{ id: string; factory_id: string; approved_by: string | null }>(
        `SELECT id, factory_id, approved_by
         FROM public.account_creation_requests
         WHERE provisioned_profile_id = $1
           AND status = 'AWAITING_VERIFICATION'
           AND approved_by IS NOT NULL
         LIMIT 1`,
        [profile.id],
      );
      if (!reqCheck?.rows?.length) {
        return false;
      }

      const finalized = await this.db.withTransaction(async (client) => {
        const lockedReq = await client.query<{
          id: string;
          factory_id: string;
          approved_by: string | null;
          status: string;
        }>(
          `SELECT id, factory_id, approved_by, status
           FROM public.account_creation_requests
           WHERE provisioned_profile_id = $1
           FOR UPDATE`,
          [profile.id],
        );
        const reqRow = lockedReq.rows[0];
        if (!reqRow || reqRow.status !== 'AWAITING_VERIFICATION' || !reqRow.approved_by) {
          return false;
        }

        const lockedProf = await client.query<{ account_status: string }>(
          `SELECT account_status FROM public.profiles WHERE id = $1 FOR UPDATE`,
          [profile.id],
        );
        if (lockedProf.rows[0]?.account_status !== 'pending') {
          return false;
        }

        await client.query(
          `UPDATE public.profiles
           SET account_status = 'active', updated_by = $2, updated_at = NOW()
           WHERE id = $1`,
          [profile.id, profile.id],
        );
        await client.query(
          `UPDATE public.account_creation_requests
           SET status = 'ACTIVE', activated_at = NOW()
           WHERE id = $1`,
          [reqRow.id],
        );

        await this.audit.record(
          {
            organizationId: profile.organization_id,
            factoryId: reqRow.factory_id,
            actorId: profile.id,
            actorEmployeeId: profile.employee_id,
            actorName: profile.name,
            actorRole: profile.role_code,
            action: 'ACCOUNT_ACTIVATED',
            entityType: 'account_creation_request',
            entityId: reqRow.id,
            previousValues: { accountStatus: 'pending', requestStatus: 'AWAITING_VERIFICATION' },
            newValues: { accountStatus: 'active', requestStatus: 'ACTIVE', provisionedProfileId: profile.id },
            result: 'success',
          },
          client,
        );

        if (this.outbox) {
          await this.outbox.enqueueInTransaction(client, {
            organizationId: profile.organization_id,
            factoryId: reqRow.factory_id,
            eventType: 'ACCOUNT_ACTIVATED',
            actorUserId: null,
            entityType: 'account_creation_request',
            entityId: reqRow.id,
            idempotencyKey: `ACCOUNT_ACTIVATED:${reqRow.id}`,
            payload: {
              requestId: reqRow.id,
              provisionedProfileId: profile.id,
              employeeId: profile.employee_id,
              approvedBy: reqRow.approved_by,
            },
          });
        }
        return true;
      });

      if (finalized) {
        await this.redis.invalidateUserAuthCache(profile.id);
        this.outbox?.scheduleDrain();
      }
      return finalized;
    } catch (err) {
      // Pre-0028 database or mock without account_creation_requests keeps strict pending block
      if ((err as { code?: string })?.code === '42P01') {
        return false;
      }
      return false;
    }
  }

  private async sendSignupVerificationEmail(email: string): Promise<{ sent: boolean; warning: string | null }> {
    const redirectUrl = loadEnv().emailRedirectUrl;
    let timer: NodeJS.Timeout | undefined;
    try {
      const resendPromise = this.db.getSupabasePublic().auth.resend({
        type: 'signup',
        email,
        ...(redirectUrl ? { options: { emailRedirectTo: redirectUrl } } : {}),
      });
      const timeoutPromise = new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new Error('Verification email request timed out')), 10000);
        timer.unref?.();
      });
      const confirmation = await Promise.race([resendPromise, timeoutPromise]);
      if (confirmation.error) {
        this.logger.warn(`Employee verification email delivery requires attention: ${confirmation.error.message}`);
        return {
          sent: false,
          warning: 'Verification email delivery was delayed or rate-limited. Please use Resend Verification Email.',
        };
      }
      return { sent: true, warning: null };
    } catch {
      this.logger.warn('Employee verification email request failed or timed out');
      return {
        sent: false,
        warning: 'Verification email request failed or timed out. Please use Resend Verification Email.',
      };
    } finally {
      if (timer) clearTimeout(timer);
    }
  }

  async refresh(dto: RefreshTokenDto) {
    const supabase = this.db.getSupabasePublic();
    const { data, error } = await supabase.auth.refreshSession({
      refresh_token: dto.refreshToken,
    });
    if (error || !data.session || !data.user?.email_confirmed_at) {
      throw new UnauthorizedException({
        errorCode: 'ERR_INVALID_REFRESH_TOKEN',
        message: 'Session refresh failed',
      });
    }
    const profile = await this.db.query(
      `SELECT 1 FROM public.profiles WHERE id = $1 AND account_status = 'active'`,
      [data.user.id],
    );
    if (profile.rows.length === 0) {
      throw new ForbiddenException({ errorCode: 'ERR_ACCOUNT_INACTIVE', message: 'Account approval is required' });
    }
    return {
      accessToken: data.session.access_token,
      refreshToken: data.session.refresh_token,
      expiresAt: data.session.expires_at,
    };
  }

  async forgotPassword(dto: ForgotPasswordDto) {
    const email = dto.email.trim().toLowerCase();
    const startedAt = Date.now();

    // Unconditional rate limiting on normalized email prevents burst probing without leaking existence
    const burstAllowed = await this.redis.checkRateLimit(`sf:rl:forgot:burst:${email}`, 5, 300);
    if (!burstAllowed) {
      throw new HttpException(
        { errorCode: 'ERR_RATE_LIMITED', message: 'Too many password recovery requests. Please try again later.' },
        HttpStatus.TOO_MANY_REQUESTS,
      );
    }

    try {
      const profileRes = await this.db.query<{
        id: string;
        organization_id: string;
        employee_id: string;
        name: string;
        role_code: string;
        account_status: string;
      }>(
        `SELECT id, organization_id, employee_id, name, role_code, account_status
         FROM public.profiles
         WHERE LOWER(btrim(email)) = $1
         LIMIT 1`,
        [email],
      );
      const profile = profileRes.rows[0];

      // Must exist and hold strictly active profile status (blocks pending, rejected, suspended)
      if (!profile || profile.account_status !== 'active') {
        return { message: GENERIC_FORGOT_PASSWORD_MESSAGE };
      }

      // Check account_creation_requests when migration 0028 is applied: latest request for user/email must be ACTIVE if present
      let hasBlockingRequest = false;
      try {
        const reqCheck = await this.db.query<{ status: string }>(
          `SELECT status
           FROM public.account_creation_requests
           WHERE provisioned_profile_id = $1 OR LOWER(btrim(email)) = $2
           ORDER BY created_at DESC
           LIMIT 1`,
          [profile.id, email],
        );
        const latestStatus = reqCheck?.rows?.[0]?.status;
        hasBlockingRequest = Boolean(latestStatus && latestStatus !== 'ACTIVE');
      } catch (err) {
        if ((err as { code?: string })?.code !== '42P01') {
          hasBlockingRequest = true;
        }
      }
      if (hasBlockingRequest) {
        return { message: GENERIC_FORGOT_PASSWORD_MESSAGE };
      }

      // Verify corresponding Supabase Auth identity exists, email matches, confirmed, and not banned
      const { data: authData, error: authErr } = await this.db.getSupabaseAdmin().auth.admin.getUserById(profile.id);
      const authUser = authData?.user as
        | { id?: string; email?: string; email_confirmed_at?: string | null; banned_until?: string | null }
        | undefined;
      const isBanned = Boolean(authUser?.banned_until && new Date(authUser.banned_until).getTime() > Date.now());
      if (
        authErr ||
        !authUser ||
        authUser.email?.trim().toLowerCase() !== email ||
        !authUser.email_confirmed_at ||
        isBanned
      ) {
        return { message: GENERIC_FORGOT_PASSWORD_MESSAGE };
      }

      // Cooldown protection against duplicate email floods for an eligible user (returns identical generic response)
      const cooldownOk = await this.redis.checkRateLimit(`sf:rl:forgot:dispatch:${email}`, 1, 60);
      if (!cooldownOk) {
        return { message: GENERIC_FORGOT_PASSWORD_MESSAGE };
      }

      const env = loadEnv();
      const grantKey = `sf:auth:purpose_grant:${profile.id}`;
      const purposeGrantId = crypto.randomUUID();
      const issuedAtSec = Math.floor(Date.now() / 1000);
      const expiresAtSec = issuedAtSec + 3600;
      if (typeof this.redis.setJson === 'function') {
        await this.redis.setJson(
          grantKey,
          {
            jti: purposeGrantId,
            purpose: 'recovery',
            issuedAtSec,
            expiresAtSec,
          },
          3600,
        );
      }

      const { error: resetError } = await this.db.getSupabasePublic().auth.resetPasswordForEmail(email, {
        redirectTo: env.passwordResetRedirectUrl,
      });
      if (resetError && typeof this.redis.del === 'function') {
        await this.redis.del(grantKey);
      }

      await this.audit.record({
        organizationId: profile.organization_id,
        actorId: profile.id,
        actorEmployeeId: profile.employee_id,
        actorName: profile.name,
        actorRole: profile.role_code,
        action: 'AUTH_PASSWORD_RECOVERY_REQUESTED',
        entityType: 'profile',
        entityId: profile.id,
        newValues: {
          redirectConfigured: Boolean(env.passwordResetRedirectUrl),
          purposeGrantId,
          purpose: 'recovery',
          issuedAtSec,
          expiresAtSec,
        },
        result: resetError ? 'failed' : 'success',
      });

      if (resetError) {
        this.logger.warn(`Password recovery dispatch requires attention for profile ${profile.id}: ${resetError.message}`);
      }
    } catch {
      // Never leak existence, DB failures, or Auth errors to unauthenticated callers
    } finally {
      if (process.env.NODE_ENV !== 'test') {
        const targetFloorMs = 220 + crypto.randomInt(0, 41);
        const remaining = targetFloorMs - (Date.now() - startedAt);
        if (remaining > 0) {
          await new Promise((resolve) => setTimeout(resolve, remaining));
        }
      }
    }

    return { message: GENERIC_FORGOT_PASSWORD_MESSAGE };
  }

  private parseRecoveryOrInviteClaims(token: string): {
    sub: string;
    exp: number;
    iat: number | null;
    sessionId: string | null;
    amrMethods: string[];
  } {
    const parts = token.split('.');
    if (parts.length !== 3 || !parts[0] || !parts[1] || !parts[2]) {
      throw new UnauthorizedException({
        errorCode: 'ERR_INVALID_RECOVERY_TOKEN',
        message: 'This password setup or recovery link is invalid or has expired.',
      });
    }

    let payload: Record<string, unknown>;
    try {
      payload = JSON.parse(Buffer.from(parts[1], 'base64url').toString('utf8')) as Record<string, unknown>;
    } catch {
      throw new UnauthorizedException({
        errorCode: 'ERR_INVALID_RECOVERY_TOKEN',
        message: 'This password setup or recovery link is invalid or has expired.',
      });
    }

    const env = loadEnv();
    if (env.supabaseUrl) {
      const expectedIssuer = new URL('/auth/v1', env.supabaseUrl).href;
      if (payload.iss !== expectedIssuer) {
        throw new UnauthorizedException({
          errorCode: 'ERR_INVALID_RECOVERY_TOKEN',
          message: 'This password setup or recovery link is invalid or has expired.',
        });
      }
    }

    const nowSec = Math.floor(Date.now() / 1000);
    const exp = typeof payload.exp === 'number' ? payload.exp : Number(payload.exp);
    const iatRaw = typeof payload.iat === 'number' ? payload.iat : Number(payload.iat);
    const iat = Number.isInteger(iatRaw) && iatRaw > 0 ? iatRaw : null;
    if (
      payload.aud !== 'authenticated' ||
      typeof payload.sub !== 'string' ||
      !Number.isInteger(exp) ||
      exp <= nowSec
    ) {
      throw new UnauthorizedException({
        errorCode: 'ERR_INVALID_RECOVERY_TOKEN',
        message: 'This password setup or recovery link is invalid or has expired.',
      });
    }

    const amrRaw = Array.isArray(payload.amr) ? payload.amr : [];
    const amrMethods = amrRaw
      .map((entry) => (entry && typeof entry === 'object' ? String((entry as { method?: unknown }).method ?? '').toLowerCase() : ''))
      .filter(Boolean);

    // Reject password/TOTP login sessions immediately; note that 'otp'/'magiclink' are NOT treated as proof of purpose on their own.
    const allowedMethods = new Set(['recovery', 'otp', 'invite', 'magiclink']);
    if (amrMethods.length === 0 || !amrMethods.every((m) => allowedMethods.has(m))) {
      throw new ForbiddenException({
        errorCode: 'ERR_INVALID_RECOVERY_TOKEN',
        message: 'Ordinary login sessions cannot be used for password setup or recovery. Use the link sent to your email.',
      });
    }

    const sessionId = typeof payload.session_id === 'string' && payload.session_id.trim()
      ? payload.session_id.trim()
      : null;

    return {
      sub: payload.sub,
      exp,
      iat,
      sessionId,
      amrMethods,
    };
  }

  async verifyEmailToken(dto: VerifyEmailTokenDto) {
    const supabase = this.db.getSupabasePublic();
    const { data, error } = await supabase.auth.verifyOtp({
      token_hash: dto.tokenHash.trim(),
      type: dto.type,
    });

    if (error || !data?.user) {
      throw new UnauthorizedException({
        errorCode: 'ERR_INVALID_RECOVERY_TOKEN',
        message: 'This verification or setup link is invalid, expired, or has already been used.',
      });
    }

    const profileRes = await this.db.query<{
      id: string;
      organization_id: string;
      employee_id: string;
      name: string;
      role_code: string;
      account_status: string;
    }>(
      `SELECT id, organization_id, employee_id, name, role_code, account_status
       FROM public.profiles WHERE id = $1`,
      [data.user.id],
    );
    const profile = profileRes.rows[0];
    if (!profile) {
      throw new UnauthorizedException({
        errorCode: 'ERR_PROFILE_NOT_FOUND',
        message: 'Employee profile not found',
      });
    }

    if (profile.account_status !== 'active' && profile.account_status !== 'pending') {
      throw new ForbiddenException({
        errorCode: 'ERR_ACCOUNT_INACTIVE',
        message: `Account status is ${profile.account_status}. Approval required.`,
      });
    }

    if (dto.type === 'signup' || dto.type === 'email') {
      if (profile.account_status === 'pending') {
        await this.tryFinalizeApprovedAccountOnVerifiedLogin(profile);
      }
      if (data.session?.access_token) {
        await this.db.getSupabaseAdmin().auth.admin.signOut?.(data.session.access_token, 'local').catch(() => {});
      }
      return {
        verified: true,
        type: dto.type,
        message: 'Email verified successfully. You can now sign in with your employee email and password.',
      };
    }

    if (!data.session?.access_token) {
      throw new UnauthorizedException({
        errorCode: 'ERR_INVALID_RECOVERY_TOKEN',
        message: 'This setup or recovery link did not produce a valid verification session. Request a fresh link.',
      });
    }

    return {
      verified: true,
      type: dto.type,
      accessToken: data.session.access_token,
      message: 'Verification successful. Create your new password to continue.',
    };
  }

  async completePasswordSetup(dto: CompletePasswordSetupDto) {
    const claims = this.parseRecoveryOrInviteClaims(dto.accessToken);
    const admin = this.db.getSupabaseAdmin();
    const { data, error } = await admin.auth.getUser(dto.accessToken);
    const authUser = data?.user as
      | {
          id?: string;
          email?: string;
          email_confirmed_at?: string | null;
          banned_until?: string | null;
          recovery_sent_at?: string | null;
          invited_at?: string | null;
          app_metadata?: Record<string, unknown>;
        }
      | undefined;

    if (error || !authUser?.id || authUser.id !== claims.sub) {
      throw new UnauthorizedException({
        errorCode: 'ERR_INVALID_RECOVERY_TOKEN',
        message: 'This password setup or recovery link is invalid or has expired.',
      });
    }
    const verifiedUserId = authUser.id;

    const isBanned = Boolean(authUser.banned_until && new Date(authUser.banned_until).getTime() > Date.now());
    if (isBanned) {
      throw new ForbiddenException({
        errorCode: 'ERR_ACCOUNT_INACTIVE',
        message: 'Account access is suspended. Contact your administrator.',
      });
    }

    if (!authUser.email_confirmed_at) {
      throw new ForbiddenException({
        errorCode: 'ERR_EMAIL_UNVERIFIED',
        message: 'Verify your email through the setup or recovery link before setting a password.',
      });
    }

    const allowed = await this.redis.checkRateLimit(`sf:rl:pwd_setup:${authUser.id}`, 5, 300);
    if (!allowed) {
      throw new HttpException(
        { errorCode: 'ERR_RATE_LIMITED', message: 'Too many password update attempts. Please wait a few minutes.' },
        HttpStatus.TOO_MANY_REQUESTS,
      );
    }

    const tokenDigest = crypto.createHash('sha256').update(dto.accessToken).digest('hex');
    const lockTtl = Math.max(300, claims.exp - Math.floor(Date.now() / 1000) + 86400);
    const tokenLockKey = `sf:pwd_setup:token:${tokenDigest}`;
    const sessionLockKey = claims.sessionId ? `sf:pwd_setup:session:${claims.sessionId}` : null;

    const claimedToken =
      typeof this.redis.acquireOneTimeKey === 'function'
        ? await this.redis.acquireOneTimeKey(tokenLockKey, lockTtl)
        : true;
    const claimedSession =
      claimedToken && sessionLockKey && typeof this.redis.acquireOneTimeKey === 'function'
        ? await this.redis.acquireOneTimeKey(sessionLockKey, lockTtl)
        : claimedToken;

    if (!claimedToken || !claimedSession) {
      if (claimedToken && !claimedSession && typeof this.redis.releaseOneTimeKey === 'function') {
        await this.redis.releaseOneTimeKey(tokenLockKey);
      }
      throw new ConflictException({
        errorCode: 'ERR_RECOVERY_TOKEN_USED',
        message: 'This setup or recovery link has already been used. Request a new link if needed.',
      });
    }

    const purposeGrantKey = `sf:auth:purpose_grant:${verifiedUserId}`;
    const redisGrant =
      typeof this.redis.getJson === 'function'
        ? await this.redis.getJson<{
            jti: string;
            purpose: 'invite' | 'recovery';
            issuedAtSec: number;
            expiresAtSec: number;
          }>(purposeGrantKey)
        : null;

    let outcome: { profileId: string; accountActivated: boolean };
    try {
      outcome = await this.db.withTransaction(async (client) => {
        const profileRes = await client.query<{
          id: string;
          organization_id: string;
          employee_id: string;
          name: string;
          role_code: string;
          account_status: string;
        }>(
          `SELECT id, organization_id, employee_id, name, role_code, account_status
           FROM public.profiles WHERE id = $1 FOR UPDATE`,
          [authUser.id],
        );
        const profile = profileRes.rows[0];
        if (!profile) {
          throw new UnauthorizedException({
            errorCode: 'ERR_PROFILE_NOT_FOUND',
            message: 'Employee profile not found',
          });
        }

        const replayCheck = await client.query<{ exists: boolean }>(
          `SELECT EXISTS (
             SELECT 1 FROM public.audit_logs
             WHERE entity_id = $1
               AND action = 'AUTH_PASSWORD_SETUP_COMPLETED'
               AND result = 'success'
               AND (
                 new_values->>'tokenDigest' = $2
                 OR ($3::text IS NOT NULL AND new_values->>'sessionId' = $3)
               )
           ) AS exists`,
          [profile.id, tokenDigest, claims.sessionId],
        );
        if (replayCheck.rows[0]?.exists) {
          throw new ConflictException({
            errorCode: 'ERR_RECOVERY_TOKEN_USED',
            message: 'This setup or recovery link has already been used. Request a new link if needed.',
          });
        }

        if (profile.account_status !== 'active' && profile.account_status !== 'pending') {
          throw new ForbiddenException({
            errorCode: 'ERR_ACCOUNT_INACTIVE',
            message: `Account status is ${profile.account_status}. Approval required.`,
          });
        }

        const assignCheck = await client.query<{ id: string }>(
          `SELECT ua.id
           FROM public.user_assignments ua
           JOIN public.factories f ON f.id = ua.factory_id AND f.is_active = TRUE
           WHERE ua.profile_id = $1 AND ua.is_active = TRUE
           LIMIT 1`,
          [profile.id],
        );
        if (!assignCheck.rows.length) {
          throw new ForbiddenException({
            errorCode: 'ERR_ACCOUNT_INACTIVE',
            message: 'No active factory assignment found for this account.',
          });
        }

        const nowSec = Math.floor(Date.now() / 1000);
        let activeGrant = redisGrant;
        let pendingReq: { id: string; factory_id: string; approved_by: string | null; status: string } | null = null;
        if (profile.account_status === 'pending') {
          const reqCheck = await client.query<{
            id: string;
            factory_id: string;
            approved_by: string | null;
            status: string;
          }>(
            `SELECT id, factory_id, approved_by, status
             FROM public.account_creation_requests
             WHERE provisioned_profile_id = $1 AND approved_by IS NOT NULL
             ORDER BY created_at DESC
             LIMIT 1
             FOR UPDATE`,
            [profile.id],
          );
          pendingReq = reqCheck.rows[0] ?? null;
          if (!pendingReq || pendingReq.status !== 'AWAITING_VERIFICATION') {
            throw new ForbiddenException({
              errorCode: 'ERR_ACCOUNT_INACTIVE',
              message: 'Account approval is still pending. Complete approval before setting a password.',
            });
          }
          if (activeGrant) {
            if (activeGrant.expiresAtSec <= nowSec) {
              throw new UnauthorizedException({
                errorCode: 'ERR_INVALID_RECOVERY_TOKEN',
                message: 'This setup link has expired. Request a fresh setup link.',
              });
            }
            if (claims.iat !== null && claims.iat < activeGrant.issuedAtSec - 15) {
              throw new ForbiddenException({
                errorCode: 'ERR_INVALID_RECOVERY_TOKEN',
                message: 'Sessions created before the setup invitation cannot be used. Open the setup link sent to your email.',
              });
            }
          }
        } else {
          // Active account password recovery MUST be backed by an unconsumed server-issued recovery grant (never AMR alone).
          if (!activeGrant || activeGrant.purpose !== 'recovery') {
            const grantRes = await client.query<{
              purpose_grant_id: string | null;
              issued_at_sec: string | null;
              expires_at_sec: string | null;
            }>(
              `SELECT
                 new_values->>'purposeGrantId' AS purpose_grant_id,
                 new_values->>'issuedAtSec' AS issued_at_sec,
                 new_values->>'expiresAtSec' AS expires_at_sec
               FROM public.audit_logs
               WHERE entity_id = $1
                 AND action = 'AUTH_PASSWORD_RECOVERY_REQUESTED'
                 AND result = 'success'
               ORDER BY created_at DESC
               LIMIT 1`,
              [profile.id],
            );
            const row = grantRes.rows[0];
            if (row?.purpose_grant_id && row.issued_at_sec && row.expires_at_sec) {
              const consumedRes = await client.query<{ exists: boolean }>(
                `SELECT EXISTS (
                   SELECT 1 FROM public.audit_logs
                   WHERE entity_id = $1
                     AND action = 'AUTH_PASSWORD_SETUP_COMPLETED'
                     AND result = 'success'
                     AND new_values->>'purposeGrantId' = $2
                 ) AS exists`,
                [profile.id, row.purpose_grant_id],
              );
              if (!consumedRes.rows[0]?.exists) {
                activeGrant = {
                  jti: row.purpose_grant_id,
                  purpose: 'recovery',
                  issuedAtSec: Number(row.issued_at_sec),
                  expiresAtSec: Number(row.expires_at_sec),
                };
              }
            }
          }

          if (!activeGrant || activeGrant.purpose !== 'recovery') {
            throw new ForbiddenException({
              errorCode: 'ERR_INVALID_RECOVERY_TOKEN',
              message: 'No active password recovery authorization was found. Request a password reset link first.',
            });
          }
          if (activeGrant.expiresAtSec <= nowSec) {
            throw new UnauthorizedException({
              errorCode: 'ERR_INVALID_RECOVERY_TOKEN',
              message: 'This password recovery link has expired. Request a new link.',
            });
          }
          if (claims.iat !== null && claims.iat < activeGrant.issuedAtSec - 15) {
            throw new ForbiddenException({
              errorCode: 'ERR_INVALID_RECOVERY_TOKEN',
              message: 'Ordinary login sessions created before the recovery request cannot reset your password.',
            });
          }
          if (authUser.recovery_sent_at) {
            const recoverySentSec = Math.floor(Date.parse(authUser.recovery_sent_at) / 1000);
            if (!Number.isFinite(recoverySentSec) || recoverySentSec < activeGrant.issuedAtSec - 15) {
              throw new ForbiddenException({
                errorCode: 'ERR_INVALID_RECOVERY_TOKEN',
                message: 'This session does not match the latest password recovery dispatch.',
              });
            }
            if (claims.iat !== null && claims.iat < recoverySentSec) {
              throw new ForbiddenException({
                errorCode: 'ERR_INVALID_RECOVERY_TOKEN',
                message: 'Ordinary login sessions created before the recovery email was sent cannot reset your password.',
              });
            }
          } else if (authUser.app_metadata) {
            throw new ForbiddenException({
              errorCode: 'ERR_INVALID_RECOVERY_TOKEN',
              message: 'This session is not a verified password recovery session.',
            });
          }
        }

        let accountActivated = profile.account_status === 'active';
        if (profile.account_status === 'pending' && pendingReq) {
          await client.query(
            `UPDATE public.profiles
             SET account_status = 'active', updated_by = $2, updated_at = NOW()
             WHERE id = $1`,
            [profile.id, profile.id],
          );
          await client.query(
            `UPDATE public.account_creation_requests
             SET status = 'ACTIVE', activated_at = NOW()
             WHERE id = $1`,
            [pendingReq.id],
          );
          await this.audit.record(
            {
              organizationId: profile.organization_id,
              factoryId: pendingReq.factory_id,
              actorId: profile.id,
              actorEmployeeId: profile.employee_id,
              actorName: profile.name,
              actorRole: profile.role_code,
              action: 'ACCOUNT_ACTIVATED_ON_VERIFIED_LOGIN',
              entityType: 'account_creation_request',
              entityId: pendingReq.id,
              previousValues: { accountStatus: 'pending', requestStatus: 'AWAITING_VERIFICATION' },
              newValues: { accountStatus: 'active', requestStatus: 'ACTIVE', provisionedProfileId: profile.id },
              result: 'success',
            },
            client,
          );
          if (this.outbox) {
            await this.outbox.enqueueInTransaction(client, {
              organizationId: profile.organization_id,
              factoryId: pendingReq.factory_id,
              eventType: 'ACCOUNT_ACTIVATED',
              actorUserId: null,
              entityType: 'account_creation_request',
              entityId: pendingReq.id,
              idempotencyKey: `ACCOUNT_ACTIVATED:${pendingReq.id}`,
              payload: {
                requestId: pendingReq.id,
                provisionedProfileId: profile.id,
                employeeId: profile.employee_id,
                approvedBy: pendingReq.approved_by,
              },
            });
          }
          accountActivated = true;
        }

        await this.audit.record(
          {
            organizationId: profile.organization_id,
            actorId: profile.id,
            actorEmployeeId: profile.employee_id,
            actorName: profile.name,
            actorRole: profile.role_code,
            action: 'AUTH_PASSWORD_SETUP_COMPLETED',
            entityType: 'profile',
            entityId: profile.id,
            newValues: {
              accountActivated,
              tokenDigest,
              sessionId: claims.sessionId,
              authMethods: claims.amrMethods,
              purposeGrantId: activeGrant?.jti ?? null,
            },
            result: 'success',
          },
          client,
        );

        // Update Auth password only after all DB validations and state transitions succeed.
        const { error: updateError } = await admin.auth.admin.updateUserById(verifiedUserId, {
          password: dto.password,
        });
        if (updateError) {
          throw new HttpException(
            {
              errorCode: 'ERR_PASSWORD_UPDATE_FAILED',
              message: 'Unable to update password right now. Ensure it meets security requirements and request a fresh link if needed.',
            },
            HttpStatus.BAD_REQUEST,
          );
        }

        return { profileId: profile.id, accountActivated };
      });
    } catch (err) {
      if (typeof this.redis.releaseOneTimeKey === 'function') {
        await this.redis.releaseOneTimeKey(tokenLockKey);
        if (sessionLockKey) await this.redis.releaseOneTimeKey(sessionLockKey);
      }
      throw err;
    }

    if (typeof this.redis.del === 'function') {
      await this.redis.del(purposeGrantKey);
    }

    await admin.auth.admin.signOut?.(dto.accessToken, 'local').catch(() => {});
    await this.redis.invalidateUserAuthCache(outcome.profileId);
    if (outcome.accountActivated) {
      this.outbox?.scheduleDrain();
    }

    return {
      updated: true,
      accountActivated: outcome.accountActivated,
      message: 'Password updated successfully. You can now sign in with your employee email and password.',
    };
  }

  async logout(userId: string, accessToken: string) {
    const { error } = await this.db.getSupabaseAdmin().auth.admin.signOut(accessToken, 'local');
    if (error) {
      throw new HttpException({ errorCode: 'ERR_LOGOUT_FAILED', message: 'Unable to revoke the session' }, HttpStatus.SERVICE_UNAVAILABLE);
    }
    await this.redis.invalidateUserAuthCache(userId);
    return { message: 'Logged out successfully' };
  }
}
