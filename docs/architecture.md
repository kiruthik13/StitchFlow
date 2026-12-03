# StitchFlow Architecture

**Last Verified:** 2026-12-03  
**Source of Truth:** [package.json](file:///c:/Users/Kathik/Downloads/StitchFlow-main/package.json), [app.json](file:///c:/Users/Kathik/Downloads/StitchFlow-main/app.json), [app/](file:///c:/Users/Kathik/Downloads/StitchFlow-main/app), and [src/](file:///c:/Users/Kathik/Downloads/StitchFlow-main/src).

StitchFlow is an Android-first, mobile-only production monitoring and rework-aware bottleneck optimization application designed specifically for garment manufacturing environments.

## 1. High-Level Architectural Principles

- **Mobile-Only Industrial Design**: Built strictly for mobile handheld usage on the factory floor (portrait orientation, minimum 44 × 44 pt touch targets, no desktop grids or sidebars).
- **Separation of Concerns**: Feature-first structure with centralized design system tokens (`src/design-system/tokens/`), typed repositories (`src/services/repositories/`), and Zustand + TanStack Query state management.
- **Dual-Mode Operation**: Supports **Live Mode** (`EXPO_PUBLIC_DEMO_MODE=false`, backed by NestJS + Supabase + Upstash Redis) and **Demo Mode** (`EXPO_PUBLIC_DEMO_MODE=true`, backed by `useDemoStore` and `src/fixtures/`).
- **Multilingual Support (i18n)**: Runtime localization via `react-i18next` across English (`en`), Tamil (`ta`), and Hindi (`hi`).
- **Strict Role-Based Access Control (RBAC)**: Supports 7 distinct factory roles from a single unified codebase with server-enforced guards and client-side permission checks.

---

## 2. Directory Structure

```text
StitchFlow-main/
├── app/                            # Expo Router v3 file-based navigation
│   ├── _layout.tsx                 # Root layout (Theme, Auth, QueryClient, Gestures)
│   ├── index.tsx                   # Auth & startup router redirect
│   ├── (auth)/                     # Authentication & onboarding stack
│   │   ├── _layout.tsx
│   │   ├── language-selection.tsx  # Language selection
│   │   ├── login.tsx               # Live email/password + 7-role demo switcher
│   │   ├── register.tsx            # Roster-matched employee registration
│   │   └── forgot-password.tsx     # Password recovery
│   └── (app)/                      # Authenticated application shell
│       ├── _layout.tsx             # Auth guard
│       ├── (tabs)/                 # Main 5-tab bottom navigator
│       ├── approvals/              # Draft job approval queue
│       ├── bundles/                # Hang-tag detail, reprint, garment passport, split-merge
│       ├── cartons/                # Carton creation & label/seal preview
│       ├── exceptions/             # Production Exception Center
│       ├── inspections/            # Inline, endline, measurement, photo, reinspection, defect heatmap
│       ├── jobs/                   # Job list, create, bulk CSV/XLSX import, detail & route setup
│       ├── management/             # User roster/approvals & tag print queue
│       ├── masters/                # Buyers, styles, style-image, lines, locations, stages
│       ├── md/                     # MD factory/[id] (6-tab), line/[id], bottlenecks, sam-efficiency
│       ├── notifications/          # Notification Center & push preferences
│       ├── operations/             # Cutting, sewing, kaja, ironing, handovers, issues, machine-maintenance, shift-handover
│       ├── packing/                # Store handover, packing history, carton optimization
│       ├── planning/               # SAM, workforce, line-balancing, wip-aging, rework-cost, skills, replay
│       ├── reports/                # Executive Daily Digest report
│       ├── store/                  # GRN, transfers, locations, stock-count, fabric-traceability, dispatch
│       └── tasks/                  # Smart Task Inbox
│
├── src/
│   ├── core/                       # Types (`src/core/types/`), permissions (`src/core/permissions/`)
│   ├── design-system/              # Industrial Royal Blue tokens (`light.ts`, `dark.ts`), shared & dashboard components
│   ├── features/operations/        # `useLiveDashboardData.ts` & modular operational views
│   ├── fixtures/                   # Demo datasets with reconciled QC equations
│   ├── hooks/                      # `useScanInput.ts` & shared React hooks
│   ├── i18n/                       # `locales/{en,ta,hi}/*.json` (9 modular namespaces)
│   ├── roles/                      # 7 role dashboard components
│   ├── services/
│   │   ├── adapters/               # `hidScannerAdapter.ts`
│   │   ├── api/                    # `apiClient.ts`, `useFactoryUpdates.ts`, `useNotificationUpdates.ts`
│   │   ├── barcode/                # `barcodeProcessor.ts`, `cameraFrameDecoder.ts`, `specialized1dDecoder.ts`, `scanDiagnostics.ts`
│   │   ├── offline/                # `offlineQueueService.ts` (`expo-sqlite` WAL DB + `AsyncStorage` migration/fallback)
│   │   ├── printer/                # `thermalPrinterService.ts` (ZPL/TSPL bridge & share)
│   │   └── repositories/           # `bundleRepository`, `inventoryRepository`, `jobRepository`, `masterRepository`, `qcRepository`
│   ├── store/                      # `authStore`, `themeStore`, `languageStore`, `demoStore`, `notificationStore`
│   └── utils/                      # Formatting, CSV/PDF/XLSX export (`exportService.ts`) & barcode utilities
│
├── android-native/                 # `StitchFlowBarcodeModule.kt` ZXing-C++ bridge + ROI crop fallback
├── plugins/                        # `withStitchFlowBarcodeDecoder.js` Expo config plugin
├── backend/                        # NestJS REST API (`/api/v1/`)
├── supabase/migrations/            # 27 applied SQL migrations (`202611260001` – `202612030027`)
├── docs/                           # System, security, audit, and staged migration (`0028`) documentation
├── AGENTS.md                       # Engineering & documentation guidelines
├── eas.json                        # EAS Build profiles (development, preview, production)
├── app.json                        # Expo SDK 58 configuration
└── package.json
```

---

## 3. State Management

- **`useAuthStore`**: Stores active `User`, JWT session, demo mode flag, and role metadata.
- **`useThemeStore`**: Controls `light` vs `dark` themes, applying Industrial Royal Blue tokens and persisting via `AsyncStorage`.
- **`useLanguageStore`**: Manages `i18next` locale (`en`, `ta`, `hi`) with persistent storage.
- **`useDemoStore`**: Maintains reactive in-memory state for demo mode (`EXPO_PUBLIC_DEMO_MODE=true`).

---

## 4. Universal Scanner & Offline Integration

- **Camera & Manual Input ([app/(app)/(tabs)/scan.tsx](file:///c:/Users/Kathik/Downloads/StitchFlow-main/app/(app)/(tabs)/scan.tsx))**: 10-state optical pipeline (`IDLE` -> `SCANNING_ACTIVE` -> `BARCODE_DECODED` -> `RESOLVING_SERVER` -> `RESOLVED_ENTITY` / `BARCODE_UNREGISTERED` / `SCAN_ERROR`), `expo-camera` ML Kit live `raw ?? data` decoding with `autofocus="on"` & `onCameraReady`/`onMountError` readiness guards, manual extended ZXing-C++ (`StitchFlowBarcodeModule.kt`) / grayscale CV (`specialized1dDecoder.ts`) fallback, and structured diagnostics ([scanDiagnostics.ts](file:///c:/Users/Kathik/Downloads/StitchFlow-main/src/services/barcode/scanDiagnostics.ts)).
- **Centralized Barcode & GS1 Processor ([barcodeProcessor.ts](file:///c:/Users/Kathik/Downloads/StitchFlow-main/src/services/barcode/barcodeProcessor.ts))**: Preserves exact case, raw payloads, and leading zeros; distinguishes variable-length `ITF` from 14-digit `ITF_14` on Android; parses GS1 Application Identifiers (`00`, `01`, `10`, `11`, `17`, `21`, `37`); validates Mod-10 check digits; and strips AIM symbology prefixes.
- **HID Keyboard-Wedge Adapter ([hidScannerAdapter.ts](file:///c:/Users/Kathik/Downloads/StitchFlow-main/src/services/adapters/hidScannerAdapter.ts) & [useScanInput.ts](file:///c:/Users/Kathik/Downloads/StitchFlow-main/src/hooks/useScanInput.ts))**: Captures USB OTG / Bluetooth HID scanner input terminated by Enter or Tab, filters multi-character modifier keys (`Shift`, `Alt`, `Control`, `CapsLock`), supports prefix/suffix stripping and duplicate cooldown, and suppresses double-submission with `TextInput.onSubmitEditing`.
- **Offline Queue ([offlineQueueService.ts](file:///c:/Users/Kathik/Downloads/StitchFlow-main/src/services/offline/offlineQueueService.ts))**: Persists queued `cutting` and `stage` events in `expo-sqlite` (`stitchflow_offline_queue.db` in WAL mode) with automatic `AsyncStorage` migration/fallback and mutex-serialized replay to `POST /api/v1/sync/production`.
