# StitchFlow — Consolidated Schema Approval Proposal (Migration 0024 Candidate)

**Status:** PROPOSED — NOT APPLIED TO LIVE DATABASE  
**Baseline:** `202611260001` through `202611260023`

---

## 1. REQ-48 — Multi-Parent Bundle Lineage (Mid-Route Split & Merge)
- **Current Limitation:** `public.bundles` has `CHECK (quantity > 0)` and no `status` or lineage table; mid-route split/merge cannot preserve multi-parent merge provenance without risking quantity inflation.
- **Proposed Schema:**
  - `ALTER TABLE public.bundles ADD COLUMN IF NOT EXISTS status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'split', 'merged'));`
  - `CREATE TABLE public.bundle_lineage (id UUID PRIMARY KEY DEFAULT gen_random_uuid(), parent_bundle_id UUID NOT NULL REFERENCES public.bundles(id), child_bundle_id UUID NOT NULL REFERENCES public.bundles(id), operation TEXT NOT NULL CHECK (operation IN ('split', 'merge')), moved_quantity INTEGER NOT NULL CHECK (moved_quantity > 0), created_by UUID NOT NULL REFERENCES public.profiles(id), created_at TIMESTAMPTZ NOT NULL DEFAULT now(), UNIQUE (parent_bundle_id, child_bundle_id));`
- **Indexes & RLS:** `CREATE INDEX idx_bundle_lineage_parent ON public.bundle_lineage(parent_bundle_id); CREATE INDEX idx_bundle_lineage_child ON public.bundle_lineage(child_bundle_id);` + RLS scoped via `bundles -> jobs -> factories`.
- **Rollback:** `DROP TABLE IF EXISTS public.bundle_lineage; ALTER TABLE public.bundles DROP COLUMN IF EXISTS status;`

## 2. REQ-22 — Dress Style Reference Images
- **Current Limitation:** `public.garment_styles` has no `image_path` column or private Storage bucket.
- **Proposed Schema:** `ALTER TABLE public.garment_styles ADD COLUMN IF NOT EXISTS image_path TEXT, ADD COLUMN IF NOT EXISTS image_updated_at TIMESTAMPTZ;` + private Supabase Storage bucket `stitchflow-style-images` (5 MB max, `image/jpeg`, `image/png`, `image/webp`).
- **Rollback:** `ALTER TABLE public.garment_styles DROP COLUMN IF EXISTS image_path, DROP COLUMN IF EXISTS image_updated_at;`

## 3. REQ-50 — Bundle-Level Fabric Lot Traceability
- **Current Limitation:** `raw_material_transactions` links to `job_id`, not `bundle_id` / `dye_lot_code`.
- **Proposed Schema:** `CREATE TABLE public.bundle_fabric_lots (bundle_id UUID NOT NULL REFERENCES public.bundles(id), material_transaction_id UUID NOT NULL REFERENCES public.raw_material_transactions(id), lot_code TEXT NOT NULL, roll_code TEXT, PRIMARY KEY (bundle_id, material_transaction_id));`
- **Rollback:** `DROP TABLE IF EXISTS public.bundle_fabric_lots;`

## 4. REQ-43, REQ-45 & REQ-49 — Skill Qualifications, Rework Cost Rates & Machine Service Schedules
- **Proposed Tables:**
  - `public.employee_skill_qualifications (id, profile_id, operation_code, skill_level, verified_by, effective_from, review_at)`
  - `public.factory_cost_rates (id, factory_id, hourly_labour_rate, rework_minutes_default, effective_from, approved_by)`
  - `public.machine_service_schedules (id, factory_id, line_id, machine_code, service_interval_days, last_serviced_at, next_service_due_at)`
- **Compatibility:** All existing APIs remain 100% backward-compatible; new tables are strictly additive with `ENABLE ROW LEVEL SECURITY` and `REVOKE ALL FROM anon, authenticated`.
