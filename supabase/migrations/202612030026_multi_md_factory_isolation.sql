-- Multi-MD & Multi-Factory Portfolio Isolation
-- Ensures each Managing Director is strictly scoped to their own assigned factories in public.user_assignments.
-- Zero cross-MD access to another MD's factories, employees, roster, transfers, audit logs, or notifications.

BEGIN;

-- 1. Enforce user_assignments factory membership for ALL roles including 'md'
CREATE OR REPLACE FUNCTION public.has_factory_access(target_factory_id uuid)
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
  SELECT EXISTS (
    SELECT 1
    FROM public.profiles p
    JOIN public.factories f
      ON f.id = target_factory_id
     AND f.organization_id = p.organization_id
     AND f.is_active
    JOIN public.user_assignments a
      ON a.profile_id = p.id
     AND a.factory_id = f.id
     AND a.is_active
    WHERE p.id = auth.uid()
      AND p.account_status = 'active'
  );
$$;

-- 2. Isolate peer MDs and factory-scoped employees in profiles RLS
DROP POLICY IF EXISTS profile_read_own_or_org ON public.profiles;
CREATE POLICY profile_read_own_or_org ON public.profiles FOR SELECT TO authenticated
USING (
  id = auth.uid() OR (
    organization_id = public.current_user_org_id()
    AND public.current_user_role() IN ('md', 'factory-manager', 'supervisor')
    AND profiles.role_code <> 'md'
    AND (
      public.current_user_role() = 'md'
      OR profiles.role_code <> 'factory-manager'
    )
    AND EXISTS (
      SELECT 1
      FROM public.user_assignments a
      WHERE a.profile_id = profiles.id
        AND a.is_active = TRUE
        AND public.has_factory_access(a.factory_id)
    )
    AND NOT EXISTS (
      SELECT 1
      FROM public.user_assignments a
      WHERE a.profile_id = profiles.id
        AND a.is_active = TRUE
        AND NOT public.has_factory_access(a.factory_id)
    )
  )
);

-- 3. Restrict executive audit log reads strictly to accessible assigned factories (even for MDs)
DROP POLICY IF EXISTS audit_read_management ON public.audit_logs;
CREATE POLICY audit_read_management ON public.audit_logs FOR SELECT TO authenticated
USING (
  organization_id = public.current_user_org_id()
  AND public.current_user_role() IN ('md', 'factory-manager', 'supervisor')
  AND factory_id IS NOT NULL
  AND public.has_factory_access(factory_id)
);

-- 4. Prevent duplicate active factory-level assignment rows per profile & factory
CREATE UNIQUE INDEX IF NOT EXISTS user_assignments_active_factory_uidx
  ON public.user_assignments (profile_id, factory_id)
  WHERE is_active = TRUE
    AND unit_id IS NULL
    AND department_id IS NULL
    AND line_id IS NULL
    AND workstation_id IS NULL;

-- 5. Remove deprecated org-wide MD factory bypass permission
DELETE FROM public.role_permissions
WHERE role_code = 'md'
  AND permission_code = 'CAN_VIEW_ALL_FACTORIES';

COMMIT;
