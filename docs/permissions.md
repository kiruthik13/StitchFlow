# Role-Based Permissions Matrix

**Last Verified:** 2026-12-03  
**Source of Truth:** [src/core/permissions/index.ts](file:///c:/Users/Kathik/Downloads/StitchFlow-main/src/core/permissions/index.ts) and backend `@RequirePermissions()` / `FactoryScopeGuard` guards.

StitchFlow enforces strict operational separation between management, production, quality, warehouse, and packing staff, plus strict per-factory portfolio isolation across multiple Managing Directors.

| Permission Key (Frontend / Backend) | MD | Factory Manager | Supervisor | Operator | QC Inspector | Store / Dispatch | Packing Staff |
| :--- | :---: | :---: | :---: | :---: | :---: | :---: | :---: |
| **`canLookupBarcode` / `CAN_LOOKUP_BARCODE`** | ❌ | ✅ | ✅ | ✅ | ✅ | ✅ | ✅ |
| **`canScan` / `CAN_SCAN_PRODUCTION`** | ❌ | ❌ | ✅ | ✅ | ✅ | ✅ | ✅ |
| **`canViewMD` (Assigned Factories Only)** | ✅ | ❌ | ❌ | ❌ | ❌ | ❌ | ❌ |
| **`canCreateJob` / `canEditJob` / `CAN_MANAGE_JOBS`** | ❌ | ✅ | ❌ | ❌ | ❌ | ❌ | ❌ |
| **`canCloseJob` / `CAN_CLOSE_JOB`** | ❌ | ✅ | ❌ | ❌ | ❌ | ❌ | ❌ |
| **`canManageUsers` / `CAN_MANAGE_USERS`** | ✅ | ✅ | ❌ | ❌ | ❌ | ❌ | ❌ |
| **`canManageMasters` / `CAN_MANAGE_MASTERS`** | ❌ | ✅ | ❌ | ❌ | ❌ | ❌ | ❌ |
| **`canApproveRework`** | ❌ | ✅ | ✅ | ❌ | ❌ | ❌ | ❌ |
| **`canDoQC` / `CAN_PERFORM_QC`** | ❌ | ❌ | ❌ | ❌ | ✅ | ❌ | ❌ |
| **`canReleasePieces` / `CAN_RELEASE_QC`** | ❌ | ❌ | ❌ | ❌ | ✅ | ❌ | ❌ |
| **`canManageInventory` / `CAN_MANAGE_INVENTORY`** | ❌ | ✅ | ❌ | ❌ | ❌ | ✅ | ❌ |
| **`canMonitorDispatch` / `CAN_MONITOR_DISPATCH`** | ✅ | ✅ | ❌ | ❌ | ❌ | ✅ | ❌ |
| **`canApproveDispatch` / `CAN_APPROVE_DISPATCH`** | ❌ | ✅ | ❌ | ❌ | ❌ | ❌ | ❌ |
| **`canExecuteDispatch` / `CAN_EXECUTE_DISPATCH`** | ❌ | ❌ | ❌ | ❌ | ❌ | ✅ | ❌ |
| **`canPack` / `CAN_CREATE_CARTON`** | ❌ | ❌ | ❌ | ❌ | ❌ | ❌ | ✅ |
| **`canViewReports` / `CAN_VIEW_EXECUTIVE_REPORTS`** | ✅ | ✅ | ✅ | ❌ | ✅ | ✅ | ❌ |

---

## Operational & Quality Separation Safeguards

1. **Multi-MD & Factory Manager Separation of Duties**:
   - Multiple Managing Directors can coexist within an organization, each managing one or more individually assigned factories via `public.user_assignments`. One MD cannot view or access factories, dashboards, users, roster, transfers, audit logs, or notifications belonging to another MD (`FactoryScopeGuard` returns HTTP 403 `ERR_FORBIDDEN_CROSS_FACTORY`, peer MD profiles are hidden/protected, and deprecated `CAN_VIEW_ALL_FACTORIES` bypass was removed in `202612030026`).
   - Factory Manager has `canLookupBarcode: true`, `canMonitorDispatch: true`, and `canApproveDispatch: true`, **but `canScan: false`, `canScanProduction: false`, and `canExecuteDispatch: false`**.
   - Store / Dispatch Staff execute physical dispatch transactions (`canExecuteDispatch: true`).
   - `FactoryScopeGuard` blocks Factory Managers and MDs from accessing any unassigned factory's endpoints (HTTP 403).

2. **Independent QC Release**:
   - Factory Managers and Supervisors can view QC metrics, but **cannot perform or release QC inspections** (`canDoQC: false`, `canReleasePieces: false`).
   - Only the **QC Inspector** role has `canDoQC: true` and `canReleasePieces: true`.

3. **Packing Bounded by QC Release**:
   - Packing staff (`canPack: true`) can only allocate quantities that have a recorded `QC Passed` / `Released` status.
