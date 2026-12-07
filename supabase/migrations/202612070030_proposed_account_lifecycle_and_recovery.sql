-- =============================================================================
-- StitchFlow Proposed Migration 202612070030 (FORWARD-ONLY — STAGED FOR APPROVAL)
-- Account Lifecycle Trigger Update: Allow Revoking AWAITING_VERIFICATION -> EXPIRED
--
-- Prerequisites:
--   1. Migrations 202611260001..202612070029 applied.
--   2. Preserves all existing business data, audit logs, and MD portfolio isolation.
--
-- DO NOT APPLY TO LIVE DATABASE WITHOUT EXPLICIT APPROVAL.
-- =============================================================================

BEGIN;

CREATE OR REPLACE FUNCTION stitchflow_internal.guard_account_creation_request()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_unit_factory_id UUID;
  v_dept_unit_id UUID;
  v_dept_factory_id UUID;
  v_line_factory_id UUID;
  v_ws_line_id UUID;
  v_active_md_owner UUID;
BEGIN
  IF NEW.employee_id IS NULL OR btrim(NEW.employee_id) = '' THEN
    RAISE EXCEPTION 'Employee ID is required' USING ERRCODE = '23514';
  END IF;
  IF NEW.email IS NULL OR btrim(NEW.email) = '' THEN
    RAISE EXCEPTION 'Email is required' USING ERRCODE = '23514';
  END IF;

  NEW.employee_id := UPPER(btrim(NEW.employee_id));
  NEW.email := LOWER(btrim(NEW.email));

  IF NEW.unit_id IS NOT NULL THEN
    SELECT factory_id INTO v_unit_factory_id FROM public.units WHERE id = NEW.unit_id;
    IF NOT FOUND OR v_unit_factory_id <> NEW.factory_id THEN
      RAISE EXCEPTION 'Unit % does not belong to factory %', NEW.unit_id, NEW.factory_id USING ERRCODE = 'P0001';
    END IF;
  END IF;

  IF NEW.department_id IS NOT NULL THEN
    SELECT d.unit_id, u.factory_id INTO v_dept_unit_id, v_dept_factory_id
    FROM public.departments d
    JOIN public.units u ON u.id = d.unit_id
    WHERE d.id = NEW.department_id;
    IF NOT FOUND OR v_dept_factory_id <> NEW.factory_id OR (NEW.unit_id IS NOT NULL AND v_dept_unit_id <> NEW.unit_id) THEN
      RAISE EXCEPTION 'Department % does not belong to factory scope', NEW.department_id USING ERRCODE = 'P0001';
    END IF;
  END IF;

  IF NEW.line_id IS NOT NULL THEN
    SELECT factory_id INTO v_line_factory_id FROM public.production_lines WHERE id = NEW.line_id;
    IF NOT FOUND OR v_line_factory_id <> NEW.factory_id THEN
      RAISE EXCEPTION 'Line % does not belong to factory %', NEW.line_id, NEW.factory_id USING ERRCODE = 'P0001';
    END IF;
  END IF;

  IF NEW.workstation_id IS NOT NULL THEN
    SELECT pl.factory_id, w.line_id INTO v_line_factory_id, v_ws_line_id
    FROM public.workstations w
    JOIN public.production_lines pl ON pl.id = w.line_id
    WHERE w.id = NEW.workstation_id;
    IF NOT FOUND OR v_line_factory_id <> NEW.factory_id OR (NEW.line_id IS NOT NULL AND v_ws_line_id <> NEW.line_id) THEN
      RAISE EXCEPTION 'Workstation % does not belong to factory/line scope', NEW.workstation_id USING ERRCODE = 'P0001';
    END IF;
  END IF;

  SELECT ua.profile_id INTO v_active_md_owner
  FROM public.user_assignments ua
  WHERE ua.factory_id = NEW.factory_id
    AND ua.is_active = TRUE
    AND ua.is_md_owner = TRUE
  LIMIT 1;

  IF v_active_md_owner IS NOT NULL AND NEW.portfolio_md_id IS NOT NULL AND NEW.portfolio_md_id <> v_active_md_owner THEN
    RAISE EXCEPTION 'Portfolio MD % does not match active MD owner of factory %', NEW.portfolio_md_id, NEW.factory_id
      USING ERRCODE = 'P0001';
  END IF;

  IF TG_OP = 'INSERT' THEN
    IF NEW.status <> 'PENDING_APPROVAL' THEN
      RAISE EXCEPTION 'New account creation requests must start in PENDING_APPROVAL' USING ERRCODE = 'P0001';
    END IF;
    IF NEW.provisioned_profile_id IS NOT NULL OR NEW.supabase_user_id IS NOT NULL THEN
      RAISE EXCEPTION 'Pending account creation requests must not reference Auth or profile records' USING ERRCODE = 'P0001';
    END IF;
    IF EXISTS (
      SELECT 1 FROM public.profiles p
      WHERE (p.organization_id = NEW.organization_id AND UPPER(btrim(p.employee_id)) = NEW.employee_id)
         OR LOWER(btrim(p.email)) = NEW.email
    ) THEN
      RAISE EXCEPTION 'Duplicate employee account already exists' USING ERRCODE = '23505';
    END IF;
    RETURN NEW;
  END IF;

  NEW.updated_at := NOW();

  IF OLD.organization_id <> NEW.organization_id OR OLD.factory_id <> NEW.factory_id
     OR OLD.employee_id <> NEW.employee_id OR OLD.email <> NEW.email THEN
    RAISE EXCEPTION 'Core identity and scope fields on account_creation_requests are immutable' USING ERRCODE = 'P0001';
  END IF;

  IF NEW.provisioned_profile_id IS NOT NULL AND (
    NEW.approved_by = NEW.provisioned_profile_id OR NEW.rejected_by = NEW.provisioned_profile_id
  ) THEN
    RAISE EXCEPTION 'Self-approval or self-rejection is strictly prohibited' USING ERRCODE = '42501';
  END IF;

  IF OLD.status = 'ACTIVE' AND NEW.status <> 'ACTIVE' THEN
    RAISE EXCEPTION 'ACTIVE account creation requests are terminal' USING ERRCODE = 'P0001';
  ELSIF OLD.status = 'REJECTED' AND NEW.status <> 'REJECTED' THEN
    RAISE EXCEPTION 'REJECTED account creation requests are terminal' USING ERRCODE = 'P0001';
  ELSIF OLD.status = 'EXPIRED' AND NEW.status <> 'EXPIRED' THEN
    RAISE EXCEPTION 'EXPIRED account creation requests are terminal' USING ERRCODE = 'P0001';
  ELSIF OLD.status = 'PENDING_APPROVAL' AND NEW.status NOT IN ('PENDING_APPROVAL', 'APPROVED_PROVISIONING', 'REJECTED', 'EXPIRED') THEN
    RAISE EXCEPTION 'Invalid state transition from PENDING_APPROVAL to %', NEW.status USING ERRCODE = 'P0001';
  ELSIF OLD.status = 'APPROVED_PROVISIONING' AND NEW.status NOT IN ('APPROVED_PROVISIONING', 'AWAITING_VERIFICATION', 'PROVISIONING_FAILED') THEN
    RAISE EXCEPTION 'Invalid state transition from APPROVED_PROVISIONING to %', NEW.status USING ERRCODE = 'P0001';
  ELSIF OLD.status = 'PROVISIONING_FAILED' AND NEW.status NOT IN ('PROVISIONING_FAILED', 'APPROVED_PROVISIONING', 'REJECTED', 'EXPIRED') THEN
    RAISE EXCEPTION 'Invalid state transition from PROVISIONING_FAILED to %', NEW.status USING ERRCODE = 'P0001';
  ELSIF OLD.status = 'AWAITING_VERIFICATION' AND NEW.status NOT IN ('AWAITING_VERIFICATION', 'ACTIVE', 'EXPIRED') THEN
    RAISE EXCEPTION 'Invalid state transition from AWAITING_VERIFICATION to %', NEW.status USING ERRCODE = 'P0001';
  END IF;

  IF NEW.status IN ('AWAITING_VERIFICATION', 'ACTIVE') AND (NEW.provisioned_profile_id IS NULL OR NEW.supabase_user_id IS NULL) THEN
    RAISE EXCEPTION 'State % requires provisioned_profile_id and supabase_user_id', NEW.status USING ERRCODE = 'P0001';
  END IF;

  IF NEW.status = 'REJECTED' AND (NEW.provisioned_profile_id IS NOT NULL OR NEW.supabase_user_id IS NOT NULL) THEN
    RAISE EXCEPTION 'Rejected requests must never hold Auth or Profile links' USING ERRCODE = 'P0001';
  END IF;

  RETURN NEW;
END;
$$;

COMMIT;
