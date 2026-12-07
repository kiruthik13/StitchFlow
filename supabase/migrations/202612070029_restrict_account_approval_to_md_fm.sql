-- =============================================================================
-- StitchFlow Proposed Migration 202612070029 (FORWARD-ONLY — STAGED FOR APPROVAL)
-- Defense-in-Depth: Remove CAN_APPROVE_SUBORDINATE_ACCOUNTS from Supervisor
-- and Restrict account_creation_requests RLS Visibility Exclusively to MD & FM
--
-- Prerequisites:
--   1. Migration 202612030028_approval_first_registration_and_recovery.sql applied.
--   2. Do NOT modify 202612030028; this migration is forward-only and idempotent.
--   3. Preserves all MD, Factory Manager, and unrelated Supervisor operational
--      permissions (CAN_LOOKUP_BARCODE, CAN_SCAN_PRODUCTION, CAN_ASSIGN_WORK,
--      CAN_ENTER_PRODUCTION, CAN_VIEW_EXECUTIVE_REPORTS).
--
-- DO NOT APPLY TO LIVE DATABASE WITHOUT EXPLICIT RELEASE APPROVAL.
-- =============================================================================

BEGIN;

-- 1. Revoke CAN_APPROVE_SUBORDINATE_ACCOUNTS exclusively from supervisor role
DELETE FROM public.role_permissions
WHERE role_code = 'supervisor'
  AND permission_code = 'CAN_APPROVE_SUBORDINATE_ACCOUNTS';

-- 2. Restrict account_creation_requests RLS SELECT policy exclusively to md & factory-manager
DROP POLICY IF EXISTS acr_select_scoped ON public.account_creation_requests;
CREATE POLICY acr_select_scoped ON public.account_creation_requests
  FOR SELECT TO authenticated
  USING (
    organization_id = public.current_user_org_id()
    AND public.has_factory_access(factory_id)
    AND public.current_user_role() IN ('md', 'factory-manager')
  );

COMMIT;
