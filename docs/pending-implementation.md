# StitchFlow — Pending Implementation Register

**Last Verified:** 2026-12-08  
**Source of Truth:** Cross-check of all `docs/` files against `app/`, `src/`, `backend/src/`, `supabase/migrations/`, and `package.json`.

---

## 1. Mandatory Production-Readiness Items

| ID | Feature / Task | Priority | Business Impact | Technical Dependencies | Affected Roles | Existing Partial Implementation | Recommended Approach | Acceptance Criteria |
|---|---|---|---|---|---|---|---|---|
| **PEND-01** | **Physical Android APK Device & Hardware Verification** | **P0 (Mandatory)** | Camera scanning (ML Kit + ZXing-C++ MicroQR/DataBar + Tier 3 `CODE_11`), HID scanners, thermal printing, and SQLite airplane-mode replay are untested on physical floor devices | EAS `preview-test-arm64` APK, Android device, USB/BT HID scanner, Zebra/TSC thermal printer | Operator, QC, Store, Packing, FM | `scan.tsx`, `scanHistoryStore.ts`, `scanDiagnostics.ts`, `StitchFlowBarcodeModule.kt`, `hidScannerAdapter.ts`, `thermalPrinterService.ts`, `offlineQueueService.ts`, `camera-lifecycle-regression.spec.ts` | Build manual EAS APK and execute Physical Device Checklist in [deployment-guide.md](file:///c:/Users/Kathik/Downloads/StitchFlow-main/docs/deployment-guide.md) | Camera/torch, HID `\r`/`\n`, thermal tag print, and airplane-mode sync all pass on Android |
| **PEND-02** | **Controlled Production Rollout of Migration `202612070030`** | **P1 (High)** | Enables `CANCELLED`/`CLOSED` terminal lifecycle states and releases closed-account emails in `uq_acr_active_org_employee` & `uq_acr_active_email`; `ROLLBACK` dry-run verified on live PostgreSQL 17 | Explicit approval to apply `202612070030_proposed_account_lifecycle_and_recovery.sql` | MD, FM, closed employees | Staged SQL + backend `SAVEPOINT sp_close_acr` transition already implemented (`7ab252f`) | Apply `202612070030` via controlled production rollout runbook | `closeEmployeeAccount` transitions non-terminal requests to `CLOSED` and returns `emailReleasedForReuse: true` |
| **PEND-02B** | **Authorized `MD01` Cancellation of `EMP-1346`** | **P1 (High)** | Releases `kiruthikchidambaram04@gmail.com` from obsolete `PENDING_APPROVAL` request `1ea9116c-7e35-432e-9e42-d271343a7c57` (`FAC-TPR-1`) for `EMP-1044` under `MD03` | `MD01` (`md@stitchflow.dev`) Bearer token / session | Pre-checks verified; `releaseUnlinkedEnrollmentEmail` factory+email guard deployed (`bd4d54ff`) | `MD01` executes `POST /api/v1/users/registration-requests/1ea9116c-7e35-432e-9e42-d271343a7c57/cancel` | `EMP-1346` archived (`EXPIRED`), roster email archived, `EMP-1044` eligible under `MD03` |

---

## 2. Optional / Post-Launch Enhancements

| ID | Feature / Task | Priority | Business Impact | Technical Dependencies | Affected Roles | Existing Partial Implementation | Recommended Approach | Acceptance Criteria |
|---|---|---|---|---|---|---|---|---|
| **PEND-03** | **ESLint Configuration & Backend Lint Script** | **P2** | Automated lint enforcement in CI | ESLint v8/v9 flat config, `@typescript-eslint` | Developers | `package.json` has `"lint": "eslint . --ext .ts,.tsx"` without config | Add `.eslintrc.cjs` / `eslint.config.js` and `backend/package.json` lint script | `npm run lint` passes with 0 errors |
| **PEND-04** | **Physical Offline SQLite Replay QA** | **P2** | Confirm WAL-mode `expo-sqlite` queue survives process kill & airplane mode on real device | EAS Android APK | Operator, Sup | `expo-sqlite` + AsyncStorage migration bridge already implemented in `offlineQueueService.ts` | Test force-close + airplane mode in manual APK QA | Queued events replay cleanly to `POST /sync/production` |
| **PEND-05** | **Post-Save Job Route Editing** | **P2** | Allow route adjustments after initial save if steps haven't started | Route versioning + active bundle event guard | FM | `POST /jobs/:id/route` saves once per job | Add guarded `PATCH /jobs/:id/route` for unstarted steps | Unstarted steps update cleanly; completed steps remain immutable |
| **PEND-06** | **Partial Transfer Loss Recovery** | **P3** | Handle partial transit shrinkage without manual stock count | Transfer discrepancy policy + FM approval | Store, FM | Full return via `POST /inventory/raw/transfers/:id/return` | Add partial-loss write-off endpoint requiring FM approval | Transit balance reconciles with audited loss record |
| **PEND-07** | **External Freight Carrier Integration** | **P3** | Automated AWB / tracking sync with logistics carriers | Carrier API credentials & webhook | Store, MD | Manifest + gate-pass PDF (`shipments.ts`) | Add optional carrier adapter behind dispatch execution | Tracking number & carrier status synced to manifest |
| **PEND-08** | **Orphaned QC Photo Storage Cleanup** | **P3** | Prevent unreferenced files in `stitchflow-qc-evidence` bucket on DB rollback | Supabase Storage admin delete | QC (Infra) | `quality-evidence.ts` uploads photo before SQL insert | Wrap SQL transaction failure in `catch` to delete uploaded object | Failed DB insert leaves 0 orphaned Storage objects |
