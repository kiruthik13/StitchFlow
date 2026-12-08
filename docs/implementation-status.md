# Implementation Status

**Last Verified:** 2026-12-08  
**Build:** 1.0.0 (Expo SDK 58 + NestJS 10)  
**Latest Verified Audit Baseline:** Full-Stack Lifecycle, Localization & Multi-MD Hardening (`29/29` live production DB migrations applied through `202612070029`; staged migration `202612070030` dry-run verified inside `ROLLBACK` on live PostgreSQL 17, awaiting rollout approval; `36/36` backend Jest suites / `240/240` tests + `npm run ts-check` + `npm run i18n:check` (`1084` keys × `3` languages) + `cd backend && npm run build`)

---

## Status Classification Legend
- **IMPLEMENTED AND VERIFIED** — Implemented in source code and verified via automated tests or live API checks.
- **IMPLEMENTED BUT NOT VERIFIED** — Implemented in source code; awaiting live DB/deployed verification or physical hardware test.
- **PARTIALLY IMPLEMENTED** — Core path exists, but specific sub-features or edge cases remain open.
- **NOT IMPLEMENTED** — Not built in the current codebase.
- **BLOCKED** — Blocked by external dependencies, hardware, or environment constraints.

---

## 1. Platform Summary

| Area | Status | Evidence & Notes |
|---|---|---|
| **Frontend Mobile App** | **IMPLEMENTED AND VERIFIED** | Expo SDK 58, Expo Router v3, TypeScript (`npm run ts-check` → 0 errors). Portrait industrial UI with Light/Dark Industrial Royal Blue tokens. |
| **Backend REST API** | **IMPLEMENTED AND VERIFIED** | NestJS 10 (`/api/v1/`), `nest build` → 0 errors, `36/36` Jest suites (`240/240` tests) including live PostgreSQL + real Supabase Auth integration (`live-invite-sql-integration.spec.ts`), `POST /users/invite`, `GET /users/reregistration-eligibility`, `POST /users/registration-requests/:id/{cancel,revoke}`, non-destructive `POST /users/:id/close` (fail-closed Auth & Redis invalidation + `JwtAuthGuard` old-JWT denial), `POST /auth/complete-password-setup`, and `/health` schema compatibility check. |
| **Notification & Push System** | **IMPLEMENTED BUT NOT VERIFIED (Device Push)** | Transactional outbox (`0023`), factory-scoped `RecipientResolverService` (including multi-MD factory isolation), `/notifications/*` API, Notification Center UI, Realtime inbox, and `expo-notifications` Android channels/FCM token registration. Physical Android push delivery pending EAS build + device test. |
| **Database Migrations** | **IMPLEMENTED AND VERIFIED (29/29 Applied)** | 29 SQL migrations (`202611260001`–`202612070029`) are applied on live Supabase (`GET /api/v1/health` reports `compatible`, `29` applied migrations, including `202612030028` approval-first registration and `202612070029` MD/FM approval restriction). Proposed migration `202612070030_proposed_account_lifecycle_and_recovery.sql` is staged and verified via `ROLLBACK` dry-run, awaiting rollout approval. |
| **Seven Role Dashboards** | **IMPLEMENTED AND VERIFIED** | `MDDashboard`, `FMDashboard`, `SupervisorDashboard`, `OperatorDashboard`, `QCDashboard`, `StoreDashboard`, `PackingDashboard` redesigned using `src/design-system/components/dashboard/` and `useLiveDashboardData.ts`. |
| **Multi-Factory Hierarchy** | **IMPLEMENTED AND VERIFIED** | Canonical `app/(app)/md/factory/[id].tsx` (6-tab drilldown), `app/(app)/md/line/[id].tsx`, `GET /factories`, `GET /factories/:id/hierarchy`, `GET /factories/:id/lines/:lineId`, plus independent dual-MD portfolios (`EMP-MD01` on `FAC-TPR-1`, `EMP-MD03` on `FAC-BLR-2`). |
| **Security & RBAC** | **IMPLEMENTED AND VERIFIED** | `JwtAuthGuard`, `PermissionsGuard` (`CAN_MANAGE_USERS` MD/FM restriction per `202612070029`), `FactoryScopeGuard`, hardened non-enumerable `forgot-password`, approval-first `account_creation_requests`, unified `evaluateIdentityConflict()` (NULL-safe request + `employee_enrollment` + `auth.users` checks), immutable `audit_logs`, private QC photo bucket. |
| **Offline Queue** | **IMPLEMENTED AND VERIFIED (Unit/Code)** | `expo-sqlite` primary queue + `AsyncStorage` fallback + concurrent replay mutex (`offlineQueueService.ts`) + topological `POST /sync/production` replay. Physical airplane-mode device test pending manual APK build. |
| **Hardware Integrations** | **IMPLEMENTED AND HARDENED (Device Test Pending)** | Camera (`expo-camera` ML Kit live optical scanner + ZXing-C++ / `StitchFlowBarcodeModule` native extended fallback + Tier 3 `stitchflow-1d-cv`), memoized `useScanInput.resetBuffer` & focus/`AppState` lifecycle isolation (`camera-lifecycle-regression.spec.ts`), persistent `AsyncStorage` Scan History (`scanHistoryStore.ts` with non-duplicating history tap & multi-select clear), HID keyboard-wedge (`hidScannerAdapter.ts` + `useScanInput.ts`), 10-state diagnostics (`scanDiagnostics.ts`), and ZPL/TSPL thermal print (`thermalPrinterService.ts`) verified via TypeScript, Jest, and real PNG fixtures; physical Android APK & HID hardware verification pending manual EAS build. See [barcode-scanner-fix-report.md](file:///c:/Users/Kathik/Downloads/StitchFlow-main/docs/barcode-scanner-fix-report.md). |
| **Localization (i18n)** | **IMPLEMENTED AND VERIFIED** | `react-i18next` across 9 namespaces (`1084` keys × `3` languages: `en`, `ta`, `hi`), `npm run i18n:check` (`1804` static `t()` calls across `195` files, 0 missing/orphaned/mismatch), localized backend error/report/PDF pipelines (`multilingual-localization.spec.ts`). |
| **Deployment Config** | **IMPLEMENTED AND VERIFIED** | `eas.json` (`preview` APK, `production` AAB pointing to Railway URL with `EXPO_PUBLIC_DEMO_MODE=false`); Railway auto-deploys from `main`. |

---

## 2. Design System & Shared Components

- **Tokens**: `light.ts` (`#4469B1` brand, `#F4F6F9` bg) and `dark.ts` (`#87A5E0` brand, `#10151E` bg), `typography.ts`, `spacing.ts`, `radii.ts`, `motion.ts`, `shadows.ts`.
- **Core UI Components**: 30+ components in `src/design-system/components/` (`AppButton`, `AppCard`, `AppHeader`, `AppInput`, `AppText`, `StatusBadge`, `GarmentTicketCard`, `JobTicketCard`, `QuantityStepper`, `BarcodeResultCard`, `ConfirmSheet`, etc.).
- **Dashboard Components**: `DashboardCards.tsx`, `DashboardCharts.tsx`, `DashboardHeader.tsx`.

---

## 3. Role-Based Modules

| Role | Dashboard | Work & Operations | Verification Status |
|---|---|---|---|
| **Managing Director** | `MDDashboard` | `md/factory/[id]`, `md/line/[id]`, `md/bottlenecks`, `md/sam-efficiency`, `reports` | **IMPLEMENTED AND VERIFIED** (TS + Factory E2E API) |
| **Factory Manager** | `FMDashboard` | `jobs/*`, `approvals`, `masters`, `management/users`, `management/tags`, `planning/*` | **IMPLEMENTED AND VERIFIED** (TS + Jest + FactoryScope 403 check) |
| **Supervisor** | `SupervisorDashboard` | `operations/work-assignment`, `tailor-mapping`, `sam-monitor`, `cutting-entry` | **IMPLEMENTED AND VERIFIED** (TS + Jest) |
| **Operator** | `OperatorDashboard` | `(tabs)/scan`, `bundles/[id]`, `operations/cutting-entry`, `sewing-entry`, `kaja-entry`, `ironing-entry`, `report-issue` | **IMPLEMENTED BUT NOT VERIFIED** (Physical scanner/device pending) |
| **QC Inspector** | `QCDashboard` | `inspections/[id]`, `inline`, `endline`, `measurement`, `photo-evidence`, `reinspection`, `BundleEvidencePanel` | **IMPLEMENTED AND VERIFIED** (TS + Jest QC equation & evidence checks; per-capture UUID `requestId` & real `ApiError` surfacing) |
| **Store / Dispatch** | `StoreDashboard` | `store/goods-receipt`, `inter-factory-transfer`, `locations`, `stock-count`, `dispatch`, `operations/input-*`, `output-*` | **IMPLEMENTED AND VERIFIED** (TS + Jest; `CutStockView` available cut-stock bundle picker + Camera Scan + `ApiError` surfacing; `StockMovementView` cut-stock flow alignment) |
| **Workflow Intelligence** | `tasks/inbox`, `operations/shift-handover` | Smart Task Inbox, Shift Handover | **IMPLEMENTED AND VERIFIED** (TS + Jest; `eligibleSince` prev-step timing, `lastAcknowledged` audit lookup, remarks, error feedback, DB seed `seed-workflow-demo.ts`) |
| **Packing Staff** | `PackingDashboard` | `cartons/create`, `cartons/[id]`, `packing/handover`, `packing/history`, `bundles/[id]` | **IMPLEMENTED AND VERIFIED** (TS + Jest) |

---

## 4. Remaining Blockers

- **Staged Production Migration `202612070030` Rollout Pending**: Proposed migration [202612070030_proposed_account_lifecycle_and_recovery.sql](file:///c:/Users/Kathik/Downloads/StitchFlow-main/supabase/migrations/202612070030_proposed_account_lifecycle_and_recovery.sql) adds `'CANCELLED'` and `'CLOSED'` terminal states to `account_creation_requests` and narrows `uq_acr_active_org_employee` / `uq_acr_active_email` so closed/revoked active accounts release their email for re-registration. Verified in `ROLLBACK` dry-run against live PostgreSQL; awaiting explicit rollout approval (production currently holds `29/29` migrations through `202612070029`).
- **Pending `MD01` Authorization for `EMP-1346` Cancellation**: Pre-checks verified (`1ea9116c-7e35-432e-9e42-d271343a7c57` is `PENDING_APPROVAL` under `FAC-TPR-1` with no Auth/profile link); awaiting `MD01` (`md@stitchflow.dev`) authenticated execution of `POST /api/v1/users/registration-requests/1ea9116c-7e35-432e-9e42-d271343a7c57/cancel` to release `kiruthikchidambaram04@gmail.com` for `EMP-1044` under `MD03`.
- **Mathematical Audit & Registry**: See [MATHEMATICAL_INTEGRITY_AUDIT.md](file:///c:/Users/Kathik/Downloads/StitchFlow-main/docs/MATHEMATICAL_INTEGRITY_AUDIT.md) and proposed migration [202612020025_MIGRATION_PROPOSAL.md](file:///c:/Users/Kathik/Downloads/StitchFlow-main/docs/migrations/202612020025_MIGRATION_PROPOSAL.md).
- **Physical Android Device & Hardware Testing**: Camera/torch scan, USB/Bluetooth HID scanner, ZPL/TSPL thermal printer, and offline airplane-mode replay have not been verified on physical hardware.
2. **Expo SQLite Offline Queue**: `expo-sqlite` is not installed; `AsyncStorage` is the active fallback.
3. **ESLint Tooling**: Root `npm run lint` has no ESLint config file; backend has no lint script.
4. **Minor Functional Gaps**: Storage location deactivation toggle, post-save job route editing, partial transfer loss recovery, and automated cleanup of orphaned QC photos on SQL rollback. See [pending-implementation.md](file:///c:/Users/Kathik/Downloads/StitchFlow-main/docs/pending-implementation.md).
