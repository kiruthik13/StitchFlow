import { randomUUID } from 'crypto';
import * as fs from 'fs';
import * as path from 'path';
import { Pool } from 'pg';

function resolveDatabaseUrl(): string {
  if (process.env.DATABASE_URL) return process.env.DATABASE_URL;
  const envPath = path.resolve(__dirname, '../../.env');
  if (fs.existsSync(envPath)) {
    const content = fs.readFileSync(envPath, 'utf8');
    const match = content.match(/^DATABASE_URL=(.+)$/m);
    if (match?.[1]) {
      return match[1].trim().replace(/^['"]|['"]$/g, '');
    }
  }
  throw new Error('DATABASE_URL not found in environment or backend/.env');
}

async function main() {
  const databaseUrl = resolveDatabaseUrl();
  const pool = new Pool({
    connectionString: databaseUrl,
    ssl: databaseUrl.includes('supabase.co') || databaseUrl.includes('rlwy.net')
      ? { rejectUnauthorized: false }
      : undefined,
  });

  const client = await pool.connect();
  try {
    await client.query('BEGIN');

    // 1. Find active bundles whose first route step (ordinal = 1) has available = 0 & completed = 0
    //    and no received output-out handover yet, and seed clean cut-stock handovers so
    //    bundle_route_progress exposes them as eligible WIP tasks in Smart Task Inbox.
    const { rows: pendingBundles } = await client.query<{
      bundle_id: string;
      barcode: string;
      quantity: number;
      factory_id: string;
      organization_id: string;
      line_id: string;
      stage_code: string;
    }>(`
      SELECT b.id AS bundle_id, b.barcode, b.quantity, j.factory_id, f.organization_id,
             s.line_id, s.stage_code
      FROM public.bundles b
      JOIN public.jobs j ON j.id = b.job_id AND j.status = 'active'
      JOIN public.factories f ON f.id = j.factory_id
      JOIN public.job_route_steps s ON s.job_id = j.id AND s.ordinal = 1
      JOIN public.bundle_route_progress p ON p.bundle_id = b.id AND p.step_id = s.id
      WHERE b.status = 'active'
        AND p.available = 0
        AND p.completed = 0
        AND p.completed_at IS NULL
        AND s.line_id IS NOT NULL
        AND NOT EXISTS (
          SELECT 1 FROM public.cut_stock_handovers h
          WHERE h.bundle_id = b.id AND h.direction = 'output-out' AND h.status = 'received'
        )
    `);

    const seededHandoverBundles: Array<{ barcode: string; stageCode: string; quantity: number }> = [];
    for (const row of pendingBundles) {
      const { rows: [loc] } = await client.query<{ id: string }>(
        `SELECT id FROM public.storage_locations WHERE factory_id = $1 LIMIT 1`,
        [row.factory_id],
      );
      const { rows: [operator] } = await client.query<{ id: string }>(
        `SELECT p.id FROM public.profiles p
         JOIN public.user_assignments ua ON ua.profile_id = p.id AND ua.is_active = TRUE
         WHERE p.organization_id = $1 AND ua.factory_id = $2
           AND p.account_status = 'active' AND p.role_code = 'operator'
         LIMIT 1`,
        [row.organization_id, row.factory_id],
      );
      const { rows: [storeStaff] } = await client.query<{ id: string }>(
        `SELECT p.id FROM public.profiles p
         JOIN public.user_assignments ua ON ua.profile_id = p.id AND ua.is_active = TRUE
         WHERE p.organization_id = $1 AND ua.factory_id = $2
           AND p.account_status = 'active' AND p.role_code IN ('store-dispatch', 'supervisor', 'factory-manager')
         ORDER BY CASE p.role_code WHEN 'store-dispatch' THEN 1 WHEN 'supervisor' THEN 2 ELSE 3 END
         LIMIT 1`,
        [row.organization_id, row.factory_id],
      );

      if (!loc || !operator || !storeStaff) continue;

      const hasInput = await client.query(
        `SELECT 1 FROM public.cut_stock_handovers WHERE bundle_id = $1 AND direction = 'output-in' LIMIT 1`,
        [row.bundle_id],
      );
      if (hasInput.rows.length === 0) {
        await client.query(
          `INSERT INTO public.cut_stock_handovers (
             id, bundle_id, location_id, destination_line_id, direction, quantity, status,
             sender_id, request_id, receiver_id, received_quantity, decided_at
           ) VALUES ($1, $2, $3, NULL, 'output-in', $4, 'received', $5, $6, $7, $4, NOW())`,
          [randomUUID(), row.bundle_id, loc.id, row.quantity, operator.id, randomUUID(), storeStaff.id],
        );
      }

      await client.query(
        `INSERT INTO public.cut_stock_handovers (
           id, bundle_id, location_id, destination_line_id, direction, quantity, status,
           sender_id, request_id, receiver_id, received_quantity, decided_at
         ) VALUES ($1, $2, $3, $4, 'output-out', $5, 'received', $6, $7, $8, $5, NOW())`,
        [randomUUID(), row.bundle_id, loc.id, row.line_id, row.quantity, storeStaff.id, randomUUID(), operator.id],
      );

      seededHandoverBundles.push({
        barcode: row.barcode,
        stageCode: row.stage_code,
        quantity: row.quantity,
      });
    }

    // 2. Ensure active floor assignments are linked to active job_route_steps
    const linkedAssignments = await client.query<{ step_id: string; assignment_id: string }>(`
      INSERT INTO public.job_step_assignments (step_id, assignment_id)
      SELECT s.id, ua.id
      FROM public.job_route_steps s
      JOIN public.jobs j ON j.id = s.job_id AND j.status = 'active'
      JOIN public.user_assignments ua ON ua.factory_id = j.factory_id AND ua.is_active = TRUE
      JOIN public.profiles p ON p.id = ua.profile_id AND p.account_status = 'active' AND p.role_code = s.role_code
      WHERE NOT EXISTS (
        SELECT 1 FROM public.job_step_assignments jsa
        WHERE jsa.step_id = s.id AND jsa.assignment_id = ua.id
      )
      ON CONFLICT DO NOTHING
      RETURNING step_id, assignment_id
    `);

    // 3. Ensure at least one morning shift handover acknowledgement exists per factory
    const factories = await client.query<{ id: string; organization_id: string }>(`
      SELECT id, organization_id FROM public.factories
    `);
    let seededHandovers = 0;
    for (const fac of factories.rows) {
      const existingAck = await client.query(
        `SELECT 1 FROM public.audit_logs
         WHERE factory_id = $1 AND action = 'SHIFT_HANDOVER_ACKNOWLEDGED'
         LIMIT 1`,
        [fac.id],
      );
      if (existingAck.rows.length === 0) {
        const { rows: [actor] } = await client.query<{
          id: string;
          employee_id: string;
          name: string;
          role_code: string;
        }>(
          `SELECT p.id, p.employee_id, p.name, p.role_code
           FROM public.profiles p
           JOIN public.user_assignments ua ON ua.profile_id = p.id AND ua.is_active = TRUE
           WHERE p.organization_id = $1 AND ua.factory_id = $2
             AND p.account_status = 'active'
             AND p.role_code IN ('supervisor', 'factory-manager', 'operator')
           ORDER BY CASE p.role_code WHEN 'supervisor' THEN 1 WHEN 'factory-manager' THEN 2 ELSE 3 END
           LIMIT 1`,
          [fac.organization_id, fac.id],
        );
        if (actor) {
          await client.query(
            `INSERT INTO public.audit_logs (
               organization_id, factory_id, actor_id, actor_employee_id, actor_name, actor_role,
               action, entity_type, entity_id, new_values
             ) VALUES ($1, $2, $3, $4, $5, $6, 'SHIFT_HANDOVER_ACKNOWLEDGED', 'factory', $2, $7::jsonb)`,
            [
              fac.organization_id,
              fac.id,
              actor.id,
              actor.employee_id,
              actor.name,
              actor.role_code,
              JSON.stringify({
                shiftLabel: 'morning shift',
                notes: 'Initial shift handover seeded in DB for active WIP & rework tracking.',
              }),
            ],
          );
          seededHandovers += 1;
        }
      }
    }

    await client.query('COMMIT');
    console.log(JSON.stringify({
      seededHandoverBundles,
      linkedStepAssignments: linkedAssignments.rowCount ?? 0,
      seededHandovers,
    }, null, 2));
  } catch (err) {
    await client.query('ROLLBACK');
    throw err;
  } finally {
    client.release();
    await pool.end();
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
