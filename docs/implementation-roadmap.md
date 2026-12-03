# StitchFlow — Backend Implementation Roadmap

**Status Legend**:
- **Live Verified**: Executed and verified against live infrastructure.
- **Locally Verified**: Compiled and passed automated unit/security tests locally.
- **Implemented**: Code written; awaiting live infrastructure or integration run.
- **Pending**: Scheduled for upcoming phase.
- **Blocked**: Waiting on external credentials or explicit approval.

| Phase | Scope | Status | Verification Evidence |
|---|---|---|---|
| **Phase 0** | Repository audit, integration matrix, schema, API contracts, security model | **Locally Verified** | Audited all `app/` & `src/` modules; documented FM permission conflict |
| **Phase 1** | NestJS foundation, Swagger, Health, Supabase Auth, RBAC, Org/Factory hierarchy, Redis cache/rate-limit, Audit logs, SQL migrations | **Locally Verified** | `nest build` (exit 0), `jest` unit tests pass, frontend `ts-check` (0 errors) |
| **Phase 1.5** | FM permission resolution, SQL RLS hardening, `.env` setup, real frontend Auth integration, Redis live check, Org bootstrap script, Review ZIP | **Live Verified (Redis)** / **Blocked (DB Pooler & Service Role Key)** | Upstash Redis `PING -> PONG` & cache/rate-limit verified; PostgreSQL pooler `DATABASE_URL` (IPv4) & `SUPABASE_SERVICE_ROLE_KEY` required for live DB integration suite |
| **Phase 2** | Master data (`buyers`, `styles`, `lines`, `locations`, `cutting_masters`, `contacts`, `ranks`, `tailor_mappings`, `configurations`), Jobs, Approvals, Bundles, Barcodes, ZPL/TSPL Tag Print, Employee Roster | **Locally Verified** | SQL migrations `0002`, `0004`, `0018`; NestJS endpoints & Jest tests pass |
| **Phase 3** | Universal QR/Barcode resolution, HID & Camera validation, Production events, Cutting entry, Issues, Work assignments | **Locally Verified** | SQL migrations `0005`, `0007`, `0019`; operator screens wired; Jest tests pass |
| **Phase 4** | Independent QC inspections, Inline/Intermediate QC audits, Rework lifecycle, Reinspection, QC release | **Locally Verified** | SQL migrations `0007`, `0012`, `0020`; inspection screens wired; Jest tests pass |
| **Phase 5** | Inventory ledger, Output In/Out & Input In/Out, Cartons, Partial loss recovery, Dispatch & PDF Gate-Pass | **Locally Verified** | SQL migrations `0006`, `0010`, `0013`–`0017`, `0021`; Jest tests pass |
| **Phase 6** | Persisted SAM & Workforce planning, Rework-aware Bottleneck Detection, Calendar Delivery Prediction, What-If Simulation | **Locally Verified** | SQL migration `0022`; planning/MD screens wired; Jest tests pass |
| **Phase 7** | Frontend `Api*Repository` classes, TanStack Query, AsyncStorage durable offline queue + `/sync/production` replay, Supabase Realtime | **Locally Verified** | All 5 `Api*Repository` classes + `OfflineSyncBanner`; `tsc --noEmit` 0 errors |
| **Phase 8** | Full `AppModule` E2E OpenAPI smoke tests, migration runner (`migrate:up`), live E2E checker (`verify:e2e`), deployment guide | **Locally Verified (Code)** / **Pending (Live DB & Device)** | 17 Jest suites pass; live Supabase/Redis & physical Android/printer tests await environment credentials |
| **Phase 9** | Digital Garment Passport, Smart Task Inbox, Production Exception Center, Smart WIP Aging, Shift Handover Intelligence | **Locally Verified** | `workflow-intelligence.service.ts`, 5 Expo Router screens, `phases-9-11-intelligence.spec.ts` |
| **Phase 10** | Employee Skill Matrix, Intelligent Line Balancing, Rework Cost Intelligence, Defect Heatmap, Production Replay | **Locally Verified** | `phase10-intelligence.service.ts`, 5 Expo Router screens, `phases-9-11-intelligence.spec.ts` |
| **Phase 11** | Smart Bundle Split & Merge, Machine Maintenance Intelligence, Fabric Lot Traceability, Smart Carton Optimization, Production Daily Digest | **Locally Verified** | `phase11-optimization.service.ts`, 5 Expo Router screens, `24 suites / 126 tests` pass |

## Remediation Increment (`feat/remediation-full-completion`)

- **Navigation Wiring**: All 14 previously unreachable Phase 9–11 screens wired into role dashboards (`MDDashboard`, `FMDashboard`, `SupervisorDashboard`, `OperatorDashboard`, `QCDashboard`, `StoreDashboard`, `PackingDashboard`), `jobs/[id].tsx`, and `bundles/[id].tsx`.
- **New Features Completed**: Bulk CSV Job Import (`job-import.service.ts`, `app/(app)/jobs/import.tsx`), Dress Style Image View (`app/(app)/masters/style-image.tsx`), Storage Location Deactivation (`PATCH /masters/locations/:id/status`), and True OOXML `.xlsx` Export (`xlsx-builder.ts`, `GET /reports/jobs.xlsx`, `GET /reports/role-export.xlsx`).
- **Workflow & Analytics Upgrades**: WIP Aging stage-entry timestamping (`bundle_stage_events`), Exception Center transitions (`Acknowledge`/`Escalate`/`Resolve`), Shift Handover window filtering, `react-native-svg` Defect Heatmap matrix, and Production Replay Play/Pause scrubber.
- **Schema Governance & Execution**: Consolidated Migration `0024` (`202611300024_enterprise_schema_hardening.sql`) verified in isolated PG18 (`E2E_STEP_1`–`E2E_STEP_9`), backed up + restore-tested, and applied to live Supabase (`24/24` migrations verified via `verify-live-e2e.js`).
- **Offline SQLite & XLSX**: Installed `expo-sqlite` + upgraded `offlineQueueService.ts` with AsyncStorage migration bridge; added OOXML `.xlsx` import (`preview-xlsx` / `commit-xlsx`) and independent ZIP parser check.
- **Verification**: `25 suites, 132 tests` passing (`57.98%` Stmts / `59.98%` Lines), `0` TypeScript errors, isolated PG18 controller E2E passing.

## Subsequent Production Hardening Increments (2026-12-02 – 2026-12-03)

- **Mathematical Integrity Hardening (`202612020025`, Applied Live)**: Inline QC `request_id` idempotency & `defect_occurrences`, consistent 6-decimal micro-base unit precision (`numeric(18,6)` / conversion rules), transfer return validation, and conservation triggers (`mathematical-integrity.spec.ts`).
- **Exclusive Multi-MD Portfolio Ownership (`202612030026`–`202612030027`, Applied Live)**: Single active MD owner per factory, deterministic factory-before-profile transaction locking (`guard_user_assignment_portfolio()`), role transition checks, governance authorization boundaries, and cross-portfolio isolation (`multi-md-isolation.spec.ts`).
- **Approval-First Registration & Password Recovery Backend (`202612030028` Staged)**: Account creation request queue, subordinate approval/rejection workflows, non-enumerable recovery, and security tests (`approval-registration-recovery.spec.ts`; migration staged in `docs/migrations/` and frontend UI scheduled separately).
- **P0 Barcode Scanner Pipeline Hardening (`7a2d82a`)**: Removed destructive 2.2s camera capture polling, preserved ML Kit `raw` GS1 `\x1d` payloads, fixed variable-length ITF reclassification (`ITF` vs `ITF_14`), filtered HID modifier keys (`Shift`/`Alt`/`Control`/`CapsLock`) and double submissions, fixed non-packing carton `403` routing, added 10-state scanner state & 13-code redacted diagnostics (`scanDiagnostics.ts`), added exact-case lookup precedence on `POST /barcodes/resolve`, and verified `TC-22..TC-26` PNG decoding (`30/30` suites, `188/188` tests, `0` frontend `ts-check` errors, `npm run verify:e2e` passing).

## Current local rollout

Phase 1 enrollment, JWT claim checks and current authorization reads are implemented locally. Review and apply the enrollment and scope migration only in an approved environment. Phase 2 includes buyer, style and job foundation endpoints. Approvals, bundles and other masters remain pending. Live authentication, database migration verification, device benchmarking, realtime and offline sync are pending.

Phase 2 now also includes backend endpoints for draft decisions, bundle allocation, barcode identity lookup and audited tag reprint requests. Phase 3 has a local Cutting Entry API for authorized Line Operators and confirmed cutting totals. Other master screens, frontend integration, printer support, store receiving and later stages remain pending.

## Current implementation increment

Cut-stock locations and two-party Output In/Out handovers are implemented through local APIs. The current what-if calculation covers cutting capacity. Existing Job List, Job Detail, Create Job and Approvals screens now use the API in real sessions, including paged refresh, hold/resume, draft creation and decisions. The current authenticated view omits unwired mock QC, stage and packing details. Scanner, store screens, other role dashboards, reports, realtime and offline sync remain unintegrated.

The current increment adds explicit production route setup, whole-bundle stage records, terminal quality and rework, carton packing, Store receipt and separate dispatch approval/execution. Online scanner roles, cut-stock operations and dispatch now use API data on the connected paths. The workflow still requires actual factory routing/employee configuration, database and device verification, remaining specialist screens and production variants. SQLite install was denied in the current workspace. Private Supabase factory Broadcast is implemented locally with foreground polling fallback for two Store views. Live verification remains pending.

The current rollout adds scoped route and variant allocation UI, reconciled job closing, two-party return verification, queue evidence, measurements and private photo evidence, and live Buyer/Style/Location screens. These paths are implemented locally and await isolated database and mobile verification. SQLite offline replay remains blocked by dependency availability in this workspace, and company-specific master fields and later-stage rules still require factory input.

Raw inventory, physical counts, inter-factory transfer, partial stage output, multi-carton shipment manifests, role dashboards and CSV reports are implemented locally. The production replay API is implemented. The phone's durable queue remains blocked because Expo SQLite is unavailable in the local cache and network installation and permission escalation were denied. Live migration, Realtime and mobile devices still require verification.
