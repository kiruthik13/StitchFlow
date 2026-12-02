# StitchFlow — Migration Proposal `202612020025_mathematical_integrity_hardening.sql`

> **Approval Status:** **Approved & Applied to Production (`25/25`, 2026-12-02)** — Promoted to [supabase/migrations/202612020025_mathematical_integrity_hardening.sql](file:///c:/Users/Kathik/Downloads/StitchFlow-main/supabase/migrations/202612020025_mathematical_integrity_hardening.sql) after `pg_dump` backup (`326,176` bytes, `sha256: 194a217ec27be82582147bdae6d4e6bfd2054ef3f5972fb2277631af1e657e49`) and verified via `npm run migrate:up`, `npm run verify:e2e`, and post-migration constraint checks.

## 1. Purpose & Covered Invariants

SQL source: [202612020025_mathematical_integrity_hardening.sql](file:///c:/Users/Kathik/Downloads/StitchFlow-main/docs/migrations/202612020025_mathematical_integrity_hardening.sql)

1. **Unit-safe fabric lot allocation & precision policy** (`stitchflow_internal.convert_to_base_unit_qty` + updated `guard_fabric_lot_allocation()`):
   - Locks parent `raw_material_movements` (`FOR UPDATE OF m`) and `bundles` (`FOR UPDATE OF b`) inside the trigger transaction to serialize concurrent allocations.
   - **Authoritative Two-Tier Precision Contract**: Source quantities (`bundle_fabric_lots.allocated_quantity` stored as `numeric(14,3)`, DTO `@IsNumber({ maxDecimalPlaces: 3 })`, service `assertMaxDecimalPrecision(..., 3)`, and frontend `MAX_FABRIC_SOURCE_DECIMALS = 3`) strictly allow up to `3` decimal places and persist the source quantity + unit verbatim without storing truncated base-unit conversions. All base-unit conversions (`meter * 1000`, `yard * 914.4`, `kilogram * 1000`) evaluate at `6` decimal places (`numeric(20,6)` in SQL, `10^-6` micro-base units in NestJS/React Native), keeping `bundle_fabric_lots.allocated_quantity` at `numeric(14,3)` with zero rounding-related over-allocation.
2. **Non-overlapping factory cost rates**:
   - Acquires `pg_advisory_xact_lock(hashtext('factory_cost_rates:' || NEW.factory_id::text))` inside `guard_factory_cost_rate_overlap()` (native PostgreSQL locking without requiring superuser extension permissions).
3. **Transfer discrepancy quantity conservation & cut-stock rejection cap**:
   - CHECK constraint + trigger ensuring `recovered_quantity + loss_quantity = raw_material_transfers.quantity` when returned, and requiring `loss_reason` when `loss_quantity > 0`.
   - CHECK constraint on `cut_stock_handovers`: `status <> 'rejected' OR received_quantity <= quantity`.
4. **Finalized inventory transaction immutability**:
   - `BEFORE UPDATE OR DELETE` triggers blocking deletes on `raw_material_transfers`, `raw_stock_counts`, `raw_transfer_discrepancies`, `cut_stock_discrepancy_returns` and blocking updates after finalization (`received_at` / `approved_at` / `returned_at`).
5. **Finalized carton dispatch & shipment manifest immutability + child-record protection**:
   - `BEFORE UPDATE OR DELETE` triggers blocking deletes on `carton_dispatch` and `shipment_manifests`, blocking post-dispatch updates, and preventing modification of `approved_at`/`approved_by`/header fields after approval while permitting valid `pending -> approved -> dispatched` transitions.
   - `BEFORE INSERT` trigger `shipment_manifest_cartons_insert_guard` blocking carton additions to an approved or dispatched manifest (complementing existing `shipment_manifest_carton_history` trigger blocking `UPDATE`/`DELETE` on `shipment_manifest_cartons`).
6. **Inline QC request ID, historical backfill & multi-defect DHU readiness**:
   - Adds nullable `request_id uuid` and `defect_occurrences integer`, safely backfills historical `request_id` / `defect_occurrences` from `public.audit_logs` (`WHERE a.id::text = l.entity_id`, deduplicated per `(inspector_id, request_id)`), and enforces `defect_occurrences >= defect_qty AND (defect_qty > 0 OR defect_occurrences = 0)` plus partial unique index `inline_qc_audits_actor_request_uidx`.

## 2. Read-Only Production Preflight Results (2026-12-02)

- `btree_gist`: installed `null` (advisory locking `pg_advisory_xact_lock` used for full compatibility without superuser extension grants).
- `fabric_lots_total`: `2`, `incompatible_fabric_unit_rows`: **`0`**
- `overlapping_cost_rates`: **`0`**
- `invalid_transfer_returns`: **`0`**
- `invalid_rejected_cut_handovers`: **`0`**
- `inline_qc_audits_total`: `4` (`prod_inline_new_cols_present`: `0` — migration not yet applied)
- `dispatched_manifest_cartons`: `1` (pre-existing dispatched manifest child row; protected on apply)
- Leftover temporary staging schemas in production DB: **`0`**

## 3. Isolated Multi-Connection Staging DML & Concurrency Results (2026-12-02)

Executed against an ephemeral isolated PostgreSQL staging schema (`stitchflow_staging_*`, dropped cleanly via `CASCADE` on completion, zero mutation to `public` or `stitchflow_internal`) using three concurrent `pg.Client` connections testing real `INSERT`, `UPDATE`, `DELETE`, `COMMIT`, and `ROLLBACK` transactions:

1. **Staging DDL & Schema Clones**: Cloned all 21 target tables (`LIKE ... INCLUDING DEFAULTS INCLUDING CONSTRAINTS`) and applied `202612020025` cleanly.
2. **Concurrent & Exact 6-Decimal Fabric Allocations**: 2 connections raced `6 yd` allocations against `9144 mm` (`10 yd`); `FOR UPDATE` serialized the race so `1` committed and `1` rejected (`exceeds issued material quantity`). Exact fractional yard allocations `1.123 yd + 3.877 yd = 4572.000000 mm` committed without truncation error; adding `+0.001 yd` failed strictly.
3. **Concurrent Overlapping Cost Rates**: 2 connections raced overlapping effective ranges; advisory lock allowed `1`, rejected the overlapping interval, and permitted a disjoint `2028-01-01..2028-06-30` rate.
4. **Transfer Discrepancy Conservation & Finalized Inventory Immutability**: Pending `raw_material_transfers`, `raw_stock_counts`, and `cut_stock_discrepancy_returns` transitioned cleanly to received/approved, then blocked subsequent `UPDATE`/`DELETE`. Transfer discrepancy return blocked `70 + 20 != 100` and blank `loss_reason`, accepted `70 + 30 = 100`, and locked post-return `UPDATE`/`DELETE`. Rejected cut-stock over-quantity blocked by CHECK.
5. **Dispatch Transitions & Manifest Child Protection**: `shipment_manifests` transitioned cleanly through `pending -> approved -> dispatched`; `carton_dispatch` transitioned through `approved -> dispatched`. Post-approval manifest header edits, post-approval child carton `INSERT`s (`shipment_manifest_cartons_insert_guard`), child `DELETE` (`shipment_manifest_carton_history`), and post-dispatch `UPDATE`/`DELETE` were all rejected.
6. **Concurrent Inline QC Idempotency & Multi-Defect Checks**: 2 connections raced identical `(inspector_id, request_id)` inserts (`1` committed, `1` hit unique constraint `23505`); distinct `request_id` succeeded (`2` rows persisted); invalid `defect_occurrences < defect_qty` and `defect_qty = 0, defect_occurrences = 1` rejected by CHECK.
7. **Repeated QC Reinspection Balance Conservation**: Verified multi-cycle updates (`200 = 180 + 15 + 5` -> `191 + 0 + 9 + 0 = 200`, `released <= passed`) under live table CHECK constraints.
8. **Transaction Rollback & Retry**: Rolled back mid-transaction constraint failure (`0` partial rows committed), then retried cleanly with same `request_id` (`1` row committed).
9. **Non-Destructive Compensating Rollback**: Executed exact rollback SQL below against the populated staging schema; verified original `202611300024` trigger functions restored AND both `inline_qc_audits` rows retained intact with `request_id` (`2/2`) and `defect_occurrences` (`sum = 8`) preserved.
10. **Schema-Faithful Service Lifecycle Integration (`InlineQcService` & `Phase11OptimizationService`)**: Executed compiled backend services against production-cloned staging tables (`LIKE public.*` preserving `audit_logs.entity_id::text`, `inline_qc_audits.id::uuid`, `bundle_fabric_lots.allocated_quantity::numeric(14,3)`) across all 5 phases (`5/5 PASS`): pre-migration submit + `listAudits` + `a.id::text = l.entity_id` retry/conflict -> apply `202612020025` + backfill -> post-migration retry + un-backfilled dual-lookup + concurrent race -> non-destructive rollback (retry `R1` + brand-new submit `R2` without `ON CONFLICT` / `42P10` + concurrent retry `R2`, `4` exact inspections total) -> `numeric(14,3)` vs `numeric(20,6)` fabric allocation boundary & 4dp rejection.

## 4. Zero-Downtime Compatibility & Recovery Plan

- **Forward & Backward Code Compatibility**:
  - `InlineQcService` dynamically inspects `public.inline_qc_audits` columns AND `pg_indexes` (`hasRequestIdUniqueIdx`) inside transactions, performs dual idempotency lookup across `inline_qc_audits.request_id` and `audit_logs` (`ON a.id::text = l.entity_id`), and omits `ON CONFLICT` when `inline_qc_audits_actor_request_uidx` is absent. Therefore, the updated backend operates seamlessly **before** `202612020025` (using `pg_advisory_xact_lock` + `audit_logs` idempotency lookup), **after** `202612020025` (using backfilled native columns + partial unique index + dual lookup fallback), and **after non-destructive rollback** without `42703`, `42883`, or `42P10` errors.
  - Legacy `c4c958c` backend code continues to operate cleanly if `202612020025` is already applied because `request_id` and `defect_occurrences` are nullable additive columns.
- **Zero-Downtime Sequence**:
  1. Deploy updated backend & mobile build (schema-aware, zero downtime pre-migration).
  2. Apply forward-only `202612020025_mathematical_integrity_hardening.sql`.
  3. Verify `/health` + inline QC + fabric allocation + dispatch smoke checks.
  4. If rollback is ever required, apply the **Non-Destructive Compensating Rollback** below (retains `request_id` and `defect_occurrences` columns and all newly collected QC audit records) without requiring an emergency code downgrade first.

## 5. Approval Apply Procedure & Non-Destructive Compensating Rollback

**To Apply (after approval):**
1. Copy `docs/migrations/202612020025_mathematical_integrity_hardening.sql` to `supabase/migrations/202612020025_mathematical_integrity_hardening.sql`.
2. Run `cd backend && npm run build && npm run migrate:up && npm run verify:e2e`.

**Non-Destructive Compensating Rollback (preserves `request_id` & `defect_occurrences` data and restores exact `202611300024` trigger definitions):**
```sql
BEGIN;

-- 1. Drop new idempotency index & check constraint ONLY; preserve request_id and defect_occurrences columns & data
DROP INDEX IF EXISTS public.inline_qc_audits_actor_request_uidx;
ALTER TABLE public.inline_qc_audits
  DROP CONSTRAINT IF EXISTS inline_qc_audits_defect_occurrences_chk;

-- 2. Remove new shipment manifest child-insert & dispatch immutability guards
DROP TRIGGER IF EXISTS shipment_manifest_cartons_insert_guard ON public.shipment_manifest_cartons;
DROP FUNCTION IF EXISTS stitchflow_internal.guard_shipment_manifest_carton_insert();
DROP TRIGGER IF EXISTS shipment_manifests_immutable ON public.shipment_manifests;
DROP TRIGGER IF EXISTS carton_dispatch_immutable ON public.carton_dispatch;
DROP FUNCTION IF EXISTS stitchflow_internal.guard_shipment_manifest_state();
DROP FUNCTION IF EXISTS stitchflow_internal.guard_carton_dispatch_state();

-- 3. Remove finalized inventory immutability & transfer discrepancy triggers/constraints
DROP TRIGGER IF EXISTS cut_stock_discrepancy_returns_immutable ON public.cut_stock_discrepancy_returns;
DROP TRIGGER IF EXISTS raw_stock_counts_immutable ON public.raw_stock_counts;
DROP TRIGGER IF EXISTS raw_material_transfers_immutable ON public.raw_material_transfers;
DROP FUNCTION IF EXISTS stitchflow_internal.guard_cut_stock_return_state();
DROP FUNCTION IF EXISTS stitchflow_internal.guard_raw_stock_count_state();
DROP FUNCTION IF EXISTS stitchflow_internal.guard_raw_material_transfer_state();
DROP TRIGGER IF EXISTS raw_transfer_discrepancy_guard ON public.raw_transfer_discrepancies;
DROP FUNCTION IF EXISTS stitchflow_internal.guard_raw_transfer_discrepancy();
ALTER TABLE public.cut_stock_handovers DROP CONSTRAINT IF EXISTS cut_stock_handovers_rejected_qty_chk;
ALTER TABLE public.raw_transfer_discrepancies DROP CONSTRAINT IF EXISTS raw_transfer_discrepancies_return_complete_chk;

-- 4. Restore exact 202611300024 definitions of guard_fabric_lot_allocation() and guard_factory_cost_rate_overlap()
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

DROP FUNCTION IF EXISTS stitchflow_internal.convert_to_base_unit_qty(numeric, text, text);

COMMIT;
```
