import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Injectable,
  Logger,
  NotFoundException,
} from '@nestjs/common';
import { PoolClient } from 'pg';
import { loadEnv } from '../../config/env.config';
import { DatabaseService } from '../../database/database.service';
import { AuditService } from '../audit/audit.service';
import { RedisService } from '../redis/redis.service';

export interface EnrollMdInput {
  organizationId: string;
  employeeId: string;
  name: string;
  email: string;
  password: string;
  factoryIds: string[];
  primaryFactoryId?: string;
  phone?: string;
  designation?: string;
}

export interface AssignMdFactoriesInput {
  factoryIds: string[];
  primaryFactoryId?: string;
}

export interface TransferMdOwnershipInput {
  fromMdId: string;
  toMdId: string;
  factoryIds: string[];
  reason?: string;
}

@Injectable()
export class MdGovernanceService {
  private readonly logger = new Logger(MdGovernanceService.name);

  constructor(
    private readonly db: DatabaseService,
    private readonly redis: RedisService,
    private readonly audit: AuditService,
  ) {}

  async enrollMd(input: EnrollMdInput, actorNote = 'PLATFORM_GOVERNANCE') {
    const employeeId = input.employeeId.trim().toUpperCase();
    const email = input.email.trim().toLowerCase();
    const factoryIds = Array.from(new Set(input.factoryIds)).sort();
    if (factoryIds.length === 0) {
      throw new BadRequestException('At least one explicitly authorized factoryId is required for MD enrollment');
    }
    const primaryFactoryId = input.primaryFactoryId && factoryIds.includes(input.primaryFactoryId)
      ? input.primaryFactoryId
      : factoryIds[0];

    // Pre-check org, factories, ownership availability, and duplicate employee/email before creating auth user
    const orgRes = await this.db.query<{ id: string }>(
      `SELECT id FROM public.organizations WHERE id = $1 AND is_active = TRUE`,
      [input.organizationId],
    );
    if (!orgRes.rows[0]) {
      throw new NotFoundException('Active organization not found');
    }

    const dupProfile = await this.db.query<{ id: string }>(
      `SELECT id FROM public.profiles
       WHERE (organization_id = $1 AND UPPER(btrim(employee_id)) = $2)
          OR LOWER(btrim(email)) = $3`,
      [input.organizationId, employeeId, email],
    );
    if (dupProfile.rows.length > 0) {
      throw new ConflictException('Employee ID or email is already registered');
    }

    const preOwners = await this.db.query<{ factory_id: string }>(
      `SELECT ua.factory_id
       FROM public.user_assignments ua
       JOIN public.profiles p ON p.id = ua.profile_id
       WHERE ua.factory_id = ANY($1::uuid[])
         AND ua.is_active = TRUE
         AND p.role_code = 'md'`,
      [factoryIds],
    );
    if (preOwners.rows.length > 0) {
      throw new ConflictException({
        errorCode: 'ERR_FACTORY_ALREADY_OWNED',
        message: 'One or more requested factories already have an active Managing Director owner',
      });
    }

    const admin = this.db.getSupabaseAdmin();
    const { data: created, error } = await admin.auth.admin.createUser({
      email,
      password: input.password,
      email_confirm: false,
      user_metadata: { name: input.name.trim(), employeeId, role: 'md' },
    });
    if (error || !created.user) {
      throw new BadRequestException({
        errorCode: 'ERR_MD_ENROLLMENT_FAILED',
        message: error?.message || 'Unable to create MD authentication identity',
      });
    }

    const mdId = created.user.id;
    try {
      await this.db.withTransaction(async (client) => {
        await this.lockAndValidateUnownedFactories(client, input.organizationId, factoryIds);
        await client.query(`SELECT set_config('stitchflow.md_governance_authorized', 'true', true)`);

        await client.query(
          `INSERT INTO public.employee_enrollment (organization_id, employee_id, factory_id, email, is_active)
           VALUES ($1, $2, $3, $4, TRUE)
           ON CONFLICT (organization_id, employee_id) DO NOTHING`,
          [input.organizationId, employeeId, primaryFactoryId, email],
        );

        await client.query(
          `INSERT INTO public.profiles (
             id, organization_id, employee_id, name, email, phone, designation, role_code, account_status
           ) VALUES ($1, $2, $3, $4, $5, $6, $7, 'md', 'pending')`,
          [
            mdId,
            input.organizationId,
            employeeId,
            input.name.trim(),
            email,
            input.phone?.trim() || null,
            input.designation?.trim() || 'Managing Director',
          ],
        );

        for (const fid of factoryIds) {
          await client.query(
            `INSERT INTO public.user_assignments (profile_id, factory_id, is_primary, is_active)
             VALUES ($1, $2, $3, TRUE)`,
            [mdId, fid, fid === primaryFactoryId],
          );
        }

        await this.audit.record(
          {
            organizationId: input.organizationId,
            factoryId: primaryFactoryId,
            actorId: null,
            actorEmployeeId: actorNote,
            actorName: actorNote,
            actorRole: 'governance',
            action: 'MD_ENROLLED',
            entityType: 'profile',
            entityId: mdId,
            newValues: { employeeId, email, factoryIds, primaryFactoryId, accountStatus: 'pending' },
            result: 'success',
          },
          client,
        );
      });
    } catch (err) {
      let committed = false;
      try {
        const res = await this.db.query(`SELECT 1 FROM public.profiles WHERE id = $1`, [mdId]);
        committed = res.rows.length > 0;
        if (!committed) {
          await admin.auth.admin.deleteUser(mdId);
        }
      } catch {
        this.logger.error(`Failed to verify or clean up rolled back MD identity ${mdId}`);
      }
      if (!committed && (err as { code?: string }).code === '23505') {
        throw new ConflictException({
          errorCode: 'ERR_FACTORY_ALREADY_OWNED',
          message: 'Concurrent conflict during MD enrollment or factory ownership assignment',
        });
      }
      throw err;
    }

    const emailRes = await this.sendVerificationEmail(email);
    await this.redis.invalidateUserAuthCache(mdId);

    return {
      id: mdId,
      organizationId: input.organizationId,
      employeeId,
      email,
      role: 'md',
      accountStatus: 'pending',
      factoryIds,
      primaryFactoryId,
      verificationEmailSent: emailRes.sent,
      verificationWarning: emailRes.warning,
    };
  }

  async activateMd(mdId: string) {
    const profileRes = await this.db.query<{
      id: string;
      organization_id: string;
      employee_id: string;
      name: string;
      email: string;
      role_code: string;
      account_status: string;
    }>(
      `SELECT id, organization_id, employee_id, name, email, role_code, account_status
       FROM public.profiles WHERE id = $1`,
      [mdId],
    );
    const md = profileRes.rows[0];
    if (!md || md.role_code !== 'md') {
      throw new NotFoundException('Managing Director profile not found');
    }
    await this.requireVerifiedEmail(md.id, md.email);

    const assignedFactoryIds = await this.db.withTransaction(async (client) => {
      // Deterministic global lock order: 1. all affected factories (ORDER BY id) -> 2. profile FOR UPDATE
      const { rows: owned } = await client.query<{ factory_id: string }>(
        `SELECT ua.factory_id
         FROM public.user_assignments ua
         JOIN public.factories f ON f.id = ua.factory_id
         WHERE ua.profile_id = $1 AND ua.is_active = TRUE AND f.is_active = TRUE
         ORDER BY f.id
         FOR UPDATE OF f`,
        [mdId],
      );
      const factoryIds = owned.map((r) => r.factory_id);
      if (factoryIds.length === 0) {
        throw new ConflictException('MD must be assigned at least one active factory before activation');
      }

      const { rows: [locked] } = await client.query<{ account_status: string }>(
        `SELECT account_status FROM public.profiles WHERE id = $1 AND role_code = 'md' FOR UPDATE`,
        [mdId],
      );
      if (!locked) throw new NotFoundException('Managing Director profile not found');
      if (locked.account_status === 'rejected') {
        throw new ConflictException('Rejected MD account cannot be activated');
      }

      const { rows: conflicting } = await client.query<{ factory_id: string }>(
        `SELECT ua.factory_id
         FROM public.user_assignments ua
         JOIN public.profiles p ON p.id = ua.profile_id
         WHERE ua.factory_id = ANY($1::uuid[])
           AND ua.is_active = TRUE
           AND ua.profile_id <> $2
           AND p.role_code = 'md'`,
        [factoryIds, mdId],
      );
      if (conflicting.length > 0) {
        throw new ConflictException({
          errorCode: 'ERR_FACTORY_ALREADY_OWNED',
          message: 'Exclusive MD ownership conflict detected on assigned factory',
        });
      }

      await client.query(
        `UPDATE public.profiles
         SET account_status = 'active',
             approved_at = COALESCE(approved_at, NOW()),
             updated_at = NOW()
         WHERE id = $1`,
        [mdId],
      );

      await this.audit.record(
        {
          organizationId: md.organization_id,
          factoryId: factoryIds[0],
          actorId: null,
          actorEmployeeId: 'PLATFORM_GOVERNANCE',
          actorName: 'Platform Governance',
          actorRole: 'governance',
          action: 'MD_ACTIVATED',
          entityType: 'profile',
          entityId: mdId,
          previousValues: { accountStatus: locked.account_status },
          newValues: { accountStatus: 'active', factoryIds },
          result: 'success',
        },
        client,
      );

      return factoryIds;
    });

    await this.redis.invalidateUserAuthCache(mdId);
    return { id: mdId, role: 'md', accountStatus: 'active', factoryIds: assignedFactoryIds };
  }

  async addFactoriesToMd(mdId: string, input: AssignMdFactoriesInput) {
    const requestedIds = Array.from(new Set(input.factoryIds)).sort();
    if (requestedIds.length === 0) {
      throw new BadRequestException('factoryIds must contain at least one factory UUID');
    }

    const result = await this.db.withTransaction(async (client) => {
      // Follow deterministic global lock order:
      // 1. Lock union of all currently assigned factories for this MD + requested factories (ORDER BY f.id)
      // 2. Lock profile FOR UPDATE
      const { rows: preOrg } = await client.query<{ organization_id: string }>(
        `SELECT organization_id FROM public.profiles WHERE id = $1`,
        [mdId],
      );
      if (!preOrg[0]) {
        throw new NotFoundException('Managing Director profile not found');
      }
      await this.lockAffectedFactories(client, preOrg[0].organization_id, requestedIds, [mdId]);
      await this.lockAndValidateUnownedFactories(client, preOrg[0].organization_id, requestedIds, mdId);

      const { rows: [md] } = await client.query<{
        id: string;
        organization_id: string;
        role_code: string;
        account_status: string;
      }>(
        `SELECT id, organization_id, role_code, account_status
         FROM public.profiles WHERE id = $1 FOR UPDATE`,
        [mdId],
      );
      if (!md || md.role_code !== 'md') {
        throw new NotFoundException('Managing Director profile not found');
      }
      if (md.account_status === 'rejected') {
        throw new ConflictException('Rejected MD cannot receive factory ownership');
      }

      const existingPrimaryRes = await client.query<{ factory_id: string }>(
        `SELECT factory_id FROM public.user_assignments
         WHERE profile_id = $1 AND is_active = TRUE AND is_primary = TRUE LIMIT 1`,
        [mdId],
      );
      const nextPrimary = input.primaryFactoryId && requestedIds.includes(input.primaryFactoryId)
        ? input.primaryFactoryId
        : existingPrimaryRes.rows[0]?.factory_id ?? requestedIds[0];

      if (input.primaryFactoryId && requestedIds.includes(input.primaryFactoryId)) {
        await client.query(
          `UPDATE public.user_assignments
           SET is_primary = FALSE, updated_at = NOW()
           WHERE profile_id = $1 AND is_active = TRUE`,
          [mdId],
        );
      }

      for (const fid of requestedIds) {
        await client.query(
          `INSERT INTO public.user_assignments (profile_id, factory_id, is_primary, is_active)
           SELECT $1, $2, $3, TRUE
           WHERE NOT EXISTS (
             SELECT 1 FROM public.user_assignments
             WHERE profile_id = $1 AND factory_id = $2 AND is_active = TRUE
           )`,
          [mdId, fid, fid === nextPrimary],
        );
      }

      const { rows: finalRows } = await client.query<{ factory_id: string }>(
        `SELECT factory_id FROM public.user_assignments
         WHERE profile_id = $1 AND is_active = TRUE ORDER BY factory_id`,
        [mdId],
      );

      await this.audit.record(
        {
          organizationId: md.organization_id,
          factoryId: nextPrimary,
          actorId: null,
          actorEmployeeId: 'PLATFORM_GOVERNANCE',
          actorName: 'Platform Governance',
          actorRole: 'governance',
          action: 'MD_FACTORIES_ASSIGNED',
          entityType: 'profile',
          entityId: mdId,
          newValues: { addedFactoryIds: requestedIds, portfolioFactoryIds: finalRows.map((r) => r.factory_id) },
          result: 'success',
        },
        client,
      );

      return {
        id: mdId,
        factoryIds: finalRows.map((r) => r.factory_id),
        primaryFactoryId: nextPrimary,
      };
    });

    await this.redis.invalidateUserAuthCache(mdId);
    return result;
  }

  async setMdStatus(mdId: string, status: 'active' | 'suspended', reason?: string) {
    if (status === 'active') {
      await this.requireVerifiedEmail(mdId);
    }
    const res = await this.db.withTransaction(async (client) => {
      const { rows: [md] } = await client.query<{
        id: string;
        organization_id: string;
        role_code: string;
        account_status: string;
      }>(
        `SELECT id, organization_id, role_code, account_status
         FROM public.profiles WHERE id = $1 FOR UPDATE`,
        [mdId],
      );
      if (!md || md.role_code !== 'md') {
        throw new NotFoundException('Managing Director profile not found');
      }
      if (md.account_status === 'pending' || md.account_status === 'rejected') {
        throw new ConflictException(`MD in ${md.account_status} status requires activation flow`);
      }

      await client.query(
        `UPDATE public.profiles SET account_status = $1, updated_at = NOW() WHERE id = $2`,
        [status, mdId],
      );

      const { rows: [fac] } = await client.query<{ factory_id: string }>(
        `SELECT factory_id FROM public.user_assignments
         WHERE profile_id = $1 AND is_active = TRUE ORDER BY is_primary DESC, factory_id LIMIT 1`,
        [mdId],
      );

      await this.audit.record(
        {
          organizationId: md.organization_id,
          factoryId: fac?.factory_id ?? null,
          actorId: null,
          actorEmployeeId: 'PLATFORM_GOVERNANCE',
          actorName: 'Platform Governance',
          actorRole: 'governance',
          action: 'MD_STATUS_UPDATED',
          entityType: 'profile',
          entityId: mdId,
          previousValues: { accountStatus: md.account_status },
          newValues: { accountStatus: status },
          reason: reason ?? null,
          result: 'success',
        },
        client,
      );

      return { id: mdId, role: 'md', accountStatus: status };
    });

    await this.redis.invalidateUserAuthCache(mdId);
    return res;
  }

  async transferFactoryOwnership(input: TransferMdOwnershipInput) {
    if (input.fromMdId === input.toMdId) {
      throw new BadRequestException('Source and destination Managing Directors must differ');
    }
    const factoryIds = Array.from(new Set(input.factoryIds)).sort();
    if (factoryIds.length === 0) {
      throw new BadRequestException('At least one factoryId is required for ownership transfer');
    }

    const sortedMdIds = [input.fromMdId, input.toMdId].sort();
    const affectedUserIds = new Set<string>([input.fromMdId, input.toMdId]);

    const result = await this.db.withTransaction(async (client) => {
      // Follow global lock order:
      // 1. Lock ALL affected factories (transferred, remaining MD portfolios, and spanning employees) ORDER BY id
      // 2. Lock MD profiles (and later spanning employee profiles) ORDER BY id
      const { rows: preTransferFacs } = await client.query<{ id: string; organization_id: string }>(
        `SELECT f.id, f.organization_id
         FROM public.factories f
         WHERE f.id = ANY($1::uuid[]) AND f.is_active = TRUE
         ORDER BY f.id`,
        [factoryIds],
      );
      if (preTransferFacs.length !== factoryIds.length) {
        throw new ForbiddenException('All transferred factories must be active and exist');
      }
      const targetOrgId = preTransferFacs[0].organization_id;
      if (preTransferFacs.some((f) => f.organization_id !== targetOrgId)) {
        throw new ForbiddenException('Transferred factories must belong to the same organization');
      }
      await this.lockAffectedFactories(client, targetOrgId, factoryIds, sortedMdIds);

      const { rows: lockedFactories } = await client.query<{ id: string; organization_id: string }>(
        `SELECT id, organization_id FROM public.factories
         WHERE id = ANY($1::uuid[]) AND organization_id = $2 AND is_active = TRUE
         ORDER BY id
         FOR UPDATE`,
        [factoryIds, targetOrgId],
      );
      if (lockedFactories.length !== factoryIds.length) {
        throw new ForbiddenException('All transferred factories must be active and in the organization');
      }

      const { rows: mds } = await client.query<{
        id: string;
        organization_id: string;
        role_code: string;
        account_status: string;
      }>(
        `SELECT id, organization_id, role_code, account_status
         FROM public.profiles
         WHERE id = ANY($1::uuid[])
         ORDER BY id
         FOR UPDATE`,
        [sortedMdIds],
      );
      const fromMd = mds.find((m) => m.id === input.fromMdId);
      const toMd = mds.find((m) => m.id === input.toMdId);
      if (!fromMd || fromMd.role_code !== 'md') {
        throw new NotFoundException('Source Managing Director profile not found');
      }
      if (!toMd || toMd.role_code !== 'md') {
        throw new NotFoundException('Destination Managing Director profile not found');
      }
      if (fromMd.organization_id !== targetOrgId || toMd.organization_id !== targetOrgId) {
        throw new ForbiddenException('Cross-organization ownership transfer is prohibited');
      }
      if (toMd.account_status === 'rejected') {
        throw new ConflictException('Rejected MD cannot receive factory ownership');
      }

      const { rows: ownedByFrom } = await client.query<{ factory_id: string }>(
        `SELECT factory_id FROM public.user_assignments
         WHERE profile_id = $1 AND factory_id = ANY($2::uuid[]) AND is_active = TRUE
         FOR UPDATE`,
        [input.fromMdId, factoryIds],
      );
      if (ownedByFrom.length !== factoryIds.length) {
        throw new ConflictException('Source MD does not currently own all requested factories');
      }

      // First deactivate fromMd ownership on the transferred factories cleanly
      await client.query(
        `UPDATE public.user_assignments
         SET is_active = FALSE, is_primary = FALSE, updated_at = NOW()
         WHERE profile_id = $1 AND factory_id = ANY($2::uuid[]) AND is_active = TRUE`,
        [input.fromMdId, factoryIds],
      );

      // Re-promote a remaining primary factory for fromMd if any remain
      const { rows: fromRemaining } = await client.query<{ id: string; is_primary: boolean }>(
        `SELECT id, is_primary FROM public.user_assignments
         WHERE profile_id = $1 AND is_active = TRUE ORDER BY is_primary DESC, factory_id`,
        [input.fromMdId],
      );
      if (fromRemaining.length > 0 && !fromRemaining.some((r) => r.is_primary)) {
        await client.query(
          `UPDATE public.user_assignments SET is_primary = TRUE, updated_at = NOW() WHERE id = $1`,
          [fromRemaining[0].id],
        );
      }

      // Determine whether toMd already has an active primary factory
      const { rows: toPrimary } = await client.query<{ id: string }>(
        `SELECT id FROM public.user_assignments
         WHERE profile_id = $1 AND is_active = TRUE AND is_primary = TRUE LIMIT 1`,
        [input.toMdId],
      );
      let hasPrimary = toPrimary.length > 0;

      for (const fid of factoryIds) {
        await client.query(
          `INSERT INTO public.user_assignments (profile_id, factory_id, is_primary, is_active)
           VALUES ($1, $2, $3, TRUE)`,
          [input.toMdId, fid, !hasPrimary],
        );
        hasPrimary = true;
      }

      // Synchronize account_creation_requests portfolio ownership & MD-tier approver after MD transfer
      const acrExists = await client.query<{ exists: boolean }>(
        `SELECT (to_regclass('public.account_creation_requests') IS NOT NULL) AS exists`,
      );
      if (acrExists.rows[0]?.exists) {
        await client.query(
          `UPDATE public.account_creation_requests
           SET portfolio_md_id = $3,
               assigned_approver_id = CASE
                 WHEN assigned_approver_id = $4 THEN $3
                 ELSE assigned_approver_id
               END,
               updated_at = NOW()
           WHERE organization_id = $1
             AND factory_id = ANY($2::uuid[])
             AND (portfolio_md_id IS DISTINCT FROM $3 OR assigned_approver_id = $4)`,
          [fromMd.organization_id, factoryIds, input.toMdId, input.fromMdId],
        );
      }

      // Clean up any non-MD employee who would now span BOTH transferred and non-transferred portfolios
      const { rows: spanningEmployees } = await client.query<{ profile_id: string }>(
        `SELECT DISTINCT ua.profile_id
         FROM public.user_assignments ua
         JOIN public.profiles p ON p.id = ua.profile_id
         WHERE p.role_code <> 'md'
           AND ua.is_active = TRUE
           AND ua.factory_id = ANY($1::uuid[])
           AND EXISTS (
             SELECT 1 FROM public.user_assignments ua_other
             WHERE ua_other.profile_id = ua.profile_id
               AND ua_other.is_active = TRUE
               AND ua_other.factory_id <> ALL($1::uuid[])
           )
         ORDER BY ua.profile_id`,
        [factoryIds],
      );
      if (spanningEmployees.length > 0) {
        await client.query(
          `SELECT id FROM public.profiles WHERE id = ANY($1::uuid[]) ORDER BY id FOR UPDATE`,
          [spanningEmployees.map((e) => e.profile_id)],
        );
      }
      for (const emp of spanningEmployees) {
        affectedUserIds.add(emp.profile_id);
        await client.query(
          `UPDATE public.user_assignments
           SET is_active = FALSE, is_primary = FALSE, updated_at = NOW()
           WHERE profile_id = $1 AND factory_id = ANY($2::uuid[]) AND is_active = TRUE`,
          [emp.profile_id, factoryIds],
        );
        const { rows: empRem } = await client.query<{ id: string; is_primary: boolean }>(
          `SELECT id, is_primary FROM public.user_assignments
           WHERE profile_id = $1 AND is_active = TRUE ORDER BY is_primary DESC, factory_id`,
          [emp.profile_id],
        );
        if (empRem.length > 0 && !empRem.some((r) => r.is_primary)) {
          await client.query(
            `UPDATE public.user_assignments SET is_primary = TRUE, updated_at = NOW() WHERE id = $1`,
            [empRem[0].id],
          );
        }
      }

      for (const fid of factoryIds) {
        await this.audit.record(
          {
            organizationId: fromMd.organization_id,
            factoryId: fid,
            actorId: null,
            actorEmployeeId: 'PLATFORM_GOVERNANCE',
            actorName: 'Platform Governance',
            actorRole: 'governance',
            action: 'MD_OWNERSHIP_TRANSFERRED',
            entityType: 'factory',
            entityId: fid,
            previousValues: { ownerMdId: input.fromMdId },
            newValues: {
              ownerMdId: input.toMdId,
              revokedCrossPortfolioUsers: spanningEmployees.map((e) => e.profile_id),
            },
            reason: input.reason ?? null,
            result: 'success',
          },
          client,
        );
      }

      return {
        transferredFactoryIds: factoryIds,
        fromMdId: input.fromMdId,
        toMdId: input.toMdId,
        revokedCrossPortfolioEmployees: spanningEmployees.map((e) => e.profile_id),
      };
    });

    await Promise.all(Array.from(affectedUserIds).map((uid) => this.redis.invalidateUserAuthCache(uid)));
    return result;
  }

  private async lockAffectedFactories(
    client: PoolClient,
    organizationId: string,
    requestedFactoryIds: string[],
    profileIds: string[],
  ) {
    await client.query(
      `SELECT f.id
       FROM public.factories f
       WHERE f.organization_id = $1
         AND (
           f.id = ANY($2::uuid[])
           OR f.id IN (
             SELECT ua.factory_id FROM public.user_assignments ua
             WHERE ua.profile_id = ANY($3::uuid[]) AND ua.is_active = TRUE
           )
           OR f.id IN (
             SELECT ua2.factory_id
             FROM public.user_assignments ua1
             JOIN public.user_assignments ua2
               ON ua2.profile_id = ua1.profile_id
              AND ua2.is_active = TRUE
             WHERE ua1.factory_id = ANY($2::uuid[])
               AND ua1.is_active = TRUE
           )
         )
       ORDER BY f.id
       FOR UPDATE OF f`,
      [organizationId, requestedFactoryIds, profileIds],
    );
  }

  private async lockAndValidateUnownedFactories(
    client: PoolClient,
    organizationId: string,
    factoryIds: string[],
    excludeMdId?: string,
  ) {
    const { rows: facs } = await client.query<{ id: string }>(
      `SELECT id FROM public.factories
       WHERE id = ANY($1::uuid[]) AND organization_id = $2 AND is_active = TRUE
       ORDER BY id
       FOR UPDATE`,
      [factoryIds, organizationId],
    );
    if (facs.length !== factoryIds.length) {
      throw new ForbiddenException('One or more factories do not belong to the active organization');
    }

    const { rows: existingOwners } = await client.query<{ factory_id: string; profile_id: string }>(
      `SELECT ua.factory_id, ua.profile_id
       FROM public.user_assignments ua
       JOIN public.profiles p ON p.id = ua.profile_id
       WHERE ua.factory_id = ANY($1::uuid[])
         AND ua.is_active = TRUE
         AND p.role_code = 'md'
         AND ($2::uuid IS NULL OR ua.profile_id <> $2)`,
      [factoryIds, excludeMdId ?? null],
    );
    if (existingOwners.length > 0) {
      throw new ConflictException({
        errorCode: 'ERR_FACTORY_ALREADY_OWNED',
        message: 'One or more factories already belong to an active Managing Director portfolio',
      });
    }
  }

  private async requireVerifiedEmail(id: string, expectedEmail?: string) {
    const { data, error } = await this.db.getSupabaseAdmin().auth.admin.getUserById(id);
    if (error || !data.user?.email_confirmed_at || (expectedEmail && data.user.email?.toLowerCase() !== expectedEmail.toLowerCase())) {
      throw new ForbiddenException({
        errorCode: 'ERR_EMAIL_UNVERIFIED',
        message: 'Managing Director email must be verified before activation',
      });
    }
  }

  private async sendVerificationEmail(email: string): Promise<{ sent: boolean; warning: string | null }> {
    const redirectUrl = loadEnv().emailRedirectUrl;
    try {
      const confirmation = await this.db.getSupabasePublic().auth.resend({
        type: 'signup',
        email,
        ...(redirectUrl ? { options: { emailRedirectTo: redirectUrl } } : {}),
      });
      if (confirmation.error) {
        return { sent: false, warning: confirmation.error.message };
      }
      return { sent: true, warning: null };
    } catch {
      return { sent: false, warning: 'Verification email request failed' };
    }
  }
}
