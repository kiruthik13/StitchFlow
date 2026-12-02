-- StitchFlow Forward-Only Migration Proposal: 202612020025_mathematical_integrity_hardening.sql
-- STATUS: PROPOSED FOR PRODUCTION APPROVAL (DO NOT MOVE TO supabase/migrations WITHOUT EXPLICIT APPROVAL)
-- Covers:
--   1. Unit-safe fabric lot allocation & FOR UPDATE locking in guard_fabric_lot_allocation()
--   2. Advisory-locked non-overlapping factory cost rates
--   3. Raw transfer discrepancy conservation (recovered + loss = sent, loss_reason required) & cut-stock rejection cap
--   4. Finalized inventory transaction immutability (raw_material_transfers, raw_stock_counts, raw_transfer_discrepancies, cut_stock_discrepancy_returns)
--   5. Finalized carton_dispatch & shipment_manifests immutability
--   6. Inline QC request_id & idempotency unique index (+ optional multi-defect occurrences column)

BEGIN;

-- 1. Unit-safe conversion & row-locked fabric lot allocation guard
-- Precision Contract:
--   * Source quantities (`public.bundle_fabric_lots.allocated_quantity` = numeric(14,3), DTO `maxDecimalPlaces: 3`, frontend `MAX_FABRIC_SOURCE_DECIMALS = 3`) persist source quantities + units verbatim at up to 3 decimal places without storing intermediate base-unit conversions.
--   * Base-unit conversion & conservation comparisons evaluate at 6 decimal places (`numeric(20,6)` / backend `10^-6` micro-base units), representing exact yard conversions (`0.001 yd * 914.4 = 0.914400 mm`) with zero truncation loss.
CREATE OR REPLACE FUNCTION stitchflow_internal.convert_to_base_unit_qty(
  p_qty numeric,
  p_from_unit text,
  p_target_base_unit text
)
RETURNS numeric(20,6)
LANGUAGE plpgsql
IMMUTABLE
SET search_path = ''
AS $$
DECLARE
  v_from text := lower(btrim(COALESCE(p_from_unit, '')));
  v_target text := lower(btrim(COALESCE(p_target_base_unit, '')));
  v_from_dim text;
  v_target_dim text;
  v_factor numeric(18,4);
BEGIN
  IF p_qty IS NULL OR p_qty < 0 OR p_qty <> round(p_qty, 6) THEN
    RAISE EXCEPTION 'Measurement quantity (%) must be non-null, non-negative, and at most 6 decimal places', p_qty;
  END IF;

  v_from_dim := CASE v_from
    WHEN 'piece' THEN 'piece'
    WHEN 'millimeter' THEN 'millimeter'
    WHEN 'meter' THEN 'millimeter'
    WHEN 'yard' THEN 'millimeter'
    WHEN 'gram' THEN 'gram'
    WHEN 'kilogram' THEN 'gram'
    ELSE NULL
  END;

  v_target_dim := CASE v_target
    WHEN 'piece' THEN 'piece'
    WHEN 'millimeter' THEN 'millimeter'
    WHEN 'gram' THEN 'gram'
    ELSE NULL
  END;

  IF v_from_dim IS NULL OR v_target_dim IS NULL OR v_from_dim <> v_target_dim THEN
    RAISE EXCEPTION 'Incompatible measurement units: cannot convert % to %', p_from_unit, p_target_base_unit;
  END IF;

  v_factor := CASE v_from
    WHEN 'piece' THEN 1
    WHEN 'millimeter' THEN 1
    WHEN 'meter' THEN 1000
    WHEN 'yard' THEN 914.4
    WHEN 'gram' THEN 1
    WHEN 'kilogram' THEN 1000
  END;

  -- Exact 6-decimal base-unit product (matches backend 10^-6 micro-base unit arithmetic with zero 3-decimal truncation loss)
  RETURN (p_qty * v_factor)::numeric(20,6);
END;
$$;

CREATE OR REPLACE FUNCTION stitchflow_internal.guard_fabric_lot_allocation()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = ''
AS $$
DECLARE
  v_movement_qty numeric(20,6);
  v_movement_type text;
  v_movement_org uuid;
  v_base_unit text;
  v_bundle_factory uuid;
  v_bundle_status text;
  v_factory_org uuid;
  v_new_base numeric(20,6);
  v_already_allocated numeric(20,6);
BEGIN
  -- Lock the source movement row to serialize concurrent allocations
  SELECT m.quantity::numeric(20,6), m.movement, rm.organization_id, rm.base_unit
  INTO v_movement_qty, v_movement_type, v_movement_org, v_base_unit
  FROM public.raw_material_movements m
  JOIN public.raw_materials rm ON rm.id = m.material_id
  WHERE m.id = NEW.material_movement_id
  FOR UPDATE OF m;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Referenced raw material movement does not exist';
  END IF;

  IF v_movement_type <> 'issue' THEN
    RAISE EXCEPTION 'Fabric lot traceability must reference an issue movement (got %)', v_movement_type;
  END IF;

  SELECT j.factory_id, f.organization_id, COALESCE(b.status, 'active')
  INTO v_bundle_factory, v_factory_org, v_bundle_status
  FROM public.bundles b
  JOIN public.jobs j ON j.id = b.job_id
  JOIN public.factories f ON f.id = j.factory_id
  WHERE b.id = NEW.bundle_id
  FOR UPDATE OF b;

  IF NOT FOUND OR v_bundle_factory <> NEW.factory_id OR v_factory_org <> v_movement_org THEN
    RAISE EXCEPTION 'Bundle, factory, and material movement organization scope mismatch';
  END IF;

  IF v_bundle_status <> 'active' THEN
    RAISE EXCEPTION 'Cannot allocate fabric lot to inactive bundle (status %)', v_bundle_status;
  END IF;

  v_new_base := stitchflow_internal.convert_to_base_unit_qty(
    NEW.allocated_quantity,
    NEW.measurement_unit,
    v_base_unit
  );

  SELECT COALESCE(SUM(
    stitchflow_internal.convert_to_base_unit_qty(bfl.allocated_quantity, bfl.measurement_unit, v_base_unit)
  ), 0)::numeric(20,6)
  INTO v_already_allocated
  FROM public.bundle_fabric_lots bfl
  JOIN public.bundles b ON b.id = bfl.bundle_id
  WHERE bfl.material_movement_id = NEW.material_movement_id
    AND COALESCE(b.status, 'active') = 'active'
    AND (TG_OP <> 'UPDATE' OR bfl.id <> OLD.id);

  IF v_already_allocated + v_new_base > v_movement_qty THEN
    RAISE EXCEPTION 'Fabric allocation (% + % %) exceeds issued material quantity (% %)',
      v_already_allocated, v_new_base, v_base_unit, v_movement_qty, v_base_unit;
  END IF;

  RETURN NEW;
END;
$$;

-- 2. Advisory-locked non-overlapping factory cost rates guard (works without superuser extension grants)
CREATE OR REPLACE FUNCTION stitchflow_internal.guard_factory_cost_rate_overlap()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = ''
AS $$
DECLARE
  v_conflict boolean;
BEGIN
  PERFORM pg_advisory_xact_lock(hashtext('factory_cost_rates:' || NEW.factory_id::text));

  SELECT EXISTS (
    SELECT 1
    FROM public.factory_cost_rates r
    WHERE r.factory_id = NEW.factory_id
      AND r.id <> NEW.id
      AND daterange(r.effective_from, COALESCE(r.effective_to, '9999-12-31'::date), '[]')
       && daterange(NEW.effective_from, COALESCE(NEW.effective_to, '9999-12-31'::date), '[]')
  ) INTO v_conflict;

  IF v_conflict THEN
    RAISE EXCEPTION 'Overlapping effective cost rate period for factory %', NEW.factory_id;
  END IF;

  RETURN NEW;
END;
$$;

-- 3. Transfer discrepancy quantity conservation & cut-stock rejection cap
ALTER TABLE public.raw_transfer_discrepancies
  DROP CONSTRAINT IF EXISTS raw_transfer_discrepancies_return_complete_chk;
ALTER TABLE public.raw_transfer_discrepancies
  ADD CONSTRAINT raw_transfer_discrepancies_return_complete_chk
  CHECK (
    returned_at IS NULL
    OR (
      recovered_quantity IS NOT NULL
      AND loss_quantity IS NOT NULL
      AND (loss_quantity = 0 OR (loss_reason IS NOT NULL AND length(btrim(loss_reason)) > 0))
    )
  );

ALTER TABLE public.cut_stock_handovers
  DROP CONSTRAINT IF EXISTS cut_stock_handovers_rejected_qty_chk;
ALTER TABLE public.cut_stock_handovers
  ADD CONSTRAINT cut_stock_handovers_rejected_qty_chk
  CHECK (status <> 'rejected' OR received_quantity <= quantity);

CREATE OR REPLACE FUNCTION stitchflow_internal.guard_raw_transfer_discrepancy()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = ''
AS $$
DECLARE
  v_sent bigint;
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'Transfer discrepancy records cannot be deleted';
  END IF;
  IF TG_OP = 'UPDATE' AND OLD.returned_at IS NOT NULL THEN
    RAISE EXCEPTION 'Finalized transfer discrepancy return cannot be modified';
  END IF;

  IF NEW.returned_at IS NOT NULL THEN
    SELECT t.quantity INTO v_sent
    FROM public.raw_material_transfers t
    WHERE t.id = NEW.transfer_id;

    IF NOT FOUND THEN
      RAISE EXCEPTION 'Referenced raw material transfer does not exist';
    END IF;
    IF NEW.recovered_quantity IS NULL OR NEW.loss_quantity IS NULL
      OR NEW.recovered_quantity + NEW.loss_quantity <> v_sent THEN
      RAISE EXCEPTION 'Recovered (%) + loss (%) must equal sent transfer quantity (%)',
        NEW.recovered_quantity, NEW.loss_quantity, v_sent;
    END IF;
  END IF;
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS raw_transfer_discrepancy_guard ON public.raw_transfer_discrepancies;
CREATE TRIGGER raw_transfer_discrepancy_guard
  BEFORE INSERT OR UPDATE OR DELETE ON public.raw_transfer_discrepancies
  FOR EACH ROW EXECUTE FUNCTION stitchflow_internal.guard_raw_transfer_discrepancy();

-- 4. Finalized inventory transaction immutability triggers (dedicated per-table trigger functions so PL/pgSQL record resolution is table-scoped)
CREATE OR REPLACE FUNCTION stitchflow_internal.guard_raw_material_transfer_state()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = ''
AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'Inventory record in % cannot be deleted', TG_TABLE_NAME;
  END IF;
  IF OLD.received_at IS NOT NULL THEN
    RAISE EXCEPTION 'Received raw material transfer cannot be modified';
  END IF;
  RETURN NEW;
END;
$$;

CREATE OR REPLACE FUNCTION stitchflow_internal.guard_raw_stock_count_state()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = ''
AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'Inventory record in % cannot be deleted', TG_TABLE_NAME;
  END IF;
  IF OLD.approved_at IS NOT NULL THEN
    RAISE EXCEPTION 'Approved raw stock count cannot be modified';
  END IF;
  RETURN NEW;
END;
$$;

CREATE OR REPLACE FUNCTION stitchflow_internal.guard_cut_stock_return_state()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = ''
AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'Inventory record in % cannot be deleted', TG_TABLE_NAME;
  END IF;
  IF OLD.approved_at IS NOT NULL THEN
    RAISE EXCEPTION 'Approved cut-stock discrepancy return cannot be modified';
  END IF;
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS raw_material_transfers_immutable ON public.raw_material_transfers;
CREATE TRIGGER raw_material_transfers_immutable
  BEFORE UPDATE OR DELETE ON public.raw_material_transfers
  FOR EACH ROW EXECUTE FUNCTION stitchflow_internal.guard_raw_material_transfer_state();

DROP TRIGGER IF EXISTS raw_stock_counts_immutable ON public.raw_stock_counts;
CREATE TRIGGER raw_stock_counts_immutable
  BEFORE UPDATE OR DELETE ON public.raw_stock_counts
  FOR EACH ROW EXECUTE FUNCTION stitchflow_internal.guard_raw_stock_count_state();

DROP TRIGGER IF EXISTS cut_stock_discrepancy_returns_immutable ON public.cut_stock_discrepancy_returns;
CREATE TRIGGER cut_stock_discrepancy_returns_immutable
  BEFORE UPDATE OR DELETE ON public.cut_stock_discrepancy_returns
  FOR EACH ROW EXECUTE FUNCTION stitchflow_internal.guard_cut_stock_return_state();

-- 5. Finalized carton dispatch & shipment manifest immutability triggers (per-table trigger functions)
CREATE OR REPLACE FUNCTION stitchflow_internal.guard_carton_dispatch_state()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = ''
AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'Dispatch record in % cannot be deleted', TG_TABLE_NAME;
  END IF;
  IF OLD.dispatched_at IS NOT NULL THEN
    RAISE EXCEPTION 'Dispatched record in % is immutable', TG_TABLE_NAME;
  END IF;
  RETURN NEW;
END;
$$;

CREATE OR REPLACE FUNCTION stitchflow_internal.guard_shipment_manifest_state()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = ''
AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'Dispatch record in % cannot be deleted', TG_TABLE_NAME;
  END IF;

  IF OLD.dispatched_at IS NOT NULL THEN
    RAISE EXCEPTION 'Dispatched record in % is immutable', TG_TABLE_NAME;
  END IF;

  IF OLD.approved_at IS NOT NULL THEN
    IF NEW.approved_at IS DISTINCT FROM OLD.approved_at
       OR NEW.approved_by IS DISTINCT FROM OLD.approved_by
       OR NEW.factory_id IS DISTINCT FROM OLD.factory_id
       OR NEW.carrier IS DISTINCT FROM OLD.carrier
       OR NEW.vehicle IS DISTINCT FROM OLD.vehicle
       OR NEW.seal IS DISTINCT FROM OLD.seal
       OR NEW.destination IS DISTINCT FROM OLD.destination
       OR NEW.created_by IS DISTINCT FROM OLD.created_by
       OR NEW.request_id IS DISTINCT FROM OLD.request_id THEN
      RAISE EXCEPTION 'Approved shipment manifest header and approval fields are immutable';
    END IF;
  END IF;

  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS carton_dispatch_immutable ON public.carton_dispatch;
CREATE TRIGGER carton_dispatch_immutable
  BEFORE UPDATE OR DELETE ON public.carton_dispatch
  FOR EACH ROW EXECUTE FUNCTION stitchflow_internal.guard_carton_dispatch_state();

DROP TRIGGER IF EXISTS shipment_manifests_immutable ON public.shipment_manifests;
CREATE TRIGGER shipment_manifests_immutable
  BEFORE UPDATE OR DELETE ON public.shipment_manifests
  FOR EACH ROW EXECUTE FUNCTION stitchflow_internal.guard_shipment_manifest_state();

CREATE OR REPLACE FUNCTION stitchflow_internal.guard_shipment_manifest_carton_insert()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = ''
AS $$
DECLARE
  v_approved_at timestamptz;
  v_dispatched_at timestamptz;
BEGIN
  SELECT approved_at, dispatched_at
  INTO v_approved_at, v_dispatched_at
  FROM public.shipment_manifests
  WHERE id = NEW.manifest_id
  FOR SHARE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Referenced shipment manifest does not exist';
  END IF;

  IF v_approved_at IS NOT NULL OR v_dispatched_at IS NOT NULL THEN
    RAISE EXCEPTION 'Cannot add cartons to an approved or dispatched shipment manifest';
  END IF;

  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS shipment_manifest_cartons_insert_guard ON public.shipment_manifest_cartons;
CREATE TRIGGER shipment_manifest_cartons_insert_guard
  BEFORE INSERT ON public.shipment_manifest_cartons
  FOR EACH ROW EXECUTE FUNCTION stitchflow_internal.guard_shipment_manifest_carton_insert();

-- 6. Inline QC request_id, safe historical backfill, idempotency unique index, and multi-defect occurrences count
ALTER TABLE public.inline_qc_audits
  ADD COLUMN IF NOT EXISTS request_id uuid,
  ADD COLUMN IF NOT EXISTS defect_occurrences integer;

-- Safely backfill request_id and defect_occurrences for pre-migration inline QC audits from audit_logs
WITH historical AS (
  SELECT DISTINCT ON (l.entity_id)
    l.entity_id,
    CASE
      WHEN (l.new_values->>'requestId') ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
      THEN (l.new_values->>'requestId')::uuid
      ELSE NULL
    END AS req_id,
    CASE
      WHEN (l.new_values->>'defectOccurrences') ~ '^[0-9]+$'
      THEN (l.new_values->>'defectOccurrences')::integer
      ELSE NULL
    END AS occ
  FROM public.audit_logs l
  WHERE l.action = 'INLINE_QC_AUDIT_RECORDED'
    AND l.entity_type = 'inline_qc_audit'
  ORDER BY l.entity_id, l.created_at ASC
),
ranked AS (
  SELECT
    a.id AS audit_id,
    h.req_id,
    h.occ,
    ROW_NUMBER() OVER (PARTITION BY a.inspector_id, h.req_id ORDER BY a.created_at ASC, a.id ASC) AS rn
  FROM public.inline_qc_audits a
  JOIN historical h ON a.id::text = h.entity_id
)
UPDATE public.inline_qc_audits a
SET
  request_id = COALESCE(
    a.request_id,
    CASE
      WHEN r.req_id IS NOT NULL
        AND r.rn = 1
        AND NOT EXISTS (
          SELECT 1
          FROM public.inline_qc_audits ex
          WHERE ex.inspector_id = a.inspector_id
            AND ex.request_id = r.req_id
            AND ex.id <> a.id
        )
      THEN r.req_id
      ELSE NULL
    END
  ),
  defect_occurrences = COALESCE(
    a.defect_occurrences,
    CASE
      WHEN r.occ IS NOT NULL AND r.occ >= a.defect_qty AND (a.defect_qty > 0 OR r.occ = 0)
      THEN r.occ
      ELSE NULL
    END
  )
FROM ranked r
WHERE a.id = r.audit_id
  AND (
    (a.request_id IS NULL AND r.req_id IS NOT NULL AND r.rn = 1)
    OR (a.defect_occurrences IS NULL AND r.occ IS NOT NULL AND r.occ >= a.defect_qty AND (a.defect_qty > 0 OR r.occ = 0))
  );

ALTER TABLE public.inline_qc_audits
  DROP CONSTRAINT IF EXISTS inline_qc_audits_defect_occurrences_chk;
ALTER TABLE public.inline_qc_audits
  ADD CONSTRAINT inline_qc_audits_defect_occurrences_chk
  CHECK (defect_occurrences IS NULL OR (defect_occurrences >= defect_qty AND (defect_qty > 0 OR defect_occurrences = 0)));

CREATE UNIQUE INDEX IF NOT EXISTS inline_qc_audits_actor_request_uidx
  ON public.inline_qc_audits (inspector_id, request_id)
  WHERE request_id IS NOT NULL;

COMMIT;
