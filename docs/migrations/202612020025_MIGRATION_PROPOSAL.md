# StitchFlow — Migration Proposal `202612020025_mathematical_integrity_hardening.sql`

> **Approval Status:** Proposed & staging-tested inside rolled-back PostgreSQL transaction. **NOT yet applied to production** (`supabase/migrations/` intentionally untouched pending explicit sign-off).

## 1. Purpose & Covered Invariants

SQL source: [202612020025_mathematical_integrity_hardening.sql](file:///c:/Users/Kathik/Downloads/StitchFlow-main/docs/migrations/202612020025_mathematical_integrity_hardening.sql)

1. **Unit-safe fabric lot allocation & row locking** (`stitchflow_internal.convert_to_base_unit_qty` + updated `guard_fabric_lot_allocation()`):
   - Locks parent `raw_material_movements` (`FOR UPDATE OF m`) and `bundles` (`FOR UPDATE OF b`) inside the trigger transaction to serialize concurrent allocations.
   - Enforces physical dimension compatibility (`piece`, `millimeter|meter|yard`, `gram|kilogram`) and converts allocated quantities (`meter * 1000`, `yard * 914.4`, `kilogram * 1000`) before checking `SUM(allocated) <= movement.quantity`.
2. **Non-overlapping factory cost rates**:
   - Acquires `pg_advisory_xact_lock(hashtext('factory_cost_rates:' || NEW.factory_id::text))` inside `guard_factory_cost_rate_overlap()` (native PostgreSQL locking without requiring superuser extension permissions).
3. **Transfer discrepancy quantity conservation & cut-stock rejection cap**:
   - CHECK constraint + trigger ensuring `recovered_quantity + loss_quantity = raw_material_transfers.quantity` when returned, and requiring `loss_reason` when `loss_quantity > 0`.
   - CHECK constraint on `cut_stock_handovers`: `status <> 'rejected' OR received_quantity <= quantity`.
4. **Finalized inventory transaction immutability**:
   - `BEFORE UPDATE OR DELETE` triggers blocking deletes on `raw_material_transfers`, `raw_stock_counts`, `raw_transfer_discrepancies`, `cut_stock_discrepancy_returns` and blocking updates after finalization (`received_at` / `approved_at` / `returned_at`).
5. **Finalized carton dispatch & shipment manifest immutability**:
   - `BEFORE UPDATE OR DELETE` triggers blocking deletes on `carton_dispatch` and `shipment_manifests`, blocking post-dispatch updates, and preventing modification of `approved_at`/`approved_by` after approval.
6. **Inline QC request ID & multi-defect DHU readiness**:
   - Adds nullable `request_id uuid` + partial unique index `(inspector_id, request_id) WHERE request_id IS NOT NULL` on `inline_qc_audits`.
   - Adds nullable `defect_occurrences integer CHECK (defect_occurrences IS NULL OR defect_occurrences >= defect_qty)`.

## 2. Read-Only Production Preflight Results (2026-12-02)

- `btree_gist`: installed `null` (default `1.7` available, hence advisory locking chosen for compatibility).
- `fabric_lots_total`: `2`, `incompatible_fabric_unit_rows`: **`0`**
- `overlapping_cost_rates`: **`0`**
- `invalid_transfer_returns`: **`0`**
- `inline_qc_audits_total`: `4`
- `invalid_rejected_cut_handovers`: **`0`**

## 3. Compatibility & Staging Verification Results

- **API / App Backward Compatibility**: `request_id` and `defect_occurrences` on `inline_qc_audits` are additive nullable columns; all triggers match existing NestJS service workflows (`2cd53dd`).
- **PostgreSQL Transactional Staging Verification** (executed inside `BEGIN; ... ROLLBACK;` on live PostgreSQL instance):
  - Migration DDL executed cleanly (`0` errors).
  - Unit conversions verified: `2.5 meter -> 2500.000 mm`, `10 yard -> 9144.000 mm`, `3.5 kilogram -> 3500.000 g`.
  - Incompatible `kilogram -> millimeter` rejected by `convert_to_base_unit_qty`.
  - `defect_occurrences < defect_qty` rejected by `inline_qc_audits_defect_occurrences_chk`.
  - Transaction rolled back cleanly leaving production untouched.

## 4. Approval Apply Procedure & Rollback Strategy

**To Apply (after approval):**
1. Copy `docs/migrations/202612020025_mathematical_integrity_hardening.sql` to `supabase/migrations/202612020025_mathematical_integrity_hardening.sql`.
2. Run `cd backend && npm run build && npm run migrate:up && npm run verify:e2e`.

**Rollback Strategy (forward-only compensating down script if ever needed):**
```sql
BEGIN;
DROP INDEX IF EXISTS public.inline_qc_audits_actor_request_uidx;
ALTER TABLE public.inline_qc_audits
  DROP CONSTRAINT IF EXISTS inline_qc_audits_defect_occurrences_chk,
  DROP COLUMN IF EXISTS defect_occurrences,
  DROP COLUMN IF EXISTS request_id;
DROP TRIGGER IF EXISTS shipment_manifests_immutable ON public.shipment_manifests;
DROP TRIGGER IF EXISTS carton_dispatch_immutable ON public.carton_dispatch;
DROP FUNCTION IF EXISTS stitchflow_internal.guard_finalized_dispatch_state();
DROP TRIGGER IF EXISTS cut_stock_discrepancy_returns_immutable ON public.cut_stock_discrepancy_returns;
DROP TRIGGER IF EXISTS raw_stock_counts_immutable ON public.raw_stock_counts;
DROP TRIGGER IF EXISTS raw_material_transfers_immutable ON public.raw_material_transfers;
DROP FUNCTION IF EXISTS stitchflow_internal.guard_finalized_inventory_state();
DROP TRIGGER IF EXISTS raw_transfer_discrepancy_guard ON public.raw_transfer_discrepancies;
DROP FUNCTION IF EXISTS stitchflow_internal.guard_raw_transfer_discrepancy();
ALTER TABLE public.cut_stock_handovers DROP CONSTRAINT IF EXISTS cut_stock_handovers_rejected_qty_chk;
ALTER TABLE public.raw_transfer_discrepancies DROP CONSTRAINT IF EXISTS raw_transfer_discrepancies_return_complete_chk;
COMMIT;
```
