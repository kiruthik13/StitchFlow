import { Injectable, Logger, Optional } from '@nestjs/common';
import { PoolClient } from 'pg';
import { randomUUID } from 'crypto';
import { DatabaseService } from '../../database/database.service';
import { NotificationOutboxService } from '../notifications/notification-outbox.service';
import { mapAuditActionToEventType } from '../notifications/notification-catalog';

export interface AuditEntryInput {
  organizationId: string;
  factoryId?: string | null;
  unitId?: string | null;
  actorId?: string | null;
  actorEmployeeId?: string | null;
  actorName?: string | null;
  actorRole?: string | null;
  action: string;
  entityType: string;
  entityId?: string | null;
  previousValues?: Record<string, unknown> | null;
  newValues?: Record<string, unknown> | null;
  reason?: string | null;
  result?: 'success' | 'denied' | 'failed';
}

const SENSITIVE_KEYS = new Set([
  'password',
  'token',
  'accessToken',
  'refreshToken',
  'secret',
  'serviceRoleKey',
  'platformAdminKey',
  'x-platform-admin-key',
]);

@Injectable()
export class AuditService {
  private readonly logger = new Logger(AuditService.name);

  constructor(
    private readonly db: DatabaseService,
    @Optional() private readonly outbox?: NotificationOutboxService,
  ) {}

  redact(payload?: Record<string, unknown> | null): Record<string, unknown> | null {
    if (!payload) return null;
    const clean: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(payload)) {
      if (SENSITIVE_KEYS.has(k)) {
        clean[k] = '[REDACTED]';
      } else if (v && typeof v === 'object' && !Array.isArray(v)) {
        clean[k] = this.redact(v as Record<string, unknown>);
      } else {
        clean[k] = v;
      }
    }
    return clean;
  }

  async record(entry: AuditEntryInput, client?: PoolClient): Promise<void> {
    if (!client && !this.db.isDatabaseConfigured()) return;
    try {
      const sql =
        `INSERT INTO public.audit_logs (
          organization_id, factory_id, unit_id, actor_id, actor_employee_id, actor_name, actor_role,
          action, entity_type, entity_id, previous_values, new_values, reason, result
        ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14)`;
      const params = [
        entry.organizationId,
        entry.factoryId ?? null,
        entry.unitId ?? null,
        entry.actorId ?? null,
        entry.actorEmployeeId ?? null,
        entry.actorName ?? null,
        entry.actorRole ?? null,
        entry.action,
        entry.entityType,
        entry.entityId ?? null,
        entry.previousValues ? JSON.stringify(this.redact(entry.previousValues)) : null,
        entry.newValues ? JSON.stringify(this.redact(entry.newValues)) : null,
        entry.reason ?? null,
        entry.result ?? 'success',
      ];
      if (client) await client.query(sql, params);
      else await this.db.query(sql, params);

      const status = entry.result ?? 'success';
      if (this.outbox && client && status === 'success') {
        const eventType = mapAuditActionToEventType(entry.action, entry.newValues);
        if (eventType) {
          const vals = entry.newValues ?? {};
          const jobId = entry.entityType === 'job'
            ? entry.entityId
            : typeof vals.jobId === 'string'
              ? vals.jobId
              : null;
          const bundleId = entry.entityType === 'bundle'
            ? entry.entityId
            : typeof vals.bundleId === 'string'
              ? vals.bundleId
              : null;
          const lineId = typeof vals.lineId === 'string' ? vals.lineId : null;
          const requestId = typeof vals.requestId === 'string' ? vals.requestId : null;
          const idempotencyKey = requestId
            ? `${eventType}:${requestId}`
            : `${eventType}:${entry.entityType}:${entry.entityId ?? 'none'}:${randomUUID()}`;

          await this.outbox.enqueueInTransaction(client, {
            organizationId: entry.organizationId,
            factoryId: entry.factoryId ?? null,
            eventType,
            actorUserId: entry.actorId ?? null,
            entityType: entry.entityType,
            entityId: entry.entityId ?? null,
            jobId,
            bundleId,
            productionLineId: lineId,
            payload: {
              ...vals,
              actorName: entry.actorName ?? undefined,
              actorRole: entry.actorRole ?? undefined,
            },
            idempotencyKey,
          });
          this.outbox.scheduleDrain();
        }
      }
    } catch (err) {
      if (client) throw err;
      this.logger.error('Failed to write audit log');
    }
  }

  async list(organizationId: string, factoryScope: string | string[] | undefined, limit = 50, actorUserId?: string) {
    const safeLimit = Math.min(Math.max(limit, 1), 200);
    const factoryIds = Array.isArray(factoryScope)
      ? factoryScope
      : factoryScope
        ? [factoryScope]
        : [];
    if (factoryIds.length === 0) {
      return [];
    }

    if (actorUserId) {
      const res = await this.db.query(
        `SELECT a.id, a.organization_id, a.factory_id, a.actor_employee_id, a.actor_name, a.actor_role,
                a.action, a.entity_type, a.entity_id, a.previous_values, a.new_values, a.reason, a.result, a.created_at
         FROM public.audit_logs a
         JOIN public.user_assignments ua
           ON ua.profile_id = $4
          AND ua.factory_id = a.factory_id
          AND ua.is_active = TRUE
         WHERE a.organization_id = $1 AND a.factory_id = ANY($2::uuid[])
         ORDER BY a.created_at DESC
         LIMIT $3`,
        [organizationId, factoryIds, safeLimit, actorUserId],
      );
      return res.rows;
    }

    const res = await this.db.query(
      `SELECT id, organization_id, factory_id, actor_employee_id, actor_name, actor_role,
              action, entity_type, entity_id, previous_values, new_values, reason, result, created_at
       FROM public.audit_logs
       WHERE organization_id = $1 AND factory_id = ANY($2::uuid[])
       ORDER BY created_at DESC
       LIMIT $3`,
      [organizationId, factoryIds, safeLimit],
    );
    return res.rows;
  }
}
