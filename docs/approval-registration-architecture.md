# StitchFlow — Backend-Only Approval-Based Registration & Secure Password Recovery Architecture

**Last Verified:** 2026-12-03  
**Production Schema State:** `27/27` applied (`0001`–`0027`)  
**Staged Forward-Only Migration (`0028` — Awaiting Explicit Approval):** [docs/migrations/202612030028_approval_first_registration_and_recovery.sql](file:///c:/Users/Kathik/Downloads/StitchFlow-main/docs/migrations/202612030028_approval_first_registration_and_recovery.sql)

---

## 1. Approval-First Registration Lifecycle

- **Pre-Approval State (`PENDING_APPROVAL`)**: `POST /api/v1/auth/register` validates normalized `employeeId`, `name`, and `email` against `public.employee_enrollment`, active `public.factories`, and active `public.organizations`. Zero Supabase Auth accounts (`auth.users`), `public.profiles`, or `public.user_assignments` rows are created before superior approval, and any optional backward-compatible `password` submitted by legacy mobile builds is **never** persisted.
- **State Machine (`public.account_creation_requests.status`)**:
  `PENDING_APPROVAL` → `APPROVED_PROVISIONING` → `AWAITING_VERIFICATION` → `ACTIVE`
  Error / terminal states: `PROVISIONING_FAILED` (safely retryable), `REJECTED` (terminal; zero Auth/profile/assignments), `EXPIRED` (terminal).
- **Idempotent Compensating Provisioning**:
  1. `TX 1`: Lock factory (`FOR UPDATE`), lock request (`FOR UPDATE`), lock active `employee_enrollment` (`FOR SHARE`), re-validate role/hierarchy/MD portfolio ownership, and transition to `APPROVED_PROVISIONING`.
  2. External Auth step: Create (or reuse `supabase_user_id` on partial retry) **exactly one** Supabase Auth user via `inviteUserByEmail` (falling back to `createUser` with unguessable 32-byte CSPRNG password & `email_confirm: false` if SMTP fails, and purging unlinked pre-approval orphan `auth.users` identities).
  3. `TX 2`: Insert `public.profiles` (`account_status = 'pending'`), insert scoped `public.user_assignments`, transition request to `AWAITING_VERIFICATION`, write immutable `audit_logs`, and enqueue `ACCOUNT_CREATION_APPROVED`. If `TX 2` fails, compensate by deleting the unlinked Auth user and marking `PROVISIONING_FAILED`.
  4. Verified login promotion: `POST /api/v1/auth/login` verifies Supabase `signInWithPassword` + non-null `email_confirmed_at`, and atomically promotes `AWAITING_VERIFICATION` (`approved_by IS NOT NULL`) + `profiles.account_status` → `'active'` while recording `ACCOUNT_ACTIVATED`.

---

## 2. Superior Approval Hierarchy & Narrow RBAC

| Applicant Role | Authorized Superior / Approver | Narrow Scope & Restrictions |
|---|---|---|
| `md` | Trusted platform governance CLI only | Blocked from self-registration & API approval (`403 ERR_PRIVILEGE_ESCALATION_DENIED`) |
| `factory-manager` | Active owning `md` (`is_md_owner = TRUE`) | Blocked for FM, Supervisor, and peer MDs (`403`) |
| `supervisor` | Assigned `factory-manager` (or owning `md`) | Blocked for Supervisors & floor staff (`403`) |
| `qc-inspector` | Designated `reporting_supervisor_id` (QC superior) or `factory-manager` | Unrelated supervisors blocked (`403`) |
| `store-dispatch` | Designated `reporting_supervisor_id` (Dept superior) or `factory-manager` | Unrelated supervisors blocked (`403`) |
| `operator` / `packing-staff` | Assigned `supervisor` (matching `line_id` / `reporting_supervisor_id`) or `factory-manager` / owning `md` | Supervisor gets `CAN_APPROVE_SUBORDINATE_ACCOUNTS` only (no `CAN_MANAGE_USERS`), isolated to assigned factory + line |
| Unassigned (`resolvedRole = null`) | `factory-manager` (or owning `md`) | Requires explicit target role selection before approval (`400 ERR_TARGET_ROLE_REQUIRED`) |

---

## 3. Registration & Account Request API Contracts

- `POST /api/v1/auth/register` (`@Public()`): Mandatory `{ employeeId, name, email }`; optional nullable `{ password, organizationId, factoryId, organizationCode, factoryCode, enrollmentToken, phone, designation, requestedRole, unitId, departmentId, lineId, workstationId, idempotencyKey }`. Returns `{ id, requestId, employeeId, accountStatus: 'pending', requestStatus: 'PENDING_APPROVAL', resolvedRole, requiresApproval: true, verificationEmailSent: false, statusToken, message }`.
- `POST /api/v1/auth/registration-status` (`@Public()`): Body `{ requestId, statusToken }` (constant-time SHA-256 check). Returns lifecycle status without exposing unauthenticated employee enumeration.
- `GET /api/v1/users/registration-requests` (`CAN_APPROVE_SUBORDINATE_ACCOUNTS` or `CAN_MANAGE_USERS`): Query `{ status?, factoryId?, role?, search?, page?, limit? }`. Returns `{ items, total, page, limit, totalPages }`.
- `GET /api/v1/users/registration-requests/pending-count`: Returns `{ pendingCount, provisioningFailedCount, awaitingVerificationCount }`.
- `GET /api/v1/users/registration-requests/:id`: Returns full request metadata within actor's strict factory/portfolio/subordinate scope.
- `GET /api/v1/users/registration-requests/:id/status`: Returns authorized request lifecycle status.
- `POST /api/v1/users/registration-requests/:id/approve`: Body `{ role?, factoryId?, factoryIds?, unitId?, departmentId?, lineId?, workstationId?, reason? }`.
- `POST /api/v1/users/registration-requests/:id/reject`: Body `{ reason, resubmissionAllowed? }`.
- `POST /api/v1/users/registration-requests/:id/retry-provisioning`: Retries failed provisioning (`PROVISIONING_FAILED`).
- `POST /api/v1/users/registration-requests/:id/resend-setup`: Resends verification & setup instructions (`60s` cooldown).

---

## 4. Forgot-Password Hardening & Supabase Security Boundaries

- `POST /api/v1/auth/forgot-password` enforces: burst rate limit (`5 / 300s` before DB lookup), active profile (`account_status === 'active'`), non-blocked latest `account_creation_requests`, verified `email_confirmed_at !== null`, unbanned Supabase Auth account, `60s` silent dispatch cooldown, minimum ~`200ms` timing floor, and uniform `201` response `"If an eligible account exists for this email address, password reset instructions will be sent."`.
- `PASSWORD_RESET_REDIRECT_URL` is prepared in `backend/src/config/env.config.ts`, defaulting safely to `EMAIL_REDIRECT_URL` (`stitchflow://login`) until the dedicated mobile `stitchflow://reset-password` screen & deep-link handler are implemented.
- **Direct Supabase Auth Endpoint Limitation**: While backend APIs and PostgreSQL RLS (`REVOKE ALL`, `has_factory_access`) block unauthorized profile/data access, public Supabase GoTrue endpoints (`/auth/v1/signup`, `/auth/v1/recover`) remain callable directly with the public `SUPABASE_ANON_KEY`. To close direct client Auth abuse in production, configure Supabase Dashboard Auth settings (`Disable public signups`, Auth Pre-Signup/Recovery hook, CAPTCHA/SMTP rate limits).

---

## 5. Deferred Frontend Integration & Compatibility Notes

1. **Mobile `app/(auth)/register.tsx` (`handleRegister`)**: Currently validates `organizationCode`, `factoryCode`, and `password >= 8` client-side; in the next frontend phase, simplify client form validation to `{ employeeId, name, email }` and remove password collection pre-approval, displaying `requestStatus: 'PENDING_APPROVAL'` cleanly. Existing mobile requests remain accepted cleanly in the meantime.
2. **Mobile `app/(auth)/forgot-password.tsx` & `stitchflow://reset-password`**: Update deep-link routing + new password screen, add `stitchflow://reset-password` to Supabase Auth Allowed Redirect URLs, and set `PASSWORD_RESET_REDIRECT_URL=stitchflow://reset-password` in Railway environment config.
3. **Mobile Approval UI (`app/(app)/management/users.tsx` & supervisor queue)**: Wire `/users/registration-requests*` list, pending-count badge, role selection when `resolvedRole === null`, approve/reject/retry/resend-setup actions, and add translation keys under `notifications:events.ACCOUNT_CREATION_*` / `ACCOUNT_PROVISIONING_FAILED` / `ACCOUNT_ACTIVATED` across `en.json`, `ta.json`, `hi.json`.
4. **Pending Migration Approval**: Apply [202612030028_approval_first_registration_and_recovery.sql](file:///c:/Users/Kathik/Downloads/StitchFlow-main/docs/migrations/202612030028_approval_first_registration_and_recovery.sql) only after explicit approval; before `0028` is applied, existing `/auth/login`, `/auth/forgot-password`, and all 7 active role endpoints stay online, while `/auth/register` & `/users/registration-requests*` safely return `503 ERR_APPROVAL_MIGRATION_REQUIRED` rather than creating unapproved accounts.
