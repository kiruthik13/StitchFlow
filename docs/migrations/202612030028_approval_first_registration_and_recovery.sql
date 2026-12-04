-- =============================================================================
-- StitchFlow Proposed Migration 202612030028 (FORWARD-ONLY — STAGED FOR APPROVAL)
-- Approval-First Account Creation Requests, Narrow Subordinate Approval RBAC,
-- Trusted Enrollment Hierarchy Fields, and Provisioning Idempotency Guards
--
-- Prerequisites verified on 202612030027 baseline:
--   1. All 27 migrations (202611260001..202612030027) applied.
--   2. Strict Multi-MD exclusive factory ownership (0027) in effect.
--
-- DO NOT APPLY TO PRODUCTION WITHOUT EXPLICIT APPROVAL.
-- =============================================================================

BEGIN;

-- -----------------------------------------------------------------------------
-- 1. Narrow Subordinate Account Approval Permission (No broad user mgmt)
-- -----------------------------------------------------------------------------
INSERT INTO public.permissions (code, description)
VALUES (
  'CAN_APPROVE_SUBORDINATE_ACCOUNTS',
  'Review, approve, and reject pending subordinate account creation requests within assigned scope'
)
ON CONFLICT (code) DO NOTHING;

INSERT INTO public.role_permissions (role_code, permission_code)
SELECT r.code, 'CAN_APPROVE_SUBORDINATE_ACCOUNTS'
FROM public.roles r
WHERE r.code IN ('md', 'factory-manager', 'supervisor')
ON CONFLICT (role_code, permission_code) DO NOTHING;

-- -----------------------------------------------------------------------------
-- 2. Trusted Employee Enrollment Hierarchy Extensions (Optional / Nullable)
-- -----------------------------------------------------------------------------
ALTER TABLE public.employee_enrollment
  ADD COLUMN IF NOT EXISTS intended_role TEXT NULL CHECK (intended_role IN (
    'md', 'factory-manager', 'supervisor', 'operator', 'qc-inspector', 'store-dispatch', 'packing-staff'
  )),
  ADD COLUMN IF NOT EXISTS reporting_supervisor_id UUID NULL REFERENCES public.profiles(id) ON DELETE SET NULL,
  ADD COLUMN IF NOT EXISTS unit_id UUID NULL REFERENCES public.units(id) ON DELETE SET NULL,
  ADD COLUMN IF NOT EXISTS department_id UUID NULL REFERENCES public.departments(id) ON DELETE SET NULL,
  ADD COLUMN IF NOT EXISTS line_id UUID NULL REFERENCES public.production_lines(id) ON DELETE SET NULL,
  ADD COLUMN IF NOT EXISTS workstation_id UUID NULL REFERENCES public.workstations(id) ON DELETE SET NULL;

CREATE INDEX IF NOT EXISTS idx_employee_enrollment_lookup_active
  ON public.employee_enrollment (UPPER(btrim(employee_id)), LOWER(btrim(email)))
  WHERE is_active = TRUE;

-- -----------------------------------------------------------------------------
-- 3. Approval-First Account Creation Requests Table (Zero Password Storage)
-- -----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.account_creation_requests (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id UUID NOT NULL REFERENCES public.organizations(id) ON DELETE RESTRICT,
  factory_id UUID NOT NULL REFERENCES public.factories(id) ON DELETE RESTRICT,
  employee_id TEXT NOT NULL CHECK (employee_id = UPPER(btrim(employee_id)) AND length(btrim(employee_id)) BETWEEN 2 AND 64),
  full_name TEXT NOT NULL CHECK (length(btrim(full_name)) BETWEEN 2 AND 160),
  email TEXT NOT NULL CHECK (email = LOWER(btrim(email))),
  phone TEXT NULL,
  designation TEXT NULL,
  requested_role TEXT NULL CHECK (requested_role IN (
    'supervisor', 'operator', 'qc-inspector', 'store-dispatch', 'packing-staff'
  )),
  resolved_role TEXT NULL CHECK (resolved_role IN (
    'factory-manager', 'supervisor', 'operator', 'qc-inspector', 'store-dispatch', 'packing-staff'
  )),
  approved_role TEXT NULL CHECK (approved_role IN (
    'factory-manager', 'supervisor', 'operator', 'qc-inspector', 'store-dispatch', 'packing-staff'
  )),
  unit_id UUID NULL REFERENCES public.units(id) ON DELETE SET NULL,
  department_id UUID NULL REFERENCES public.departments(id) ON DELETE SET NULL,
  line_id UUID NULL REFERENCES public.production_lines(id) ON DELETE SET NULL,
  workstation_id UUID NULL REFERENCES public.workstations(id) ON DELETE SET NULL,
  portfolio_md_id UUID NULL REFERENCES public.profiles(id) ON DELETE SET NULL,
  assigned_approver_id UUID NULL REFERENCES public.profiles(id) ON DELETE SET NULL,
  approver_role_tier TEXT NULL CHECK (approver_role_tier IN (
    'md', 'factory-manager', 'supervisor', 'qc-superior', 'dept-superior', 'unresolved'
  )),
  enrollment_verified BOOLEAN NOT NULL DEFAULT TRUE,
  enrollment_token_hash TEXT NULL,
  status TEXT NOT NULL DEFAULT 'PENDING_APPROVAL' CHECK (status IN (
    'PENDING_APPROVAL',
    'APPROVED_PROVISIONING',
    'AWAITING_VERIFICATION',
    'ACTIVE',
    'REJECTED',
    'EXPIRED',
    'PROVISIONING_FAILED'
  )),
  status_lookup_hash TEXT NULL,
  idempotency_key TEXT NULL UNIQUE,
  supabase_user_id UUID NULL,
  provisioned_profile_id UUID NULL REFERENCES public.profiles(id) ON DELETE SET NULL,
  provisioning_attempts INTEGER NOT NULL DEFAULT 0 CHECK (provisioning_attempts >= 0),
  last_provisioning_error TEXT NULL,
  provisioning_started_at TIMESTAMPTZ NULL,
  setup_email_sent_at TIMESTAMPTZ NULL,
  setup_email_attempts INTEGER NOT NULL DEFAULT 0 CHECK (setup_email_attempts >= 0),
  setup_email_last_error TEXT NULL,
  approved_by UUID NULL REFERENCES public.profiles(id) ON DELETE SET NULL,
  approved_at TIMESTAMPTZ NULL,
  rejected_by UUID NULL REFERENCES public.profiles(id) ON DELETE SET NULL,
  rejected_at TIMESTAMPTZ NULL,
  rejection_reason TEXT NULL,
  resubmission_allowed BOOLEAN NOT NULL DEFAULT TRUE,
  expires_at TIMESTAMPTZ NULL,
  activated_at TIMESTAMPTZ NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- Prevent duplicate active / in-flight registration requests while permitting controlled resubmission after REJECTED/EXPIRED
CREATE UNIQUE INDEX IF NOT EXISTS uq_acr_active_org_employee
  ON public.account_creation_requests (organization_id, UPPER(btrim(employee_id)))
  WHERE status IN ('PENDING_APPROVAL', 'APPROVED_PROVISIONING', 'AWAITING_VERIFICATION', 'PROVISIONING_FAILED', 'ACTIVE');

CREATE UNIQUE INDEX IF NOT EXISTS uq_acr_active_email
  ON public.account_creation_requests (LOWER(btrim(email)))
  WHERE status IN ('PENDING_APPROVAL', 'APPROVED_PROVISIONING', 'AWAITING_VERIFICATION', 'PROVISIONING_FAILED', 'ACTIVE');

CREATE UNIQUE INDEX IF NOT EXISTS uq_acr_supabase_user_id
  ON public.account_creation_requests (supabase_user_id)
  WHERE supabase_user_id IS NOT NULL;

CREATE UNIQUE INDEX IF NOT EXISTS uq_acr_provisioned_profile_id
  ON public.account_creation_requests (provisioned_profile_id)
  WHERE provisioned_profile_id IS NOT NULL;

CREATE INDEX IF NOT EXISTS idx_acr_factory_status_created
  ON public.account_creation_requests (organization_id, factory_id, status, created_at DESC);

CREATE INDEX IF NOT EXISTS idx_acr_approver_status_created
  ON public.account_creation_requests (assigned_approver_id, status, created_at DESC);

CREATE INDEX IF NOT EXISTS idx_acr_portfolio_md_status_created
  ON public.account_creation_requests (portfolio_md_id, status, created_at DESC);

-- -----------------------------------------------------------------------------
-- 4. PostgreSQL Integrity & Lifecycle State-Machine Trigger
-- -----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION stitchflow_internal.guard_account_creation_request()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_factory_org_id UUID;
  v_line_factory_id UUID;
  v_unit_factory_id UUID;
  v_dept_unit_id UUID;
  v_ws_line_id UUID;
  v_active_md_owner UUID;
BEGIN
  NEW.employee_id := UPPER(btrim(NEW.employee_id));
  NEW.email := LOWER(btrim(NEW.email));
  NEW.full_name := btrim(NEW.full_name);

  SELECT organization_id INTO v_factory_org_id
  FROM public.factories
  WHERE id = NEW.factory_id;

  IF NOT FOUND OR v_factory_org_id <> NEW.organization_id THEN
    RAISE EXCEPTION 'Factory % does not belong to organization %', NEW.factory_id, NEW.organization_id
      USING ERRCODE = 'P0001';
  END IF;

  IF NEW.unit_id IS NOT NULL THEN
    SELECT factory_id INTO v_unit_factory_id FROM public.units WHERE id = NEW.unit_id;
    IF NOT FOUND OR v_unit_factory_id <> NEW.factory_id THEN
      RAISE EXCEPTION 'Unit % does not belong to factory %', NEW.unit_id, NEW.factory_id USING ERRCODE = 'P0001';
    END IF;
  END IF;

  IF NEW.department_id IS NOT NULL THEN
    SELECT u.factory_id, d.unit_id INTO v_unit_factory_id, v_dept_unit_id
    FROM public.departments d
    JOIN public.units u ON u.id = d.unit_id
    WHERE d.id = NEW.department_id;
    IF NOT FOUND OR v_unit_factory_id <> NEW.factory_id OR (NEW.unit_id IS NOT NULL AND v_dept_unit_id <> NEW.unit_id) THEN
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

  -- Enforce exclusive MD portfolio alignment if an active MD owner exists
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

  -- UPDATE transitions & immutability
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
  ELSIF OLD.status = 'AWAITING_VERIFICATION' AND NEW.status NOT IN ('AWAITING_VERIFICATION', 'ACTIVE') THEN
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

REVOKE ALL ON FUNCTION stitchflow_internal.guard_account_creation_request() FROM PUBLIC;

DROP TRIGGER IF EXISTS trg_guard_account_creation_request ON public.account_creation_requests;
CREATE TRIGGER trg_guard_account_creation_request
  BEFORE INSERT OR UPDATE ON public.account_creation_requests
  FOR EACH ROW EXECUTE FUNCTION stitchflow_internal.guard_account_creation_request();

-- -----------------------------------------------------------------------------
-- 5. Row Level Security & Privilege Boundaries
-- -----------------------------------------------------------------------------
ALTER TABLE public.account_creation_requests ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.account_creation_requests FROM PUBLIC, anon, authenticated;

DROP POLICY IF EXISTS acr_select_scoped ON public.account_creation_requests;
CREATE POLICY acr_select_scoped ON public.account_creation_requests
  FOR SELECT TO authenticated
  USING (
    organization_id = public.current_user_org_id()
    AND public.has_factory_access(factory_id)
    AND (
      public.current_user_role() IN ('md', 'factory-manager')
      OR (
        public.current_user_role() = 'supervisor'
        AND (
          assigned_approver_id = auth.uid()
          OR (
            COALESCE(approved_role, resolved_role) IN ('operator', 'packing-staff')
            AND assigned_approver_id IS NULL
          )
        )
      )
    )
  );

COMMIT;
