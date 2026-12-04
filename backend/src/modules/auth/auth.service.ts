import {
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
      const { error: resetError } = await this.db.getSupabasePublic().auth.resetPasswordForEmail(email, {
        redirectTo: env.passwordResetRedirectUrl,
      });

      await this.audit.record({
        organizationId: profile.organization_id,
        actorId: profile.id,
        actorEmployeeId: profile.employee_id,
        actorName: profile.name,
        actorRole: profile.role_code,
        action: 'AUTH_PASSWORD_RECOVERY_REQUESTED',
        entityType: 'profile',
        entityId: profile.id,
        newValues: { redirectConfigured: Boolean(env.passwordResetRedirectUrl) },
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

  async completePasswordSetup(dto: CompletePasswordSetupDto) {
    const admin = this.db.getSupabaseAdmin();
    const { data, error } = await admin.auth.getUser(dto.accessToken);
    const authUser = data?.user as
      | { id?: string; email?: string; banned_until?: string | null }
      | undefined;

    if (error || !authUser?.id) {
      throw new UnauthorizedException({
        errorCode: 'ERR_INVALID_RECOVERY_TOKEN',
        message: 'This password setup or recovery link is invalid or has expired.',
      });
    }

    const isBanned = Boolean(authUser.banned_until && new Date(authUser.banned_until).getTime() > Date.now());
    if (isBanned) {
      throw new ForbiddenException({
        errorCode: 'ERR_ACCOUNT_INACTIVE',
        message: 'Account access is suspended. Contact your administrator.',
      });
    }

    const allowed = await this.redis.checkRateLimit(`sf:rl:pwd_setup:${authUser.id}`, 5, 300);
    if (!allowed) {
      throw new HttpException(
        { errorCode: 'ERR_RATE_LIMITED', message: 'Too many password update attempts. Please wait a few minutes.' },
        HttpStatus.TOO_MANY_REQUESTS,
      );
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
      [authUser.id],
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

    if (profile.account_status === 'pending') {
      const reqCheck = await this.db.query<{ status: string; approved_by: string | null }>(
        `SELECT status, approved_by
         FROM public.account_creation_requests
         WHERE provisioned_profile_id = $1 AND approved_by IS NOT NULL
         ORDER BY created_at DESC
         LIMIT 1`,
        [profile.id],
      );
      if (!reqCheck.rows.length || reqCheck.rows[0].status !== 'AWAITING_VERIFICATION') {
        throw new ForbiddenException({
          errorCode: 'ERR_ACCOUNT_INACTIVE',
          message: 'Account approval is still pending. Complete approval before setting a password.',
        });
      }
    }

    const { error: updateError } = await admin.auth.admin.updateUserById(authUser.id, {
      password: dto.password,
      email_confirm: true,
    });
    if (updateError) {
      throw new HttpException(
        {
          errorCode: 'ERR_PASSWORD_UPDATE_FAILED',
          message: updateError.message || 'Unable to set password right now.',
        },
        HttpStatus.BAD_REQUEST,
      );
    }

    let accountActivated = profile.account_status === 'active';
    if (profile.account_status === 'pending') {
      accountActivated = await this.tryFinalizeApprovedAccountOnVerifiedLogin(profile);
    }

    await this.redis.invalidateUserAuthCache(profile.id);
    await this.audit.record({
      organizationId: profile.organization_id,
      actorId: profile.id,
      actorEmployeeId: profile.employee_id,
      actorName: profile.name,
      actorRole: profile.role_code,
      action: 'AUTH_PASSWORD_SETUP_COMPLETED',
      entityType: 'profile',
      entityId: profile.id,
      newValues: { accountActivated },
      result: 'success',
    });

    return {
      updated: true,
      accountActivated,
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
