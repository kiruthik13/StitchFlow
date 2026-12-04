import { Injectable, Logger } from '@nestjs/common';
import { DatabaseService } from '../../database/database.service';
import { NotificationEventType } from './notification-catalog';

export interface OutboxEventRow {
  id: string;
  organization_id: string;
  factory_id: string | null;
  event_type: NotificationEventType;
  actor_user_id: string | null;
  entity_type: string;
  entity_id: string | null;
  job_id: string | null;
  bundle_id: string | null;
  production_line_id: string | null;
  event_payload: Record<string, unknown>;
}

export interface ResolvedRecipient {
  userId: string;
  actionRoute?: string;
  actionParameters?: Record<string, unknown>;
  extraParams?: Record<string, unknown>;
}

@Injectable()
export class RecipientResolverService {
  private readonly logger = new Logger(RecipientResolverService.name);

  constructor(private readonly db: DatabaseService) {}

  async resolveRecipients(event: OutboxEventRow): Promise<ResolvedRecipient[]> {
    if (!this.db.isDatabaseConfigured()) return [];

    const recipients = new Map<string, ResolvedRecipient>();
    const add = (userId: string, override?: Omit<ResolvedRecipient, 'userId'>) => {
      if (!userId || userId === event.actor_user_id) return;
      if (!recipients.has(userId)) {
        recipients.set(userId, { userId, ...override });
      }
    };

    const orgId = event.organization_id;
    const factoryId = event.factory_id;

    switch (event.event_type) {
      case 'JOB_CREATED':
      case 'JOB_APPROVAL_REQUESTED': {
        for (const uid of await this.findActiveByRole(orgId, factoryId, ['factory-manager'])) {
          add(uid, { actionRoute: '/(app)/approvals' });
        }
        break;
      }

      case 'JOB_APPROVED':
      case 'JOB_REJECTED':
      case 'JOB_ROUTE_CONFIGURED':
      case 'JOB_UPDATED':
      case 'JOB_COMPLETED':
      case 'JOB_CLOSED': {
        if (event.job_id) {
          for (const uid of await this.findRouteAssignees(event.job_id)) {
            add(uid, { actionRoute: '/(app)/jobs/[id]', actionParameters: { id: event.job_id } });
          }
        }
        for (const uid of await this.findActiveByRole(orgId, factoryId, ['supervisor'], event.production_line_id)) {
          add(uid, { actionRoute: '/(app)/jobs/[id]', actionParameters: { id: event.job_id ?? event.entity_id } });
        }
        if (event.event_type === 'JOB_COMPLETED' || event.event_type === 'JOB_CLOSED') {
          for (const uid of await this.findActiveByRole(orgId, factoryId, ['factory-manager'])) {
            add(uid);
          }
        }
        break;
      }

      case 'CUTTING_COMPLETED': {
        for (const uid of await this.findActiveByRole(orgId, factoryId, ['store-dispatch'])) {
          add(uid, { actionRoute: '/(app)/operations/output-in' });
        }
        for (const uid of await this.findActiveByRole(orgId, factoryId, ['supervisor'], event.production_line_id)) {
          add(uid);
        }
        break;
      }

      case 'STORE_HANDOVER_REQUESTED': {
        for (const uid of await this.findActiveByRole(orgId, factoryId, ['store-dispatch'])) {
          add(uid, { actionRoute: '/(app)/operations/output-in' });
        }
        break;
      }

      case 'OUTPUT_OUT_COMPLETED':
      case 'STORE_HANDOVER_COMPLETED': {
        if (event.job_id) {
          const firstStepUsers = await this.findFirstRouteStepAssignees(event.job_id);
          for (const uid of firstStepUsers) {
            add(uid, { actionRoute: '/(app)/(tabs)/scan' });
          }
        }
        for (const uid of await this.findActiveByRole(orgId, factoryId, ['supervisor'], event.production_line_id)) {
          add(uid);
        }
        break;
      }

      case 'PRODUCTION_STAGE_COMPLETED':
      case 'SEWING_OUT_COMPLETED':
      case 'KAJA_BUTTON_COMPLETED':
      case 'IRONING_COMPLETED':
      case 'BUNDLE_READY_FOR_NEXT_STAGE': {
        if (event.job_id && event.bundle_id) {
          const next = await this.findNextEligibleStageOrQc(event.job_id, event.bundle_id, event.event_payload);
          if (next.isTerminalQcReady) {
            const qcUsers = await this.findDutyUsers(event.job_id, 'qc', orgId, factoryId, 'qc-inspector');
            for (const uid of qcUsers) {
              add(uid, { actionRoute: '/(app)/inspections/[id]', actionParameters: { id: event.bundle_id } });
            }
          } else {
            for (const uid of next.userIds) {
              add(uid, {
                actionRoute: '/(app)/(tabs)/scan',
                extraParams: { stageCode: next.stageCode ?? 'Next Stage' },
              });
            }
          }
        }
        for (const uid of await this.findActiveByRole(orgId, factoryId, ['supervisor'], event.production_line_id)) {
          add(uid);
        }
        break;
      }

      case 'PRODUCTION_TASK_ASSIGNED': {
        const assigneeId = typeof event.event_payload.assigneeUserId === 'string' ? event.event_payload.assigneeUserId : null;
        if (assigneeId) add(assigneeId, { actionRoute: '/(app)/(tabs)/work' });
        break;
      }

      case 'MACHINE_STOPPAGE_REPORTED':
      case 'MACHINE_STOPPAGE_RESOLVED': {
        for (const uid of await this.findActiveByRole(orgId, factoryId, ['supervisor', 'factory-manager'], event.production_line_id)) {
          add(uid, { actionRoute: '/(app)/operations/report-issue' });
        }
        break;
      }

      case 'QC_INSPECTION_REQUESTED': {
        const qcUsers = event.job_id
          ? await this.findDutyUsers(event.job_id, 'qc', orgId, factoryId, 'qc-inspector')
          : await this.findActiveByRole(orgId, factoryId, ['qc-inspector']);
        for (const uid of qcUsers) {
          add(uid, { actionRoute: '/(app)/inspections/[id]', actionParameters: { id: event.bundle_id ?? event.entity_id } });
        }
        break;
      }

      case 'QC_REWORK_REQUESTED': {
        const reworkUsers = event.job_id
          ? await this.findDutyUsers(event.job_id, 'rework', orgId, factoryId, 'operator')
          : await this.findActiveByRole(orgId, factoryId, ['operator'], event.production_line_id);
        for (const uid of reworkUsers) {
          add(uid, { actionRoute: '/(app)/(tabs)/scan' });
        }
        for (const uid of await this.findActiveByRole(orgId, factoryId, ['supervisor'], event.production_line_id)) {
          add(uid);
        }
        break;
      }

      case 'QC_REWORK_COMPLETED':
      case 'QC_REINSPECTION_REQUESTED': {
        const qcUsers = event.job_id
          ? await this.findDutyUsers(event.job_id, 'qc', orgId, factoryId, 'qc-inspector')
          : await this.findActiveByRole(orgId, factoryId, ['qc-inspector']);
        for (const uid of qcUsers) {
          add(uid, { actionRoute: '/(app)/inspections/reinspection' });
        }
        break;
      }

      case 'QC_HOLD_CREATED':
      case 'QC_REJECTED':
      case 'QC_DEFECT_THRESHOLD_EXCEEDED': {
        for (const uid of await this.findActiveByRole(orgId, factoryId, ['supervisor', 'factory-manager'])) {
          add(uid, { actionRoute: '/(app)/inspections/[id]', actionParameters: { id: event.bundle_id ?? event.entity_id } });
        }
        if (factoryId && (event.event_type === 'QC_REJECTED' || event.event_type === 'QC_DEFECT_THRESHOLD_EXCEEDED')) {
          for (const uid of await this.findActiveByRole(orgId, factoryId, ['md'])) {
            add(uid, { actionRoute: '/(app)/md/bottlenecks' });
          }
        }
        break;
      }

      case 'QC_RELEASED':
      case 'BUNDLE_READY_FOR_PACKING': {
        const packingUsers = event.job_id
          ? await this.findDutyUsers(event.job_id, 'packing', orgId, factoryId, 'packing-staff')
          : await this.findActiveByRole(orgId, factoryId, ['packing-staff']);
        for (const uid of packingUsers) {
          add(uid, { actionRoute: '/(app)/cartons/create' });
        }
        break;
      }

      case 'CARTON_CREATED':
      case 'CARTON_READY_FOR_HANDOVER': {
        for (const uid of await this.findActiveByRole(orgId, factoryId, ['store-dispatch'])) {
          add(uid, { actionRoute: '/(app)/store/dispatch' });
        }
        break;
      }

      case 'DISPATCH_APPROVAL_REQUESTED': {
        for (const uid of await this.findActiveByRole(orgId, factoryId, ['factory-manager'])) {
          add(uid, { actionRoute: '/(app)/store/dispatch' });
        }
        break;
      }

      case 'DISPATCH_APPROVED':
      case 'DISPATCH_REJECTED': {
        for (const uid of await this.findActiveByRole(orgId, factoryId, ['store-dispatch'])) {
          add(uid, { actionRoute: '/(app)/store/dispatch' });
        }
        break;
      }

      case 'DISPATCH_COMPLETED': {
        for (const uid of await this.findActiveByRole(orgId, factoryId, ['factory-manager'])) {
          add(uid, { actionRoute: '/(app)/store/dispatch' });
        }
        if (factoryId) {
          for (const uid of await this.findActiveByRole(orgId, factoryId, ['md'])) {
            add(uid, { actionRoute: '/(app)/(tabs)/reports' });
          }
        }
        break;
      }

      case 'STOCK_TRANSFER_REQUESTED':
      case 'STOCK_TRANSFER_DISCREPANCY': {
        const destFactory = typeof event.event_payload.destinationFactoryId === 'string'
          ? event.event_payload.destinationFactoryId
          : factoryId;
        for (const uid of await this.findActiveByRole(orgId, destFactory, ['store-dispatch', 'factory-manager'])) {
          add(uid, { actionRoute: '/(app)/store/inter-factory-transfer' });
        }
        break;
      }

      case 'STOCK_RECEIVED':
      case 'STOCK_ISSUED':
      case 'STOCK_TRANSFER_RECEIVED':
      case 'STOCK_COUNT_DISCREPANCY':
      case 'STOCK_BELOW_MINIMUM': {
        for (const uid of await this.findActiveByRole(orgId, factoryId, ['factory-manager', 'store-dispatch'])) {
          add(uid);
        }
        break;
      }

      case 'BOTTLENECK_WARNING':
      case 'QUEUE_DELAY_DETECTED':
      case 'PRODUCTION_EFFICIENCY_DROP': {
        for (const uid of await this.findActiveByRole(orgId, factoryId, ['supervisor', 'factory-manager'], event.production_line_id)) {
          add(uid, { actionRoute: '/(app)/md/bottlenecks' });
        }
        break;
      }

      case 'BOTTLENECK_CRITICAL':
      case 'REWORK_THRESHOLD_EXCEEDED':
      case 'DELIVERY_DELAY_RISK':
      case 'JOB_DELIVERY_RISK': {
        for (const uid of await this.findActiveByRole(orgId, factoryId, ['supervisor', 'factory-manager'], event.production_line_id)) {
          add(uid, { actionRoute: '/(app)/md/bottlenecks' });
        }
        if (factoryId) {
          for (const uid of await this.findActiveByRole(orgId, factoryId, ['md'])) {
            add(uid, { actionRoute: '/(app)/md/bottlenecks' });
          }
        }
        break;
      }

      case 'BOTTLENECK_RESOLVED': {
        for (const uid of await this.findActiveByRole(orgId, factoryId, ['supervisor', 'factory-manager'])) {
          add(uid, { actionRoute: '/(app)/md/bottlenecks' });
        }
        break;
      }

      case 'APPROVAL_PENDING': {
        for (const uid of await this.findActiveByRole(orgId, factoryId, ['factory-manager'])) {
          add(uid, { actionRoute: '/(app)/management/users' });
        }
        break;
      }

      case 'ACCOUNT_CREATION_REQUESTED': {
        const eligibleIds = Array.isArray(event.event_payload?.eligibleApproverIds)
          ? event.event_payload.eligibleApproverIds.filter((v): v is string => typeof v === 'string')
          : [];
        const assignedApproverId =
          typeof event.event_payload?.assignedApproverId === 'string'
            ? event.event_payload.assignedApproverId
            : null;
        const candidateIds = Array.from(
          new Set([
            ...(assignedApproverId ? [assignedApproverId] : []),
            ...eligibleIds,
          ]),
        );

        if (candidateIds.length > 0 && factoryId) {
          for (const uid of await this.filterVerifiedFactorySuperiors(orgId, factoryId, candidateIds)) {
            add(uid, {
              actionRoute: '/(app)/management/users',
              actionParameters: { requestId: event.entity_id },
            });
          }
        } else if (factoryId) {
          const tier = event.event_payload?.approverRoleTier;
          const roles =
            tier === 'md'
              ? ['md']
              : tier === 'supervisor'
                ? ['supervisor']
                : ['factory-manager'];
          for (const uid of await this.findActiveByRole(orgId, factoryId, roles, event.production_line_id)) {
            add(uid, {
              actionRoute: '/(app)/management/users',
              actionParameters: { requestId: event.entity_id },
            });
          }
        }
        break;
      }

      case 'ACCOUNT_CREATION_APPROVED': {
        const provisionedProfileId =
          typeof event.event_payload?.provisionedProfileId === 'string'
            ? event.event_payload.provisionedProfileId
            : null;
        if (provisionedProfileId) {
          add(provisionedProfileId, { actionRoute: '/(app)/(tabs)' });
        }
        if (factoryId) {
          const ownerIds = await this.findActiveByRole(orgId, factoryId, ['factory-manager']);
          for (const uid of ownerIds) {
            add(uid, {
              actionRoute: '/(app)/management/users',
              actionParameters: { requestId: event.entity_id },
            });
          }
        }
        break;
      }

      case 'ACCOUNT_CREATION_REJECTED': {
        const oversightIds = Array.isArray(event.event_payload?.oversightUserIds)
          ? event.event_payload.oversightUserIds.filter((v): v is string => typeof v === 'string')
          : [];
        if (factoryId && oversightIds.length > 0) {
          for (const uid of await this.filterVerifiedFactorySuperiors(orgId, factoryId, oversightIds)) {
            add(uid, {
              actionRoute: '/(app)/management/users',
              actionParameters: { requestId: event.entity_id },
            });
          }
        }
        break;
      }

      case 'ACCOUNT_PROVISIONING_FAILED': {
        const retryTargets = Array.isArray(event.event_payload?.eligibleApproverIds)
          ? event.event_payload.eligibleApproverIds.filter((v): v is string => typeof v === 'string')
          : [];
        if (factoryId && retryTargets.length > 0) {
          for (const uid of await this.filterVerifiedFactorySuperiors(orgId, factoryId, retryTargets)) {
            add(uid, {
              actionRoute: '/(app)/management/users',
              actionParameters: { requestId: event.entity_id },
            });
          }
        } else if (factoryId) {
          for (const uid of await this.findActiveByRole(orgId, factoryId, ['factory-manager', 'md'])) {
            add(uid, {
              actionRoute: '/(app)/management/users',
              actionParameters: { requestId: event.entity_id },
            });
          }
        }
        break;
      }

      case 'ACCOUNT_ACTIVATED': {
        const profileId =
          typeof event.event_payload?.provisionedProfileId === 'string'
            ? event.event_payload.provisionedProfileId
            : null;
        if (profileId) {
          add(profileId, { actionRoute: '/(app)/(tabs)' });
        }
        const approvedBy =
          typeof event.event_payload?.approvedBy === 'string'
            ? event.event_payload.approvedBy
            : null;
        if (approvedBy && factoryId) {
          for (const uid of await this.filterVerifiedFactorySuperiors(orgId, factoryId, [approvedBy])) {
            add(uid, { actionRoute: '/(app)/management/users' });
          }
        }
        break;
      }

      case 'USER_ASSIGNED_TO_FACTORY':
      case 'USER_ASSIGNED_TO_LINE':
      case 'SHIFT_ASSIGNMENT_UPDATED': {
        if (event.entity_id) {
          add(event.entity_id, { actionRoute: '/(app)/(tabs)' });
        }
        break;
      }

      default:
        break;
    }

    if (recipients.size === 0) {
      this.logger.debug(`No eligible recipients resolved for ${event.event_type} (${event.id})`);
    }
    return Array.from(recipients.values());
  }

  private async findActiveByRole(
    organizationId: string,
    factoryId: string | null,
    roles: string[],
    lineId?: string | null,
  ): Promise<string[]> {
    // Strictly require a non-null factoryId so org-wide null-factory broadcasts never cross MD portfolios.
    if (!factoryId) return [];
    const { rows } = await this.db.query<{ id: string }>(
      `SELECT DISTINCT p.id
       FROM public.profiles p
       INNER JOIN public.user_assignments ua
         ON ua.profile_id = p.id
        AND ua.is_active = true
       JOIN public.factories f
         ON f.id = ua.factory_id
        AND f.organization_id = $1
        AND f.is_active = true
       WHERE p.organization_id = $1
         AND p.account_status = 'active'
         AND p.role_code = ANY($2::text[])
         AND ua.factory_id = $3
         AND (p.role_code <> 'md' OR ua.is_md_owner = TRUE)
         AND ($4::uuid IS NULL OR ua.line_id IS NULL OR ua.line_id = $4)`,
      [organizationId, roles, factoryId, lineId ?? null],
    );
    return rows.map((r) => r.id);
  }

  private async filterVerifiedFactorySuperiors(
    organizationId: string,
    factoryId: string,
    candidateUserIds: string[],
  ): Promise<string[]> {
    if (!candidateUserIds.length) return [];
    const { rows } = await this.db.query<{ id: string }>(
      `SELECT DISTINCT p.id
       FROM public.profiles p
       INNER JOIN public.user_assignments ua
         ON ua.profile_id = p.id
        AND ua.factory_id = $2
        AND ua.is_active = true
       JOIN public.factories f
         ON f.id = ua.factory_id
        AND f.organization_id = $1
        AND f.is_active = true
       WHERE p.organization_id = $1
         AND p.account_status = 'active'
         AND p.id = ANY($3::uuid[])
         AND (p.role_code <> 'md' OR ua.is_md_owner = TRUE)`,
      [organizationId, factoryId, candidateUserIds],
    );
    return rows.map((r) => r.id);
  }

  private async findRouteAssignees(jobId: string): Promise<string[]> {
    const { rows } = await this.db.query<{ profile_id: string }>(
      `SELECT DISTINCT ua.profile_id
       FROM public.job_route_steps s
       JOIN public.job_step_assignments sa ON sa.step_id = s.id
       JOIN public.user_assignments ua ON ua.id = sa.assignment_id AND ua.is_active = true
       JOIN public.profiles p ON p.id = ua.profile_id AND p.account_status = 'active'
       WHERE s.job_id = $1`,
      [jobId],
    );
    return rows.map((r) => r.profile_id);
  }

  private async findFirstRouteStepAssignees(jobId: string): Promise<string[]> {
    const { rows } = await this.db.query<{ profile_id: string }>(
      `SELECT sub.profile_id
       FROM (
         SELECT ua.profile_id, MIN(s.ordinal) AS first_ordinal
         FROM public.job_route_steps s
         JOIN public.job_step_assignments sa ON sa.step_id = s.id
         JOIN public.user_assignments ua ON ua.id = sa.assignment_id AND ua.is_active = true
         JOIN public.profiles p ON p.id = ua.profile_id AND p.account_status = 'active'
         WHERE s.job_id = $1
         GROUP BY ua.profile_id
         ORDER BY first_ordinal ASC
         LIMIT 20
       ) sub`,
      [jobId],
    );
    return rows.map((r) => r.profile_id);
  }

  private async findDutyUsers(
    jobId: string,
    duty: 'qc' | 'rework' | 'packing',
    organizationId: string,
    factoryId: string | null,
    fallbackRole: string,
  ): Promise<string[]> {
    const { rows } = await this.db.query<{ profile_id: string }>(
      `SELECT DISTINCT ua.profile_id
       FROM public.job_quality_assignments d
       JOIN public.user_assignments ua ON ua.id = d.assignment_id AND ua.is_active = true
       JOIN public.profiles p ON p.id = ua.profile_id AND p.account_status = 'active'
       WHERE d.job_id = $1 AND d.duty = $2`,
      [jobId, duty],
    );
    if (rows.length > 0) return rows.map((r) => r.profile_id);
    return this.findActiveByRole(organizationId, factoryId, [fallbackRole]);
  }

  private async findNextEligibleStageOrQc(
    jobId: string,
    bundleId: string,
    payload: Record<string, unknown>,
  ): Promise<{ isTerminalQcReady: boolean; stageCode: string | null; userIds: string[] }> {
    const currentStepId = typeof payload.stepId === 'string' ? payload.stepId : null;
    const { rows: steps } = await this.db.query<{
      id: string;
      ordinal: number;
      stage_code: string;
      assignment_ids: string[];
    }>(
      `SELECT s.id,
              s.ordinal,
              s.stage_code,
              COALESCE((
                SELECT array_agg(sa.assignment_id)
                FROM public.job_step_assignments sa
                WHERE sa.step_id = s.id
              ), ARRAY[]::uuid[]) AS assignment_ids
       FROM public.job_route_steps s
       WHERE s.job_id = $1
       ORDER BY s.ordinal ASC`,
      [jobId],
    );
    if (steps.length === 0) {
      return { isTerminalQcReady: false, stageCode: null, userIds: [] };
    }
    const currentIndex = currentStepId ? steps.findIndex((s) => s.id === currentStepId) : -1;
    const nextStep = currentIndex >= 0 ? steps[currentIndex + 1] : undefined;

    if (!nextStep) {
      // Terminal stage reached — verify bundle has completed all route steps
      const { rows: incomplete } = await this.db.query<{ count: string }>(
        `SELECT COUNT(*)::text AS count
         FROM public.job_route_steps s
         WHERE s.job_id = $1
           AND NOT EXISTS (
             SELECT 1 FROM public.bundle_stage_events e
             WHERE e.bundle_id = $2 AND e.step_id = s.id
           )`,
        [jobId, bundleId],
      );
      if (Number(incomplete[0]?.count ?? 1) === 0) {
        return { isTerminalQcReady: true, stageCode: 'QC', userIds: [] };
      }
      return { isTerminalQcReady: false, stageCode: null, userIds: [] };
    }

    if (!nextStep.assignment_ids || nextStep.assignment_ids.length === 0) {
      return { isTerminalQcReady: false, stageCode: nextStep.stage_code, userIds: [] };
    }

    const { rows: assignees } = await this.db.query<{ profile_id: string }>(
      `SELECT DISTINCT ua.profile_id
       FROM public.user_assignments ua
       JOIN public.profiles p ON p.id = ua.profile_id AND p.account_status = 'active'
       WHERE ua.id = ANY($1::uuid[]) AND ua.is_active = true`,
      [nextStep.assignment_ids],
    );
    return {
      isTerminalQcReady: false,
      stageCode: nextStep.stage_code,
      userIds: assignees.map((a) => a.profile_id),
    };
  }
}
