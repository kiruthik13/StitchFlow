# StitchFlow — Production Auth, Invitations & Android App Links Runbook

**Last Updated:** 2026-12-07

---

## 1. Environment Variables (Railway Backend)

Set these in Railway (`production` / `staging`) — never commit secrets to git:

- `APP_ENV=production` (`preview` for staging)
- `NODE_ENV=production`
- `APP_LINK_DOMAIN=stitchflow-backend-production-e577ff0c.up.railway.app`
- `ANDROID_PACKAGE_NAME=com.stitchflow.app`
- `ANDROID_SHA256_CERT_FINGERPRINTS=<UPPERCASE_COLON_SEPARATED_SHA256_FROM_EAS_KEYSTORE>`
  - Comma-separated if supporting both Play App Signing key and upload/preview keystore.
- `EMAIL_REDIRECT_URL=https://stitchflow-backend-production-e577ff0c.up.railway.app/auth/callback`
- `PASSWORD_RESET_REDIRECT_URL=https://stitchflow-backend-production-e577ff0c.up.railway.app/auth/callback`
- `ENROLLMENT_INVITE_BASE_URL=https://stitchflow-backend-production-e577ff0c.up.railway.app/auth/invite`
- `ENROLLMENT_INVITE_SECRET=<64-char-CSPRNG-secret>`
- `SUPABASE_URL`, `SUPABASE_ANON_KEY`, `SUPABASE_SERVICE_ROLE_KEY`, `DATABASE_URL`, `REDIS_URL`

> Note: `loadEnv()` rejects `localhost`, `127.0.0.1`, and `10.0.2.2` redirect URLs when `APP_ENV !== 'development'`, falling back to `https://${APP_LINK_DOMAIN}/auth/...`.

---

## 2. Supabase Dashboard Configuration

1. **Authentication → URL Configuration**:
   - **Site URL**: `https://stitchflow-backend-production-e577ff0c.up.railway.app`
   - **Additional Redirect URLs**:
     - `https://stitchflow-backend-production-e577ff0c.up.railway.app/auth/callback`
     - `https://stitchflow-backend-production-e577ff0c.up.railway.app/auth/reset-password`
     - `https://stitchflow-backend-production-e577ff0c.up.railway.app/auth/invite`
     - `stitchflow://auth/callback` (fallback deep link)
2. **Authentication → Email Templates** (recommended `token_hash` flow to avoid fragment stripping and email link-scanner prefetching):
   - **Invite User**: `{{ .SiteURL }}/auth/callback?token_hash={{ .TokenHash }}&type=invite`
   - **Reset Password**: `{{ .SiteURL }}/auth/callback?token_hash={{ .TokenHash }}&type=recovery`
   - **Confirm Signup**: `{{ .SiteURL }}/auth/callback?token_hash={{ .TokenHash }}&type=signup`
3. **Database Migrations**:
   - Ensure `supabase/migrations/202612030028_approval_first_registration_and_recovery.sql` is applied to production Supabase before enabling live approval-first registration.

---

## 3. Brevo SMTP Security, Link Tracking & Dynamic Supabase IPs

1. **Disable Email Link Tracking**:
   - In Brevo Dashboard (**Transactional → Settings / Configuration**), **disable Click Tracking** for authentication emails (or ensure tracking is disabled on the sender/SMTP relay). Link-tracking proxies rewrite `https://...` URLs to tracking domains, which **breaks Android App Links verification** and exposes `token_hash` / tokens to third-party click logs.
2. **Rotate Exposed SMTP Credentials**:
   - Immediately revoke any previously exposed Brevo SMTP key (`xsmtpsib-...` / `xkeysib-...`) in Brevo → **SMTP & API → SMTP Keys**, generate a new dedicated SMTP key, and update **Supabase → Project Settings → Auth → SMTP Settings** (Host: `smtp-relay.brevo.com`, Port: `587` STARTTLS, User: Brevo login email, Password: new SMTP key).
3. **Handling Changing Supabase Outbound IPs Without Unrestricted `0.0.0.0/0`**:
   - Supabase Auth runs on managed cloud infrastructure whose outbound NAT IPs can rotate.
   - **Do NOT disable authentication or open `0.0.0.0/0` unauthenticated relays.**
   - Use **authenticated TLS SMTP (`STARTTLS` on port 587)** with a rotated high-entropy Brevo SMTP key + **SPF, DKIM, and DMARC** DNS records on your sending domain (`stitchflow.com`).
   - If you enable Brevo IP allowlisting ("Authorized IPs"), maintain it **only** with Supabase's published static/egress IP ranges (via Supabase Support / Dedicated Egress IP add-on) rather than `0.0.0.0/0`. For standard Supabase projects without Dedicated Egress IP, keep Brevo IP allowlisting disabled while enforcing strong SMTP-AUTH + TLS + SPF/DKIM/DMARC.

---

## 4. Android App Links Verification & APK Build Commands

1. **Retrieve Release Signing Certificate SHA-256 Fingerprint**:
   ```bash
   eas credentials -p android
   ```
   Copy the **SHA256 Fingerprint** (format `AA:BB:...`, 32 hex pairs) into Railway `ANDROID_SHA256_CERT_FINGERPRINTS`.

2. **Verify `assetlinks.json` Endpoint**:
   ```bash
   curl -i https://stitchflow-backend-production-e577ff0c.up.railway.app/.well-known/assetlinks.json
   ```
   Must return HTTP `200`, `Content-Type: application/json`, and `com.stitchflow.app` with the exact SHA-256 fingerprint.

3. **Build Signed Android APK (Preview / Production)**:
   ```bash
   eas build --platform android --profile preview-arm64
   # or for Play Store AAB:
   eas build --platform android --profile production
   ```

4. **Verify Android App Links on Physical Device via ADB**:
   ```bash
   adb shell pm verify-app-links --re-verify com.stitchflow.app
   adb shell pm get-app-links com.stitchflow.app
   ```
   Confirm `stitchflow-backend-production-e577ff0c.up.railway.app: verified`.
   Test cold-start & warm-start deep link directly:
   ```bash
   adb shell am start -a android.intent.action.VIEW -d "https://stitchflow-backend-production-e577ff0c.up.railway.app/auth/invite?invite=TEST" com.stitchflow.app
   ```
