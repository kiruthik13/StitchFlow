# StitchFlow — Strict Multi-MD Exclusive Factory Portfolio Architecture

**Last Verified:** 2026-12-03  
**Baseline Migration State:** `27/27` applied in production (`supabase/migrations/`)  
**Applied Exclusive Multi-MD Portfolio Migration (`27/27`):** [supabase/migrations/202612030027_exclusive_md_portfolio_ownership.sql](file:///c:/Users/Kathik/Downloads/StitchFlow-main/supabase/migrations/202612030027_exclusive_md_portfolio_ownership.sql) (byte-for-byte match with approved proposal [docs/migrations/202612030027_exclusive_md_portfolio_ownership.sql](file:///c:/Users/Kathik/Downloads/StitchFlow-main/docs/migrations/202612030027_exclusive_md_portfolio_ownership.sql))

---

## 1. Exclusive Ownership Model

1. **One Organization -> Multiple Independent MD Portfolios**: Multiple `role_code = 'md'` accounts may belong to the same `organizations.id`.
2. **Exclusive Ownership (`1 Factory <= 1 Active MD Owner`)**:
   - Enforced in PostgreSQL via partial unique index `user_assignments_exclusive_md_owner_uidx` on `public.user_assignments (factory_id) WHERE is_active = TRUE AND is_md_owner = TRUE`.
   - Protected by `BEFORE INSERT OR UPDATE` trigger `stitchflow_internal.guard_user_assignment_portfolio()` enforcing unified deterministic lock order across `approveEmployee`, `updateUserFactories`, `activateMd`, `addFactoriesToMd`, `transferFactoryOwnership`, and SQL triggers: lock ALL affected factories (existing active assignments + requested + spanning factories) in ascending `factory_id` order (`FOR UPDATE`) **before** acquiring `public.profiles FOR UPDATE` locks.
   - Protected on `public.profiles` role/organization changes via `stitchflow_internal.guard_profile_md_role_and_org()`, which requires both non-authenticated/non-JWT DB session privilege and transaction-local `stitchflow.md_governance_authorized = 'true'` for `md` role creation/promotion (`42501`), backed by `REVOKE INSERT, UPDATE, DELETE, TRUNCATE` on `organizations`, `factories`, `profiles`, `user_assignments`, and `employee_enrollment` from `PUBLIC, anon, authenticated`. It also blocks changing multi-factory `factory-manager` profiles into single-factory roles until assignments are resolved.
3. **No Auto-Assignment of Unowned Factories**: New MDs and existing MDs only own factories explicitly assigned via trusted Platform Governance (`MdGovernanceService` / `manage-md-portfolio.ts`).
4. **No New Application Role & CLI Governance Preference**: The existing 7 roles (`md`, `factory-manager`, `supervisor`, `operator`, `qc-inspector`, `store-dispatch`, `packing-staff`) remain unchanged. Initial MD provisioning and lifecycle administration use the trusted CLI ([manage-md-portfolio.ts](file:///c:/Users/Kathik/Downloads/StitchFlow-main/backend/src/scripts/manage-md-portfolio.ts) / [bootstrap-org.ts](file:///c:/Users/Kathik/Downloads/StitchFlow-main/backend/src/scripts/bootstrap-org.ts)). HTTP `/api/v1/governance/mds/*` endpoints remain disabled (`503 ERR_PLATFORM_GOVERNANCE_DISABLED`) unless both `PLATFORM_GOVERNANCE_HTTP_ENABLED=true` and `PLATFORM_ADMIN_KEY` (>= 32 chars) are explicitly set in server-only environment variables (`PLATFORM_ADMIN_KEY` must never appear in `EXPO_PUBLIC_*`, frontend code, logs, or version control).

---

## 2. Multi-MD Authorization Matrix

| Capability / Resource | Platform Governance (`X-Platform-Admin-Key`) | MD-1 (`[F1, F2, F3]`) | MD-2 (`[F4, F5]`) | Factory Manager (Same Portfolio) | Floor Staff (`sup`/`op`/`qc`/`store`/`pack`) |
|---|:---:|:---:|:---:|:---:|:---:|
| Enroll / Activate / Suspend MD | Allowed (`MD_ENROLLED`/`ACTIVATED`/`STATUS_UPDATED`) | `403 ERR_PRIVILEGE_ESCALATION_DENIED` | `403 ERR_PRIVILEGE_ESCALATION_DENIED` | `403` | `403` |
| Promote Pending User to `md` | Allowed (`enrollMd`) | `403 ERR_PRIVILEGE_ESCALATION_DENIED` | `403 ERR_PRIVILEGE_ESCALATION_DENIED` | `403` | `403` |
| Transfer Factory Ownership (`F2: MD1 -> MD2`) | Allowed (`MD_OWNERSHIP_TRANSFERRED`) | `403` | `403` | `403` | `403` |
| Read `F1..F3` Dashboard / Analytics / Exports | N/A | Allowed (`200`) | `403 ERR_FORBIDDEN_CROSS_FACTORY` | Assigned subset only | Assigned factory/line only |
| Direct ID (`GET /jobs/:id`, `/bundles/:id`, `/barcodes/resolve`) | N/A | Own portfolio `200` / Foreign `404` | Own portfolio `200` / Foreign `404` | Assigned subset | Assigned duty/step |
| Assign Multi-Factory to `factory-manager` | N/A | Within `[F1..F3]` only | Within `[F4..F5]` only | `403` | `403` |
| Assign Multi-Factory to Single-Factory Role (`op`/`sup`/`qc`/`store`/`pack`) | N/A | `403 ERR_ROLE_MULTI_FACTORY_DENIED` | `403 ERR_ROLE_MULTI_FACTORY_DENIED` | `403` | `403` |
| Cross-Portfolio Employee Assignment (`FM1 -> [F1, F4]`) | N/A | Rejected (`403` API + DB trigger `P0001`) | Rejected (`403` API + DB trigger `P0001`) | Rejected | Rejected |
| Raw Material Transfer Within Same Portfolio (`F1 -> F2`) | N/A | Allowed | Allowed | Allowed (`CAN_MANAGE_INVENTORY` / `store-dispatch`) | Allowed (`store-dispatch`) |
| Raw Material Transfer Across MD Portfolios (`F1 -> F4`) | N/A | Rejected (`404`) | Rejected (`404`) | Rejected (`404`) | Rejected (`404`) |
| Storage Location Deactivation (`PATCH /masters/locations/:id/status`) | N/A | Scoped/locked before dep check | `404` (never `409` oracle) | Scoped to own factories | Scoped |
| Offline Batch Sync (`POST /sync/production`) | N/A | Per-event DB assignment check | Per-event DB assignment check | Per-event rejection | Cross-portfolio bundle -> `rejected` |
| Notifications / Realtime Inbox / Audit Logs | N/A | Active portfolio only; revoked immediately on transfer/suspension | Active portfolio only | Active assigned factory only | Active assigned factory only |
