# StitchFlow — Database Migration Review & Status

**Last Verified:** 2026-12-03  
**Source of Truth:** [supabase/migrations/](file:///c:/Users/Kathik/Downloads/StitchFlow-main/supabase/migrations), [docs/migrations/](file:///c:/Users/Kathik/Downloads/StitchFlow-main/docs/migrations), and [backend/src/scripts/migrate-up.ts](file:///c:/Users/Kathik/Downloads/StitchFlow-main/backend/src/scripts/migrate-up.ts)

---

## 1. Historical Phase 1 Security Review (Preserved)

**Reviewed Files:** `supabase/migrations/202611260001_phase1_org_auth_audit.sql`, `supabase/seed.sql`, `supabase/config.toml`

1. **SECURITY DEFINER Search-Path & Execution Grants**: Added `SET search_path = public, pg_temp` to `current_user_org_id()`, `current_user_role()`, and `has_factory_access()`, restricting `EXECUTE` to `authenticated, service_role`.
2. **Complete RLS Coverage**: Enabled RLS on all Phase 1 tables with scoped `SELECT` policies.
3. **No Recursive RLS Policies**: Helper functions read `profiles` as `SECURITY DEFINER`.
4. **Account Status Enforcement**: Helper functions filter `AND account_status = 'active'`, blocking `pending`, `suspended`, and `rejected` accounts.
5. **No Client-Side Privilege Escalation or Audit Forgery**: `profiles`, `user_assignments`, and `audit_logs` deny direct `INSERT`/`UPDATE`/`DELETE` from `authenticated`; `trg_audit_logs_immutable` prevents `audit_logs` mutation.
6. **Duplicate Employee Prevention**: `UNIQUE (organization_id, employee_id)` and `email TEXT NOT NULL UNIQUE`.
7. **Audit Unit Context**: `unit_id UUID REFERENCES public.units(id) ON DELETE RESTRICT` added to `audit_logs`.

---

## 2. Complete Migration Inventory & Verification Status

| Range | Migration Files in Repo (`supabase/migrations/`) | Repo Status | Local Jest / SQL Check | Remote Supabase & Deployed App Status |
|---|---|---|---|---|
| **0001** | `202611260001_phase1_org_auth_audit.sql` | Present | Mocked in `phase1-security.spec.ts` | Applied to live Supabase; verified with live logins & FactoryScope checks |
| **0002–0004** | `0002_phase2_job_foundation.sql`, `0003_phase1_employee_enrollment_scope.sql`, `0004_phase2_approval_bundle_identity.sql` | Present | Mocked in `jobs.spec.ts`, `employee-enrollment.spec.ts`, `phase2-completion.spec.ts` | Applied to live Supabase; verified via live factory/job/user flows |
| **0005–0007** | `0005_phase3_cutting_output.sql`, `0006_phase5_cut_stock_handovers.sql`, `0007_routed_production_quality_packing.sql` | Present | Mocked in `cutting-output.spec.ts`, `cut-stock.spec.ts`, `routed-workflow.spec.ts` | Applied in production DB; physical-device scan/QC/packing E2E pending |
| **0008–0012** | `0008_private_factory_updates.sql` – `0012_quality_measurements_and_evidence.sql` | Applied | Mocked in `job-closing-and-recovery.spec.ts`, `quality-evidence.spec.ts` | Applied in live Supabase (`27/27` verified via `verify-live-e2e.js`) |
| **0013–0017** | `0013_raw_material_inventory.sql` – `0017_raw_transfer_discrepancies.sql` | Applied | Mocked in `stock-shipment-report.spec.ts` | Applied in live Supabase (`27/27` verified via `verify-live-e2e.js`) |
| **0018–0022** | `0018_phase2_specialized_masters.sql` – `0022_phase6_planning_intelligence.sql` | Applied | Mocked in `phase2/3/4/5/6-completion.spec.ts` | Applied in live Supabase (`27/27` verified via `verify-live-e2e.js`) |
| **0023–0024** | `0023_notifications_system.sql`, `0024_enterprise_schema_hardening.sql` | Applied | `notifications.spec.ts`, `schema-0024-hardening.spec.ts` | Applied in live Supabase (`27/27` verified) |
| **0025** | `202612020025_mathematical_integrity_hardening.sql` | Applied | `mathematical-integrity.spec.ts` | Applied in live Supabase (`27/27` verified) |
| **0026–0027** | `202612030026_multi_md_factory_isolation.sql`, `202612030027_exclusive_md_portfolio_ownership.sql` | Applied | `multi-md-isolation.spec.ts` | Applied in live Supabase (`27/27` verified) |
| **0028** | `docs/migrations/202612030028_approval_first_registration_and_recovery.sql` | Staged (Review) | `approval-registration-recovery.spec.ts` | Staged in `docs/migrations/` awaiting explicit production approval |

> **Verification**: `npm run verify:e2e` confirms all **27/27** applied migrations in `supabase/migrations/` are recorded in `public.stitchflow_schema_migrations`. Automated Jest suites (`30/30` suites, `188/188` tests) mock database connections.
