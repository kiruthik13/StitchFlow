# StitchFlow — Testing & Verification Report

**Test Execution Date:** 2026-12-08  
**Git Commit:** `7ab252fc6299d761548e474390b8f1726258b37b` (Railway deployment `bd4d54ff-6a5c-448b-b9bf-685e4c45cedb` `SUCCESS`)  
**Environment:** Windows (local workstation), Node.js v22.23.5, Live Supabase PostgreSQL 17 (`29/29` migrations applied; `202612070030` dry-run via `ROLLBACK`), Real Supabase Auth Admin/Anon, TypeScript (frontend), NestJS 10 / Jest 29 (backend)

---

## 1. Latest Automated Checks (2026-12-08)

| Check | Command | Result | Details |
|---|---|---|---|
| **Frontend TypeScript** | `npm run ts-check` (`tsc --noEmit`) | **PASSED** (exit 0) | 0 type errors across `app/` and `src/` |
| **Multilingual Parity Gate** | `npm run i18n:check` (`node scripts/i18n-check.js`) | **PASSED** (exit 0) | Scanned 9 namespaces (`1084` keys × `3` languages: `en`, `ta`, `hi`) and `1804` static `t()` calls across `195` files; 0 missing/orphaned/mismatch |
| **Backend Build** | `cd backend && npm run build` (`nest build`) | **PASSED** (exit 0) | Clean NestJS compilation |
| **Full Backend Test Suite** | `cd backend && npm test -- --runInBand` | **PASSED** (exit 0) | **36/36 suites passed, 240/240 tests passed** (clean exit without `--forceExit`) |
| **Live SQL + Supabase Auth Integration** | `test/live-invite-sql-integration.spec.ts` (included in Jest run) | **PASSED** (6/6) | Verified `MD01`/`MD03` factory isolation, `inviteEmployeeDirectly` + `202612070030` `ROLLBACK` dry-run, NULL-safe request check, `releaseUnlinkedEnrollmentEmail` factory+email guard, Auth & Redis fail-closed `ServiceUnavailableException`, and real Supabase Auth non-destructive closure + `JwtAuthGuard` old-JWT denial |
| **Railway Production Health** | `GET https://stitchflow-backend-production-e577ff0c.up.railway.app/api/v1/health` | **PASSED** (`200 OK`) | `status: "ok"`, `database: "up"`, `redis: "up"`, `appliedMigrations: 30`, `latestMigration: "202612070030_proposed_account_lifecycle_and_recovery.sql"` |

---

## 2. Historical Automated Checks (2026-12-04)

| Check | Command | Result | Details |
|---|---|---|---|
| **Frontend TypeScript** | `npm run ts-check` (`tsc --noEmit`) | **PASSED** (exit 0) | 0 type errors across `app/` and `src/` |
| **Backend Build** | `cd backend && npm run build` (`nest build`) | **PASSED** (exit 0) | Clean NestJS compilation |
| **Backend Unit & Security Suites** | `cd backend && npm test -- --runInBand` | **PASSED** (exit 0) | **31/31 suites passed, 197/197 tests passed** (includes `wave1-audit-regressions.spec.ts` + `barcode-pipeline-hardening.spec.ts` + `multi-md-isolation.spec.ts` + `approval-registration-recovery.spec.ts`) |
| **Isolated PostgreSQL 18.7 Staging E2E** | `28/28` migrations + `essential-seed.sql` + `pg18_e2e_verify.js` | **PASSED** (exit 0) | Real PG18 triggers, RLS/revocation (`42501`), Multi-MD portfolio isolation & transfer, `0028` registration/approval/retry/rejection/password-setup, barcode resolution & `409` ambiguity, cutting/cut-stock/stage/QC/rework/release/pack/dispatch/close, and Hamilton bundle split/merge |
| **Live Infrastructure Verification** | `cd backend && npm run verify:e2e` | **PASSED** (exit 0) | PostgreSQL OK (`27` migrations verified), Redis OK (`PING -> PONG`), Supabase Auth Admin OK |

### Executed Backend Jest Suites (17 Suites / 79 Tests)
1. `test/phase1-security.spec.ts` — Auth guards, RBAC, `FactoryScopeGuard`
2. `test/e2e-app-smoke.spec.ts` — Full `AppModule` OpenAPI route smoke check
3. `test/phase2-completion.spec.ts` — Draft approvals, bundles, barcodes, tag reprints
4. `test/quality-evidence.spec.ts` — POM measurements & private photo evidence
5. `test/phase3-completion.spec.ts` — Production issues & work assignments
6. `test/stock-shipment-report.spec.ts` — Raw stock, shipments, reports
7. `test/cutting-output.spec.ts` — Idempotent cutting output bounds
8. `test/job-closing-and-recovery.spec.ts` — Job close reconciliation & discrepancy returns
9. `test/phase4-completion.spec.ts` — Inline QC audits & quality queues
10. `test/phase5-completion.spec.ts` — Partial loss & gate-pass flows
11. `test/phase6-completion.spec.ts` — SAM, workforce, bottlenecks, delivery prediction
12. `test/cutting-scenario.spec.ts` — What-if cutting capacity simulation
13. `test/cut-stock.spec.ts` — Cut-stock Output In/Out handovers
14. `test/jobs.spec.ts` — Job creation, status transitions, factory scope
15. `test/routed-workflow.spec.ts` — Route setup, stage completion, QC, packing, dispatch
16. `test/employee-enrollment.spec.ts` — Pre-enrolled roster registration & approval
17. `test/document-export.spec.ts` — CSV/PDF/XLS export & formula escaping

### Executed New Scanner Hardening Suite
18. `test/barcode-pipeline-hardening.spec.ts` — Variable-length `itf14` -> `ITF` classification, GS1 `\x1d` & exact-case/leading-zero preservation, multiline 2D payloads, HID prefix/suffix stripping & cooldown reset, 13-code diagnostics & redacted ring buffer, missing native module fallback (`DECODER_UNAVAILABLE`), real PNG `TC-22..TC-26` pixel decoding via `pngjs`, and backend exact-case `resolveUniversalBarcode` scope checks.

> **Test Scope Note**: Backend Jest suites use mocked database/Supabase/Redis dependencies to verify business rules, authorization, quantity bounds, and error codes deterministically without mutating live production data.

---

### Executed Real Image Decoding Results (`bwip-js` Independent PNG Fixtures)
| Fixture | Symbology | Expected | Actual | Decoder | Exact Match | Latency |
|---|---|---|---|---|---|---|
| `TC-22_code11.png` | Code-11 | `12` | `12` (`checksumValid: true`) | `stitchflow-1d-cv` | Yes | `1.44 ms` |
| `TC-23_msi.png` | MSI / MSI Plessey | `12` | `12` (`checksumValid: true`) | `stitchflow-1d-cv` | Yes | `0.92 ms` |
| `TC-24_pharmacode.png` | Pharmacode 1-Track | `12` | `12` | `stitchflow-1d-cv` | Yes | `0.42 ms` |
| `TC-25_pharmacode2.png` | Pharmacode 2-Track | `32` | `32` | `stitchflow-1d-cv` | Yes | `1.56 ms` |
| `TC-26_industrial2of5.png` | Industrial 2 of 5 | `12` | `12` | `stitchflow-1d-cv` | Yes | `0.67 ms` |
| `TC-01_code128.png` | Code-128 (false-positive check) | `null` (rejected) | `decoded: false` | `stitchflow-1d-cv` | Yes | `1.11 ms` |

## 2. Earlier Live API Verification (Commit `e583aab`)

- **Multi-Factory E2E API Checks**: **6/6 checks passed** against the backend (MD factory list, two factory hierarchies, line detail, FM cross-factory 403 block, malformed UUID 400 rejection).

---

## 3. Unexecuted & Pending Verification

| Test / Check | Status | Reason |
|---|---|---|
| **ESLint (`npm run lint`)** | **NOT EXECUTED** | No ESLint configuration file in root; no `lint` script in `backend/package.json`. |
| **Physical Android APK Device Test (4/6/8/12 GB RAM)** | **NOT EXECUTED** | Requires physical Android devices (4 GB min benchmark) to measure ARM64 APK size (`< 50 MB` target), runtime RAM (`< 250 MB` target), cold startup (`< 3s` target), and scroll FPS. |
| **Camera & Torch Barcode Scan** | **NOT EXECUTED** | Requires physical device camera + printed QR/Code-128 tags. |
| **USB/Bluetooth HID Wedge Scanner** | **NOT EXECUTED** | Requires physical HID scanner hardware with `\r`/`\n` suffix. |
| **Thermal Tag Printer (ZPL/TSPL)** | **NOT EXECUTED** | Requires physical Zebra/TSC printer or Print Bridge / RawBT target. |
| **Offline Airplane-Mode Replay (Device)** | **NOT EXECUTED** | Requires physical device offline toggle + `AsyncStorage` queue replay test. |
