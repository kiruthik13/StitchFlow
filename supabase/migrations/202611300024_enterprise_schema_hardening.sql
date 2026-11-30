-- Migration 0024 Candidate: Enterprise Schema Hardening & Traceability
-- Status: CANDIDATE — DO NOT APPLY TO LIVE SUPABASE WITHOUT EXPLICIT APPROVAL
-- Baseline: 202611260001 through 202611260023

BEGIN;

-- ============================================================================
-- 1. BUNDLE LINEAGE & QUANTITY CONSERVATION (REQ-48)
-- ============================================================================

ALTER TABLE public.bundles
  ADD COLUMN IF NOT EXISTS status text NOT NULL DEFAULT 'active'
    CHECK (status IN ('active', 'retired_split', 'retired_merged')),
  ADD COLUMN IF NOT EXISTS retired_at timestamptz,
  ADD COLUMN IF NOT EXISTS retired_by uuid REFERENCES public.profiles(id),
  ADD CONSTRAINT bundles_retired_metadata_chk CHECK (
    (status = 'active' AND retired_at IS NULL AND retired_by IS NULL)
    OR (status IN ('retired_split', 'retired_merged') AND retired_at IS NOT NULL AND retired_by IS NOT NULL)
  );

CREATE INDEX IF NOT EXISTS bundles_job_status_idx
  ON public.bundles (job_id, status);

CREATE TABLE public.bundle_lineage_operations (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  factory_id uuid NOT NULL REFERENCES public.factories(id),
  job_id uuid NOT NULL REFERENCES public.jobs(id),
  operation_type text NOT NULL CHECK (operation_type IN ('split', 'merge')),
  request_id uuid NOT NULL,
  actor_id uuid NOT NULL REFERENCES public.profiles(id),
  total_input_quantity integer NOT NULL CHECK (total_input_quantity > 0),
  total_output_quantity integer NOT NULL CHECK (total_output_quantity > 0),
  reason text CHECK (reason IS NULL OR length(btrim(reason)) <= 500),
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (actor_id, request_id),
  CHECK (total_input_quantity = total_output_quantity)
);

CREATE TABLE public.bundle_lineage (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  operation_id uuid NOT NULL REFERENCES public.bundle_lineage_operations(id),
  parent_bundle_id uuid NOT NULL REFERENCES public.bundles(id),
  child_bundle_id uuid NOT NULL REFERENCES public.bundles(id),
  moved_quantity integer NOT NULL CHECK (moved_quantity > 0),
  created_at timestamptz NOT NULL DEFAULT now(),
  CHECK (parent_bundle_id <> child_bundle_id),
  UNIQUE (operation_id, parent_bundle_id, child_bundle_id)
);

CREATE INDEX bundle_lineage_ops_factory_job_idx
  ON public.bundle_lineage_operations (factory_id, job_id, created_at DESC);
CREATE INDEX bundle_lineage_parent_idx
  ON public.bundle_lineage (parent_bundle_id);
CREATE INDEX bundle_lineage_child_idx
  ON public.bundle_lineage (child_bundle_id);

CREATE OR REPLACE FUNCTION stitchflow_internal.guard_bundle_lineage_acyclic()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = ''
AS $$
DECLARE
  v_cycle boolean;
BEGIN
  IF NEW.parent_bundle_id = NEW.child_bundle_id THEN
    RAISE EXCEPTION 'Self-referential bundle lineage is not permitted';
  END IF;

  WITH RECURSIVE ancestors AS (
    SELECT bl.parent_bundle_id AS bundle_id
    FROM public.bundle_lineage bl
    WHERE bl.child_bundle_id = NEW.parent_bundle_id
    UNION
    SELECT bl.parent_bundle_id
    FROM public.bundle_lineage bl
    JOIN ancestors a ON a.bundle_id = bl.child_bundle_id
  )
  SELECT EXISTS (
    SELECT 1 FROM ancestors WHERE bundle_id = NEW.child_bundle_id
  ) INTO v_cycle;

  IF v_cycle THEN
    RAISE EXCEPTION 'Circular bundle lineage detected between % and %', NEW.parent_bundle_id, NEW.child_bundle_id;
  END IF;

  RETURN NEW;
END;
$$;

CREATE TRIGGER bundle_lineage_acyclic_guard
  BEFORE INSERT OR UPDATE ON public.bundle_lineage
  FOR EACH ROW EXECUTE FUNCTION stitchflow_internal.guard_bundle_lineage_acyclic();

CREATE TRIGGER bundle_lineage_ops_immutable
  BEFORE UPDATE OR DELETE ON public.bundle_lineage_operations
  FOR EACH ROW EXECUTE FUNCTION public.prevent_audit_log_mutation();

CREATE TRIGGER bundle_lineage_immutable
  BEFORE UPDATE OR DELETE ON public.bundle_lineage
  FOR EACH ROW EXECUTE FUNCTION public.prevent_audit_log_mutation();

-- ============================================================================
-- 2. DRESS STYLE REFERENCE IMAGES (REQ-22)
-- ============================================================================

ALTER TABLE public.garment_styles
  ADD COLUMN IF NOT EXISTS image_path text
    CHECK (image_path IS NULL OR (length(btrim(image_path)) BETWEEN 1 AND 320 AND image_path NOT LIKE '%..%')),
  ADD COLUMN IF NOT EXISTS image_mime_type text
    CHECK (image_mime_type IS NULL OR image_mime_type IN ('image/jpeg', 'image/png', 'image/webp')),
  ADD COLUMN IF NOT EXISTS image_size_bytes integer
    CHECK (image_size_bytes IS NULL OR (image_size_bytes > 0 AND image_size_bytes <= 5242880)),
  ADD COLUMN IF NOT EXISTS image_sha256 text
    CHECK (image_sha256 IS NULL OR image_sha256 ~ '^[0-9a-f]{64}$'),
  ADD COLUMN IF NOT EXISTS image_updated_at timestamptz,
  ADD COLUMN IF NOT EXISTS image_updated_by uuid REFERENCES public.profiles(id);

INSERT INTO storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
VALUES ('stitchflow-style-images', 'stitchflow-style-images', false, 5242880, ARRAY['image/jpeg', 'image/png', 'image/webp'])
ON CONFLICT (id) DO UPDATE
SET public = false,
    file_size_limit = 5242880,
    allowed_mime_types = ARRAY['image/jpeg', 'image/png', 'image/webp'];

DROP POLICY IF EXISTS stitchflow_style_images_server_only ON storage.objects;
CREATE POLICY stitchflow_style_images_server_only ON storage.objects
  AS RESTRICTIVE FOR ALL TO anon, authenticated
  USING (bucket_id <> 'stitchflow-style-images')
  WITH CHECK (bucket_id <> 'stitchflow-style-images');

-- ============================================================================
-- 3. FABRIC LOT TRACEABILITY (REQ-50)
-- ============================================================================

CREATE TABLE public.bundle_fabric_lots (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  factory_id uuid NOT NULL REFERENCES public.factories(id),
  bundle_id uuid NOT NULL REFERENCES public.bundles(id),
  material_movement_id uuid NOT NULL REFERENCES public.raw_material_movements(id),
  cutting_output_event_id uuid REFERENCES public.cutting_output_events(id),
  fabric_lot_code text NOT NULL CHECK (length(btrim(fabric_lot_code)) BETWEEN 1 AND 64),
  roll_code text CHECK (roll_code IS NULL OR length(btrim(roll_code)) <= 64),
  allocated_quantity numeric(14,3) NOT NULL CHECK (allocated_quantity > 0),
  measurement_unit text NOT NULL CHECK (measurement_unit IN ('piece', 'millimeter', 'gram', 'meter', 'kilogram', 'yard')),
  recorded_by uuid NOT NULL REFERENCES public.profiles(id),
  recorded_at timestamptz NOT NULL DEFAULT now(),
  request_id uuid NOT NULL,
  UNIQUE (recorded_by, request_id),
  UNIQUE (bundle_id, material_movement_id, fabric_lot_code)
);

CREATE INDEX bundle_fabric_lots_factory_bundle_idx
  ON public.bundle_fabric_lots (factory_id, bundle_id);
CREATE INDEX bundle_fabric_lots_lot_code_idx
  ON public.bundle_fabric_lots (factory_id, fabric_lot_code);
CREATE INDEX bundle_fabric_lots_movement_idx
  ON public.bundle_fabric_lots (material_movement_id);

CREATE OR REPLACE FUNCTION stitchflow_internal.guard_fabric_lot_allocation()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = ''
AS $$
DECLARE
  v_movement_qty numeric(14,3);
  v_movement_type text;
  v_movement_org uuid;
  v_bundle_factory uuid;
  v_factory_org uuid;
  v_already_allocated numeric(14,3);
BEGIN
  SELECT m.quantity::numeric(14,3), m.movement, rm.organization_id
  INTO v_movement_qty, v_movement_type, v_movement_org
  FROM public.raw_material_movements m
  JOIN public.raw_materials rm ON rm.id = m.material_id
  WHERE m.id = NEW.material_movement_id;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Referenced raw material movement does not exist';
  END IF;

  IF v_movement_type <> 'issue' THEN
    RAISE EXCEPTION 'Fabric lot traceability must reference an issue movement (got %)', v_movement_type;
  END IF;

  SELECT j.factory_id, f.organization_id
  INTO v_bundle_factory, v_factory_org
  FROM public.bundles b
  JOIN public.jobs j ON j.id = b.job_id
  JOIN public.factories f ON f.id = j.factory_id
  WHERE b.id = NEW.bundle_id;

  IF NOT FOUND OR v_bundle_factory <> NEW.factory_id OR v_factory_org <> v_movement_org THEN
    RAISE EXCEPTION 'Bundle, factory, and material movement organization scope mismatch';
  END IF;

  SELECT COALESCE(SUM(bfl.allocated_quantity), 0)
  INTO v_already_allocated
  FROM public.bundle_fabric_lots bfl
  JOIN public.bundles b ON b.id = bfl.bundle_id
  WHERE bfl.material_movement_id = NEW.material_movement_id
    AND b.status = 'active';

  IF v_already_allocated + NEW.allocated_quantity > v_movement_qty THEN
    RAISE EXCEPTION 'Fabric allocation (% + %) exceeds issued material quantity (%)',
      v_already_allocated, NEW.allocated_quantity, v_movement_qty;
  END IF;

  RETURN NEW;
END;
$$;

CREATE TRIGGER bundle_fabric_lot_allocation_guard
  BEFORE INSERT ON public.bundle_fabric_lots
  FOR EACH ROW EXECUTE FUNCTION stitchflow_internal.guard_fabric_lot_allocation();

CREATE TRIGGER bundle_fabric_lots_immutable
  BEFORE UPDATE OR DELETE ON public.bundle_fabric_lots
  FOR EACH ROW EXECUTE FUNCTION public.prevent_audit_log_mutation();

-- ============================================================================
-- 4. EMPLOYEE SKILL QUALIFICATIONS (REQ-43)
-- ============================================================================

CREATE TABLE public.employee_skill_qualifications (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id uuid NOT NULL REFERENCES public.organizations(id),
  factory_id uuid NOT NULL REFERENCES public.factories(id),
  profile_id uuid NOT NULL REFERENCES public.profiles(id),
  operation_code text NOT NULL CHECK (length(btrim(operation_code)) BETWEEN 1 AND 80),
  skill_level text NOT NULL CHECK (skill_level IN ('trainee', 'assisted', 'qualified', 'senior', 'master')),
  qualification_status text NOT NULL DEFAULT 'active'
    CHECK (qualification_status IN ('active', 'expired', 'revoked', 'pending_review')),
  rank_id uuid,
  verified_by uuid NOT NULL REFERENCES public.profiles(id),
  effective_from date NOT NULL DEFAULT CURRENT_DATE,
  review_at date CHECK (review_at IS NULL OR review_at >= effective_from),
  notes text CHECK (notes IS NULL OR length(btrim(notes)) <= 300),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CHECK (verified_by <> profile_id),
  UNIQUE (factory_id, profile_id, operation_code, effective_from),
  FOREIGN KEY (factory_id, rank_id) REFERENCES public.ranks(factory_id, id)
);

CREATE UNIQUE INDEX emp_skill_active_unique_idx
  ON public.employee_skill_qualifications (factory_id, profile_id, operation_code)
  WHERE qualification_status = 'active';

CREATE INDEX emp_skill_factory_op_idx
  ON public.employee_skill_qualifications (factory_id, operation_code, qualification_status);

CREATE TABLE public.employee_skill_qualification_history (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  qualification_id uuid NOT NULL REFERENCES public.employee_skill_qualifications(id),
  factory_id uuid NOT NULL REFERENCES public.factories(id),
  previous_skill_level text,
  new_skill_level text NOT NULL,
  previous_status text,
  new_status text NOT NULL,
  changed_by uuid NOT NULL REFERENCES public.profiles(id),
  reason text CHECK (reason IS NULL OR length(btrim(reason)) <= 300),
  changed_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX emp_skill_history_qual_idx
  ON public.employee_skill_qualification_history (qualification_id, changed_at DESC);

CREATE TRIGGER emp_skill_history_immutable
  BEFORE UPDATE OR DELETE ON public.employee_skill_qualification_history
  FOR EACH ROW EXECUTE FUNCTION public.prevent_audit_log_mutation();

-- ============================================================================
-- 5. FACTORY COST RATES (REQ-45)
-- ============================================================================

CREATE TABLE public.factory_cost_rates (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  factory_id uuid NOT NULL REFERENCES public.factories(id),
  hourly_labour_rate numeric(12,4) NOT NULL CHECK (hourly_labour_rate > 0),
  currency text NOT NULL CHECK (currency ~ '^[A-Z]{3}$'),
  rework_minutes_default numeric(8,2) NOT NULL CHECK (rework_minutes_default > 0 AND rework_minutes_default <= 1440),
  effective_from date NOT NULL,
  effective_to date CHECK (effective_to IS NULL OR effective_to >= effective_from),
  approved_by uuid NOT NULL REFERENCES public.profiles(id),
  approved_at timestamptz NOT NULL DEFAULT now(),
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX factory_cost_rates_lookup_idx
  ON public.factory_cost_rates (factory_id, effective_from DESC);

CREATE OR REPLACE FUNCTION stitchflow_internal.guard_factory_cost_rate_overlap()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = ''
AS $$
DECLARE
  v_conflict boolean;
BEGIN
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

CREATE TRIGGER factory_cost_rate_no_overlap
  BEFORE INSERT OR UPDATE ON public.factory_cost_rates
  FOR EACH ROW EXECUTE FUNCTION stitchflow_internal.guard_factory_cost_rate_overlap();

CREATE TRIGGER factory_cost_rate_no_delete
  BEFORE DELETE ON public.factory_cost_rates
  FOR EACH ROW EXECUTE FUNCTION public.prevent_audit_log_mutation();

-- ============================================================================
-- 6. MACHINE MAINTENANCE SCHEDULES & SERVICE HISTORY (REQ-49)
-- ============================================================================

CREATE TABLE public.machine_service_schedules (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  factory_id uuid NOT NULL REFERENCES public.factories(id),
  line_id uuid NOT NULL,
  machine_code text NOT NULL CHECK (length(btrim(machine_code)) BETWEEN 1 AND 48),
  service_interval_days integer NOT NULL CHECK (service_interval_days BETWEEN 1 AND 3650),
  last_serviced_at timestamptz,
  next_service_due_at timestamptz NOT NULL,
  maintenance_status text NOT NULL DEFAULT 'operational'
    CHECK (maintenance_status IN ('operational', 'due', 'overdue', 'in_maintenance', 'out_of_service')),
  responsible_profile_id uuid REFERENCES public.profiles(id),
  readiness_confirmed_by uuid REFERENCES public.profiles(id),
  readiness_confirmed_at timestamptz,
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (factory_id, machine_code),
  FOREIGN KEY (factory_id, line_id) REFERENCES public.production_lines(factory_id, id)
);

CREATE TABLE public.machine_service_logs (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  schedule_id uuid NOT NULL REFERENCES public.machine_service_schedules(id),
  factory_id uuid NOT NULL REFERENCES public.factories(id),
  machine_code text NOT NULL CHECK (length(btrim(machine_code)) BETWEEN 1 AND 48),
  service_type text NOT NULL CHECK (service_type IN ('preventive', 'corrective', 'calibration', 'inspection')),
  performed_by uuid NOT NULL REFERENCES public.profiles(id),
  confirmed_by uuid REFERENCES public.profiles(id),
  notes text CHECK (notes IS NULL OR length(btrim(notes)) <= 500),
  serviced_at timestamptz NOT NULL DEFAULT now(),
  CHECK (confirmed_by IS NULL OR confirmed_by <> performed_by)
);

CREATE INDEX machine_service_schedules_due_idx
  ON public.machine_service_schedules (factory_id, maintenance_status, next_service_due_at);
CREATE INDEX machine_service_logs_schedule_idx
  ON public.machine_service_logs (schedule_id, serviced_at DESC);

CREATE TRIGGER machine_service_logs_immutable
  BEFORE UPDATE OR DELETE ON public.machine_service_logs
  FOR EACH ROW EXECUTE FUNCTION public.prevent_audit_log_mutation();

-- ============================================================================
-- 7. BUYER-SPECIFIC CARTON PACKING RULES (REQ-51)
-- ============================================================================

CREATE TABLE public.buyer_packing_rules (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  factory_id uuid NOT NULL REFERENCES public.factories(id),
  buyer_id uuid NOT NULL,
  style_id uuid,
  max_pieces_per_carton integer NOT NULL CHECK (max_pieces_per_carton BETWEEN 1 AND 10000),
  allow_mixed_sizes boolean NOT NULL DEFAULT false,
  allow_mixed_colors boolean NOT NULL DEFAULT false,
  size_assortment jsonb,
  color_assortment jsonb,
  max_carton_weight_grams integer CHECK (max_carton_weight_grams IS NULL OR max_carton_weight_grams > 0),
  garment_unit_weight_grams integer CHECK (garment_unit_weight_grams IS NULL OR garment_unit_weight_grams > 0),
  specification_notes text CHECK (specification_notes IS NULL OR length(btrim(specification_notes)) <= 500),
  is_active boolean NOT NULL DEFAULT true,
  created_by uuid NOT NULL REFERENCES public.profiles(id),
  updated_at timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY (factory_id, buyer_id) REFERENCES public.buyers(factory_id, id),
  FOREIGN KEY (factory_id, style_id) REFERENCES public.garment_styles(factory_id, id)
);

CREATE UNIQUE INDEX buyer_packing_rules_buyer_style_active_idx
  ON public.buyer_packing_rules (factory_id, buyer_id, style_id)
  WHERE is_active = true AND style_id IS NOT NULL;

CREATE UNIQUE INDEX buyer_packing_rules_buyer_default_active_idx
  ON public.buyer_packing_rules (factory_id, buyer_id)
  WHERE is_active = true AND style_id IS NULL;

-- ============================================================================
-- 8. OPERATIONAL EXCEPTION LIFECYCLE PERSISTENCE
-- ============================================================================

CREATE TABLE public.operational_exceptions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  factory_id uuid NOT NULL REFERENCES public.factories(id),
  exception_key text NOT NULL CHECK (length(btrim(exception_key)) BETWEEN 1 AND 160),
  category text NOT NULL CHECK (category IN ('handover_discrepancy', 'machine_stoppage', 'wip_aging', 'quality_alert', 'material_shortage', 'other')),
  severity text NOT NULL CHECK (severity IN ('low', 'medium', 'high', 'critical')),
  status text NOT NULL DEFAULT 'open'
    CHECK (status IN ('open', 'acknowledged', 'in_progress', 'assigned', 'escalated', 'resolved')),
  assigned_to uuid REFERENCES public.profiles(id),
  escalated_to uuid REFERENCES public.profiles(id),
  corrective_action text CHECK (corrective_action IS NULL OR length(btrim(corrective_action)) <= 1000),
  production_issue_id uuid REFERENCES public.production_issues(id),
  resolved_by uuid REFERENCES public.profiles(id),
  resolved_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (factory_id, exception_key),
  CHECK ((status <> 'resolved') OR (resolved_by IS NOT NULL AND resolved_at IS NOT NULL))
);

CREATE TABLE public.operational_exception_transitions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  exception_id uuid NOT NULL REFERENCES public.operational_exceptions(id),
  from_status text CHECK (from_status IS NULL OR from_status IN ('open', 'acknowledged', 'in_progress', 'assigned', 'escalated', 'resolved')),
  to_status text NOT NULL CHECK (to_status IN ('open', 'acknowledged', 'in_progress', 'assigned', 'escalated', 'resolved')),
  actor_id uuid NOT NULL REFERENCES public.profiles(id),
  assignee_id uuid REFERENCES public.profiles(id),
  reason text CHECK (reason IS NULL OR length(btrim(reason)) <= 500),
  corrective_action text CHECK (corrective_action IS NULL OR length(btrim(corrective_action)) <= 1000),
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX operational_exceptions_factory_status_idx
  ON public.operational_exceptions (factory_id, status, updated_at DESC);
CREATE INDEX operational_exception_transitions_exc_idx
  ON public.operational_exception_transitions (exception_id, created_at DESC);

CREATE TRIGGER operational_exception_transitions_immutable
  BEFORE UPDATE OR DELETE ON public.operational_exception_transitions
  FOR EACH ROW EXECUTE FUNCTION public.prevent_audit_log_mutation();

-- ============================================================================
-- 9. RLS, GRANTS & FACTORY-SCOPED READ POLICIES
-- ============================================================================

ALTER TABLE public.bundle_lineage_operations ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.bundle_lineage ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.bundle_fabric_lots ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.employee_skill_qualifications ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.employee_skill_qualification_history ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.factory_cost_rates ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.machine_service_schedules ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.machine_service_logs ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.buyer_packing_rules ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.operational_exceptions ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.operational_exception_transitions ENABLE ROW LEVEL SECURITY;

REVOKE ALL ON
  public.bundle_lineage_operations,
  public.bundle_lineage,
  public.bundle_fabric_lots,
  public.employee_skill_qualifications,
  public.employee_skill_qualification_history,
  public.factory_cost_rates,
  public.machine_service_schedules,
  public.machine_service_logs,
  public.buyer_packing_rules,
  public.operational_exceptions,
  public.operational_exception_transitions
FROM PUBLIC, anon, authenticated;

CREATE POLICY bundle_lineage_ops_factory_read ON public.bundle_lineage_operations
  FOR SELECT TO authenticated
  USING (public.has_factory_access(factory_id));

CREATE POLICY bundle_lineage_factory_read ON public.bundle_lineage
  FOR SELECT TO authenticated
  USING (EXISTS (
    SELECT 1 FROM public.bundle_lineage_operations o
    WHERE o.id = operation_id AND public.has_factory_access(o.factory_id)
  ));

CREATE POLICY bundle_fabric_lots_factory_read ON public.bundle_fabric_lots
  FOR SELECT TO authenticated
  USING (public.has_factory_access(factory_id));

CREATE POLICY emp_skill_factory_read ON public.employee_skill_qualifications
  FOR SELECT TO authenticated
  USING (organization_id = public.current_user_org_id() AND public.has_factory_access(factory_id));

CREATE POLICY emp_skill_history_factory_read ON public.employee_skill_qualification_history
  FOR SELECT TO authenticated
  USING (public.has_factory_access(factory_id));

CREATE POLICY factory_cost_rates_mgmt_read ON public.factory_cost_rates
  FOR SELECT TO authenticated
  USING (
    public.current_user_role() IN ('md', 'factory-manager', 'supervisor')
    AND public.has_factory_access(factory_id)
  );

CREATE POLICY machine_schedules_factory_read ON public.machine_service_schedules
  FOR SELECT TO authenticated
  USING (public.has_factory_access(factory_id));

CREATE POLICY machine_logs_factory_read ON public.machine_service_logs
  FOR SELECT TO authenticated
  USING (public.has_factory_access(factory_id));

CREATE POLICY buyer_packing_rules_factory_read ON public.buyer_packing_rules
  FOR SELECT TO authenticated
  USING (public.has_factory_access(factory_id));

CREATE POLICY operational_exceptions_factory_read ON public.operational_exceptions
  FOR SELECT TO authenticated
  USING (public.has_factory_access(factory_id));

CREATE POLICY operational_exception_transitions_factory_read ON public.operational_exception_transitions
  FOR SELECT TO authenticated
  USING (EXISTS (
    SELECT 1 FROM public.operational_exceptions e
    WHERE e.id = exception_id AND public.has_factory_access(e.factory_id)
  ));

COMMIT;
