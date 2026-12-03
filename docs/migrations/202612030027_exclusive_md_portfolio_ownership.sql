-- =============================================================================
-- StitchFlow Proposed Migration 202612030027 (FORWARD-ONLY — STAGED FOR APPROVAL)
-- Strict Multi-MD Exclusive Factory Portfolio Ownership, Cross-Portfolio Guard,
-- and Notification / Assignment / Realtime RLS Hardening
--
-- Prerequisites verified via read-only preflight on 202612030026 baseline:
--   1. Zero factories with > 1 active 'md' in public.user_assignments.
--   2. Zero non-allowed roles with multi-factory active assignments.
--   3. Zero cross-organization assignments.
--
-- DO NOT APPLY TO PRODUCTION WITHOUT EXPLICIT APPROVAL.
-- =============================================================================

BEGIN;

-- -----------------------------------------------------------------------------
-- 1. Preflight Assertions (fail safely before schema changes if data violates)
-- -----------------------------------------------------------------------------
DO $$
DECLARE
  v_conflict_count INTEGER;
BEGIN
  SELECT COUNT(*) INTO v_conflict_count
  FROM (
    SELECT ua.factory_id
    FROM public.user_assignments ua
    JOIN public.profiles p ON p.id = ua.profile_id
    WHERE ua.is_active = TRUE AND p.role_code = 'md'
    GROUP BY ua.factory_id
    HAVING COUNT(DISTINCT ua.profile_id) > 1
  ) conflicts;
  IF v_conflict_count > 0 THEN
    RAISE EXCEPTION 'Preflight failed: % factory(ies) have multiple active MD owners', v_conflict_count;
  END IF;

  SELECT COUNT(*) INTO v_conflict_count
  FROM public.user_assignments ua
  JOIN public.profiles p ON p.id = ua.profile_id
  JOIN public.factories f ON f.id = ua.factory_id
  WHERE p.organization_id <> f.organization_id;
  IF v_conflict_count > 0 THEN
    RAISE EXCEPTION 'Preflight failed: % cross-organization user assignment(s) detected', v_conflict_count;
  END IF;

  SELECT COUNT(*) INTO v_conflict_count
  FROM (
    SELECT p.id
    FROM public.user_assignments ua
    JOIN public.profiles p ON p.id = ua.profile_id
    WHERE ua.is_active = TRUE AND p.role_code NOT IN ('md', 'factory-manager')
    GROUP BY p.id
    HAVING COUNT(DISTINCT ua.factory_id) > 1
  ) invalid_multi;
  IF v_conflict_count > 0 THEN
    RAISE EXCEPTION 'Preflight failed: % non-eligible role user(s) hold multi-factory assignments', v_conflict_count;
  END IF;
END $$;

-- -----------------------------------------------------------------------------
-- 2. Exclusive MD Ownership Column, Normalization & Unique Constraint
-- -----------------------------------------------------------------------------
ALTER TABLE public.user_assignments
  ADD COLUMN IF NOT EXISTS is_md_owner BOOLEAN NOT NULL DEFAULT FALSE;

-- Normalize existing MD factory assignments to factory-level exclusive ownership rows
UPDATE public.user_assignments ua
SET is_md_owner = TRUE,
    unit_id = NULL,
    department_id = NULL,
    line_id = NULL,
    workstation_id = NULL,
    updated_at = NOW()
FROM public.profiles p
WHERE p.id = ua.profile_id
  AND p.role_code = 'md'
  AND ua.is_active = TRUE;

UPDATE public.user_assignments ua
SET is_md_owner = FALSE
FROM public.profiles p
WHERE p.id = ua.profile_id
  AND (p.role_code <> 'md' OR ua.is_active = FALSE)
  AND ua.is_md_owner = TRUE;

-- DB-level enforcement: a factory can have AT MOST ONE active MD owner (race-safe)
CREATE UNIQUE INDEX IF NOT EXISTS user_assignments_exclusive_md_owner_uidx
  ON public.user_assignments (factory_id)
  WHERE is_active = TRUE AND is_md_owner = TRUE;

-- Guarantee MD factory-level index covers active MD owners as well
CREATE UNIQUE INDEX IF NOT EXISTS user_assignments_active_factory_uidx
  ON public.user_assignments (profile_id, factory_id)
  WHERE is_active = TRUE
    AND unit_id IS NULL
    AND department_id IS NULL
    AND line_id IS NULL
    AND workstation_id IS NULL;

-- -----------------------------------------------------------------------------
-- 3. Portfolio & Ownership Integrity Triggers
-- -----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION stitchflow_internal.guard_user_assignment_portfolio()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_profile RECORD;
  v_factory RECORD;
  v_target_owner UUID;
  v_other_count INTEGER;
  v_cross_portfolio_count INTEGER;
BEGIN
  -- Canonical deterministic lock order across all modules & triggers:
  --   1. public.factories (locked first, ascending by factory UUID in multi-factory txns)
  --   2. public.profiles FOR UPDATE (exclusive profile lock serializes concurrent
  --      assignments for the same employee across different factories)
  SELECT id, organization_id, is_active
  INTO v_factory
  FROM public.factories
  WHERE id = NEW.factory_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Factory % does not exist', NEW.factory_id USING ERRCODE = '23503';
  END IF;

  SELECT id, organization_id, role_code, account_status
  INTO v_profile
  FROM public.profiles
  WHERE id = NEW.profile_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Profile % does not exist', NEW.profile_id USING ERRCODE = '23503';
  END IF;

  IF v_profile.organization_id <> v_factory.organization_id THEN
    RAISE EXCEPTION 'Cross-organization factory assignment denied' USING ERRCODE = 'P0001';
  END IF;

  IF NEW.is_active = FALSE THEN
    NEW.is_md_owner := FALSE;
    RETURN NEW;
  END IF;

  IF NOT v_factory.is_active THEN
    RAISE EXCEPTION 'Cannot assign inactive factory %', NEW.factory_id USING ERRCODE = 'P0001';
  END IF;

  IF v_profile.role_code = 'md' THEN
    IF v_profile.account_status = 'rejected' THEN
      RAISE EXCEPTION 'Rejected MD profile cannot own factories' USING ERRCODE = 'P0001';
    END IF;
    NEW.is_md_owner := TRUE;
    NEW.unit_id := NULL;
    NEW.department_id := NULL;
    NEW.line_id := NULL;
    NEW.workstation_id := NULL;
    RETURN NEW;
  END IF;

  -- Non-MD roles
  NEW.is_md_owner := FALSE;

  SELECT COUNT(DISTINCT factory_id) INTO v_other_count
  FROM public.user_assignments
  WHERE profile_id = NEW.profile_id
    AND is_active = TRUE
    AND factory_id <> NEW.factory_id;

  IF v_other_count > 0 THEN
    IF v_profile.role_code <> 'factory-manager' THEN
      RAISE EXCEPTION 'Role % permits single-factory assignment only', v_profile.role_code
        USING ERRCODE = 'P0001';
    END IF;

    SELECT profile_id INTO v_target_owner
    FROM public.user_assignments
    WHERE factory_id = NEW.factory_id
      AND is_active = TRUE
      AND is_md_owner = TRUE
    LIMIT 1;

    IF v_target_owner IS NULL THEN
      RAISE EXCEPTION 'Multi-factory assignment requires factories within the same active MD portfolio'
        USING ERRCODE = 'P0001';
    END IF;

    SELECT COUNT(*) INTO v_cross_portfolio_count
    FROM public.user_assignments ua_other
    LEFT JOIN public.user_assignments ua_owner
      ON ua_owner.factory_id = ua_other.factory_id
     AND ua_owner.is_active = TRUE
     AND ua_owner.is_md_owner = TRUE
    WHERE ua_other.profile_id = NEW.profile_id
      AND ua_other.is_active = TRUE
      AND ua_other.factory_id <> NEW.factory_id
      AND ua_owner.profile_id IS DISTINCT FROM v_target_owner;

    IF v_cross_portfolio_count > 0 THEN
      RAISE EXCEPTION 'Cross-portfolio multi-factory employee assignment denied'
        USING ERRCODE = 'P0001';
    END IF;
  END IF;

  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_guard_user_assignment_portfolio ON public.user_assignments;
CREATE TRIGGER trg_guard_user_assignment_portfolio
  BEFORE INSERT OR UPDATE ON public.user_assignments
  FOR EACH ROW
  EXECUTE FUNCTION stitchflow_internal.guard_user_assignment_portfolio();

CREATE OR REPLACE FUNCTION stitchflow_internal.guard_profile_md_role_and_org()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_active_assignments INTEGER;
  v_active_factories INTEGER;
  v_gov_authorized TEXT;
BEGIN
  v_gov_authorized := current_setting('stitchflow.md_governance_authorized', true);

  -- Block unauthorized direct SQL or Supabase PostgREST creation/promotion into the 'md' role.
  -- Requires BOTH a privileged DB session (not authenticated/anon JWT) AND transaction-local governance context.
  IF (TG_OP = 'INSERT' AND NEW.role_code = 'md')
     OR (TG_OP = 'UPDATE' AND OLD.role_code IS DISTINCT FROM 'md' AND NEW.role_code = 'md') THEN
    IF v_gov_authorized IS DISTINCT FROM 'true'
       OR COALESCE(current_setting('role', true), '') IN ('authenticated', 'anon')
       OR NULLIF(current_setting('request.jwt.claim.sub', true), '') IS NOT NULL THEN
      RAISE EXCEPTION 'Direct database creation or promotion to MD role requires authorized privileged platform governance'
        USING ERRCODE = '42501';
    END IF;
  END IF;

  IF TG_OP = 'INSERT' THEN
    RETURN NEW;
  END IF;

  IF NEW.organization_id IS DISTINCT FROM OLD.organization_id THEN
    SELECT COUNT(*) INTO v_active_assignments
    FROM public.user_assignments
    WHERE profile_id = NEW.id AND is_active = TRUE;
    IF v_active_assignments > 0 THEN
      RAISE EXCEPTION 'Cannot change profile organization while active factory assignments exist'
        USING ERRCODE = 'P0001';
    END IF;
  END IF;

  IF NEW.role_code IS DISTINCT FROM OLD.role_code THEN
    SELECT COUNT(DISTINCT factory_id) INTO v_active_factories
    FROM public.user_assignments
    WHERE profile_id = NEW.id AND is_active = TRUE;

    IF OLD.role_code = 'md' AND NEW.role_code <> 'md' THEN
      IF v_active_factories > 0 THEN
        RAISE EXCEPTION 'Transfer MD factory ownership before changing MD role'
          USING ERRCODE = 'P0001';
      END IF;
    ELSIF NEW.role_code NOT IN ('md', 'factory-manager') AND v_active_factories > 1 THEN
      RAISE EXCEPTION 'Resolve multi-factory assignments before changing role to single-factory role %', NEW.role_code
        USING ERRCODE = 'P0001';
    ELSIF NEW.role_code = 'md' THEN
      UPDATE public.user_assignments
      SET is_md_owner = TRUE,
          unit_id = NULL,
          department_id = NULL,
          line_id = NULL,
          workstation_id = NULL,
          updated_at = NOW()
      WHERE profile_id = NEW.id AND is_active = TRUE;
    END IF;
  END IF;

  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_guard_profile_md_role_and_org ON public.profiles;
CREATE TRIGGER trg_guard_profile_md_role_and_org
  BEFORE INSERT OR UPDATE OF role_code, organization_id ON public.profiles
  FOR EACH ROW
  EXECUTE FUNCTION stitchflow_internal.guard_profile_md_role_and_org();

-- -----------------------------------------------------------------------------
-- 4. RLS & Realtime Hardening for Assignments, Notifications, and Devices
-- -----------------------------------------------------------------------------

-- Hide MD ownership assignment rows & non-management peer rows from floor users
DROP POLICY IF EXISTS assignment_read_own_or_scoped ON public.user_assignments;
CREATE POLICY assignment_read_own_or_scoped ON public.user_assignments
  FOR SELECT TO authenticated
  USING (
    is_active = TRUE
    AND (
      profile_id = auth.uid()
      OR (
        public.has_factory_access(factory_id)
        AND is_md_owner = FALSE
        AND public.current_user_role() IN ('md', 'factory-manager', 'supervisor')
      )
    )
  );

-- Notifications: enforce active profile + factory membership even after revocation
DROP POLICY IF EXISTS notifications_select_own ON public.notifications;
CREATE POLICY notifications_select_own ON public.notifications
  FOR SELECT TO authenticated
  USING (
    recipient_user_id = auth.uid()
    AND organization_id = public.current_user_org_id()
    AND (factory_id IS NULL OR public.has_factory_access(factory_id))
  );

DROP POLICY IF EXISTS notifications_update_own ON public.notifications;
CREATE POLICY notifications_update_own ON public.notifications
  FOR UPDATE TO authenticated
  USING (
    recipient_user_id = auth.uid()
    AND organization_id = public.current_user_org_id()
    AND (factory_id IS NULL OR public.has_factory_access(factory_id))
  )
  WITH CHECK (
    recipient_user_id = auth.uid()
    AND organization_id = public.current_user_org_id()
    AND (factory_id IS NULL OR public.has_factory_access(factory_id))
  );

REVOKE UPDATE ON public.notifications FROM authenticated;
GRANT UPDATE (read_at) ON public.notifications TO authenticated;

-- Defense-in-depth table privilege lock: authenticated/anon sessions can never INSERT/UPDATE/DELETE
-- core tenancy, role, or portfolio ownership tables even if PostgREST routes are probed directly.
REVOKE INSERT, UPDATE, DELETE, TRUNCATE ON
  public.organizations,
  public.factories,
  public.profiles,
  public.user_assignments
FROM PUBLIC, anon, authenticated;
REVOKE ALL ON public.employee_enrollment FROM PUBLIC, anon, authenticated;

-- Suspended / inactive users cannot modify device tokens or preferences directly
DROP POLICY IF EXISTS device_tokens_own ON public.user_device_tokens;
CREATE POLICY device_tokens_own ON public.user_device_tokens
  FOR ALL TO authenticated
  USING (user_id = auth.uid() AND organization_id = public.current_user_org_id())
  WITH CHECK (user_id = auth.uid() AND organization_id = public.current_user_org_id());

DROP POLICY IF EXISTS notification_preferences_own ON public.notification_preferences;
CREATE POLICY notification_preferences_own ON public.notification_preferences
  FOR ALL TO authenticated
  USING (user_id = auth.uid() AND public.current_user_org_id() IS NOT NULL)
  WITH CHECK (user_id = auth.uid() AND public.current_user_org_id() IS NOT NULL);

-- Realtime user inbox broadcast: deny suspended/inactive accounts
DROP POLICY IF EXISTS stitchflow_user_notifications_realtime ON realtime.messages;
CREATE POLICY stitchflow_user_notifications_realtime ON realtime.messages
  FOR SELECT TO authenticated
  USING (
    extension = 'broadcast'
    AND public.current_user_org_id() IS NOT NULL
    AND (SELECT realtime.topic()) = 'stitchflow:user:' || auth.uid()::text
  );

COMMIT;
