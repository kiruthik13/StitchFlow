# StitchFlow — Migration 0024 Schema Hardening & Final Approval Proposal

**Status:** APPLIED LIVE ON SUPABASE (`zmxwdzbapuiwhqtldrtm`) via `npm run migrate:up` — **24/24 MIGRATIONS VERIFIED** (`2026-11-30`)  
**Baseline:** `202611260001` through `202611260023`  
**Candidate File:** [202611300024_enterprise_schema_hardening.sql](file:///c:/Users/Kathik/Downloads/StitchFlow-main/supabase/migrations/202611300024_enterprise_schema_hardening.sql)

---

## 1. Tables & Columns Added

### Altered Existing Tables (Strictly Additive & Backward-Compatible)
1. **`public.bundles`**
   - `status text NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'retired_split', 'retired_merged'))`
   - `retired_at timestamptz`
   - `retired_by uuid REFERENCES public.profiles(id)`
   - `CONSTRAINT bundles_retired_metadata_chk` enforcing retired timestamp/actor consistency
   - Index: `bundles_job_status_idx (job_id, status)`
2. **`public.garment_styles`**
   - `image_path text` (length `1..320`, rejects `..` traversal)
   - `image_mime_type text CHECK (image_mime_type IN ('image/jpeg', 'image/png', 'image/webp'))`
   - `image_size_bytes integer CHECK (image_size_bytes > 0 AND image_size_bytes <= 5242880)`
   - `image_sha256 text CHECK (image_sha256 ~ '^[0-9a-f]{64}$')`
   - `image_updated_at timestamptz`
   - `image_updated_by uuid REFERENCES public.profiles(id)`

### New Tables (11 Tables)
1. **`public.bundle_lineage_operations`**: Operation-level split/merge identity (`id`, `factory_id`, `job_id`, `operation_type`, `request_id`, `actor_id`, `total_input_quantity`, `total_output_quantity`, `reason`, `created_at`). Enforces `total_input_quantity = total_output_quantity` and `UNIQUE (actor_id, request_id)` idempotency.
2. **`public.bundle_lineage`**: Many-to-many DAG edges (`id`, `operation_id`, `parent_bundle_id`, `child_bundle_id`, `moved_quantity`, `created_at`). Enforces `parent_bundle_id <> child_bundle_id`, `UNIQUE (operation_id, parent_bundle_id, child_bundle_id)`, and acyclic trigger `stitchflow_internal.guard_bundle_lineage_acyclic()`.
3. **`public.bundle_fabric_lots`**: Bundle-to-material-movement traceability (`id`, `factory_id`, `bundle_id`, `material_movement_id`, `cutting_output_event_id`, `fabric_lot_code`, `roll_code`, `allocated_quantity`, `measurement_unit`, `recorded_by`, `recorded_at`, `request_id`). Enforces over-allocation & org/factory scope trigger `stitchflow_internal.guard_fabric_lot_allocation()`.
4. **`public.employee_skill_qualifications`**: Verified operator skill qualifications (`id`, `organization_id`, `factory_id`, `profile_id`, `operation_code`, `skill_level`, `qualification_status`, `rank_id`, `verified_by`, `effective_from`, `review_at`, `notes`, `created_at`, `updated_at`). Enforces `verified_by <> profile_id` and active uniqueness `emp_skill_active_unique_idx`.
5. **`public.employee_skill_qualification_history`**: Immutable qualification state transition log (`id`, `qualification_id`, `factory_id`, `previous_skill_level`, `new_skill_level`, `previous_status`, `new_status`, `changed_by`, `reason`, `changed_at`).
6. **`public.factory_cost_rates`**: Approved labour & rework cost rates (`id`, `factory_id`, `hourly_labour_rate numeric(12,4)`, `currency`, `rework_minutes_default numeric(8,2)`, `effective_from`, `effective_to`, `approved_by`, `approved_at`, `created_at`). Enforces non-overlapping date ranges via trigger `stitchflow_internal.guard_factory_cost_rate_overlap()` and blocks `DELETE`.
7. **`public.machine_service_schedules`**: Factory machine maintenance schedules (`id`, `factory_id`, `line_id`, `machine_code`, `service_interval_days`, `last_serviced_at`, `next_service_due_at`, `maintenance_status`, `responsible_profile_id`, `readiness_confirmed_by`, `readiness_confirmed_at`, `updated_at`).
8. **`public.machine_service_logs`**: Immutable service history (`id`, `schedule_id`, `factory_id`, `machine_code`, `service_type`, `performed_by`, `confirmed_by`, `notes`, `serviced_at`). Enforces `confirmed_by IS NULL OR confirmed_by <> performed_by`.
9. **`public.buyer_packing_rules`**: Persistent buyer/style carton packing specifications (`id`, `factory_id`, `buyer_id`, `style_id`, `max_pieces_per_carton`, `allow_mixed_sizes`, `allow_mixed_colors`, `size_assortment`, `color_assortment`, `max_carton_weight_grams`, `garment_unit_weight_grams`, `specification_notes`, `is_active`, `created_by`, `updated_at`).
10. **`public.operational_exceptions`**: Authoritative exception lifecycle state (`id`, `factory_id`, `exception_key`, `category`, `severity`, `status`, `assigned_to`, `escalated_to`, `corrective_action`, `production_issue_id`, `resolved_by`, `resolved_at`, `created_at`, `updated_at`).
11. **`public.operational_exception_transitions`**: Immutable exception transition audit trail (`id`, `exception_id`, `from_status`, `to_status`, `actor_id`, `assignee_id`, `reason`, `corrective_action`, `created_at`).

---

## 2. Security, RLS & Backend Authorization Matrix

- **Important Architecture Note (`DatabaseService`)**: NestJS connects to PostgreSQL via `pg.Pool` (`DATABASE_URL`), which uses the database owner / pooler role (`BYPASSRLS`). Therefore, **RLS alone never secures NestJS queries**; server-side guards (`JwtAuthGuard`, `PermissionsGuard`, `FactoryScopeGuard`) and explicit `WHERE ${factoryScope}` SQL predicates remain mandatory on every endpoint.
- **Database Hardening**: All 11 new tables execute `ENABLE ROW LEVEL SECURITY`, `REVOKE ALL FROM PUBLIC, anon, authenticated`, and factory-scoped `SELECT` RLS policies using `public.has_factory_access(factory_id)` (matching `202611260001`). `factory_cost_rates` RLS additionally restricts reads to `md`, `factory-manager`, and `supervisor`.
- **Private Storage Bucket (`stitchflow-style-images`)**: `public = false`, `file_size_limit = 5242880` (5 MB), `allowed_mime_types = ARRAY['image/jpeg', 'image/png', 'image/webp']`, paired with `AS RESTRICTIVE FOR ALL TO anon, authenticated` on `storage.objects` so all uploads and signed URLs are brokered exclusively by the NestJS backend.

---

## 3. Backfill, Compatibility & Safe Rollback Strategy

- **Backfill Strategy**:
  - `bundles.status` defaults to `'active'` for all existing rows with zero downtime.
  - **No fabricated historical records**: Existing `raw_material_movements`, `tailor_mappings`, and `garment_styles` rows are NOT backfilled with synthetic fabric lots, skill verifications, cost rates, or images.
- **Existing API Compatibility**:
  - All existing `0001`–`0023` endpoints remain 100% backward-compatible because new columns have safe defaults/nullability and new tables are strictly additive.
- **Rollback & Recovery Strategy (Non-Destructive)**:
  - **Do NOT execute `DROP TABLE` / `DROP COLUMN` after new production data is written.**
  - **Application Rollback**: Disable Migration 0024 feature routes/flags in the backend and roll back Railway deployment to the prior release while preserving newly created rows in `0024` tables.
  - **Pre-Execution Requirement**: Take and verify a fresh logical backup + isolated restore test immediately before applying `202611300024` to live Supabase.
