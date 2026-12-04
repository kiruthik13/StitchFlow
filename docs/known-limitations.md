# Known Limitations

**Last Verified:** 2026-12-04  
**Source of Truth:** Codebase audit (`app/`, `src/`, `backend/src/`) and [testing-report.md](file:///c:/Users/Kathik/Downloads/StitchFlow-main/docs/testing-report.md).

---

## 1. Active Unresolved Limitations

| ID | Description | Impact | Affected Roles | Severity | Current Workaround | Dependencies | Recommended Resolution | Verification Criteria |
|---|---|---|---|---|---|---|---|---|
| **LIM-01** | **Physical offline SQLite replay untested on Android APK** | Offline queue now uses `expo-sqlite` (`stitchflow_offline_queue.db` in WAL mode) with `AsyncStorage` bridge/fallback (`offlineQueueService.ts`), but physical force-close + airplane-mode replay is pending APK device QA | Operator, Supervisor | **Medium** | Deterministic SQLite WAL table + mutex replay to `POST /sync/production` | Physical Android EAS APK + airplane-mode toggle | Execute physical device offline checklist in [deployment-guide.md](file:///c:/Users/Kathik/Downloads/StitchFlow-main/docs/deployment-guide.md) | Queued events survive force-close & replay to `POST /sync/production` |
| **LIM-02** | **Physical Android & peripheral hardware untested** | Camera/torch low-light scan, USB/BT HID wedge scanner, and ZPL/TSPL thermal printing are unverified on real devices | Operator, QC, Store, Packing, FM | **High** | Verified via TypeScript, Jest, and manual/demo UI flows | Physical Android device, HID scanner, Zebra/TSC printer | Execute physical device checklist in [deployment-guide.md](file:///c:/Users/Kathik/Downloads/StitchFlow-main/docs/deployment-guide.md) | All 4 hardware checklist items pass on preview APK |
| **LIM-03** | **Missing ESLint configuration** | `npm run lint` cannot enforce style/hook lint rules; backend has no `lint` script | Developers | **Low** | `npm run ts-check` enforces strict TypeScript | `.eslintrc` / ESLint flat config | Add root ESLint config and backend lint script | `npm run lint` exits 0 |
| **LIM-04** | **Staged migration `202612030028` awaiting production rollout** | Frontend (`register.tsx`, `reset-password.tsx`, `management/users.tsx`), backend (`AccountRequestsService`, `AuthService`), and isolated PG18 staging E2E (`28/28`) are verified; production Supabase remains at `27/27` until approved | Unauthenticated users, FM, Sup, MD | **Medium** | Live `/auth/register` cleanly returns `503 ERR_APPROVAL_MIGRATION_REQUIRED` and `/health` reports `schema_migration_required` | Explicit approval to apply `202612030028` to production Supabase | Apply `202612030028` via controlled production migration runbook | `GET /health` reports `compatibility.status = "compatible"` in production |
| **LIM-05** | **Post-save job route editing unsupported** | Once a job's production route is saved, stages/assignees cannot be modified | Factory Manager | **Medium** | Cancel/hold draft before route save, or verify route carefully before saving | Route versioning & active bundle guard | Add guarded route amendment endpoint for unstarted steps | Amended route updates pending steps without corrupting completed events |
| **LIM-06** | **Partial transfer loss & carrier API outside scope** | Raw transfer discrepancies require full physical return; dispatch has no live freight carrier API | Store / Dispatch, FM | **Low** | Record full return (`POST /transfers/:id/return`) or manual stock count adjustment | Carrier credentials & partial-loss approval policy | Add partial-loss adjustment workflow & optional carrier webhook | Partial loss updates transit balance with FM approval |
| **LIM-07** | **Orphaned QC photo cleanup on SQL rollback** | If Supabase Storage upload succeeds and the DB transaction fails, the unreferenced file remains in the bucket | QC Inspector (Storage) | **Low** | Retry path is deterministic; periodic bucket sweep | Background cleanup job | Add try/catch storage delete on SQL error or scheduled orphan sweep | Failed DB write removes uploaded Storage object |

---

## 2. Resolved Historical Limitations (Archive)

- **Factory card click crash (`md/factory-[id]`)**: Resolved in `e583aab` by creating canonical `app/(app)/md/factory/[id].tsx` and `app/(app)/md/line/[id].tsx` (old route kept as redirect).
- **FM permission conflicts (`canScan`, `canDispatch`)**: Resolved in `src/core/permissions/index.ts` and `FactoryScopeGuard`.
- **Phase 1–11 backend & screen wiring**: All 7 role dashboards, jobs, bulk CSV/XLSX import, approvals, bundles, cutting, routed stages, QC, packing, raw inventory, manifests, Multi-MD portfolio isolation (`0026`–`0027`), math integrity (`0025`), notifications (`0023`), location deactivation (`0024`), and PDF/OOXML XLSX reports are wired and verified via Jest (`30/30` suites, `188/188` tests).
- **Expo SQLite offline storage**: Installed `expo-sqlite` (`~58.0.18`) and implemented WAL-mode `offlineQueueService.ts` storage with `AsyncStorage` migration bridge.
- **Barcode scanner pipeline (`"Scan failed. Please try again."` blanket failures)**: Hardened on 2026-12-03 by removing the destructive 2.2s camera polling capture loop, preserving `raw` ML Kit GS1 `\x1d` payloads, fixing `itf14` variable-length classification, filtering HID modifier keys (`Shift`/`Alt`/`Control`/`CapsLock`), fixing non-packing carton 403 routing, adding exact-case lookup precedence on `/barcodes/resolve`, and introducing 10-state diagnostics (`scanDiagnostics.ts`) & `withStitchFlowBarcodeDecoder` manifest/gradle hardening. See [barcode-scanner-fix-report.md](file:///c:/Users/Kathik/Downloads/StitchFlow-main/docs/barcode-scanner-fix-report.md).
