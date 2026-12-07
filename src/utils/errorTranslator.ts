import i18n from '../i18n';
import { ApiError } from '../services/api/apiClient';

const BACKEND_ERROR_KEY_MAP: Record<string, string> = {
  ERR_REQUEST_TIMEOUT: 'errors:networkUnavailable',
  ERR_UNAUTHORIZED: 'errors:sessionExpired',
  ERR_SESSION_EXPIRED: 'errors:sessionExpired',
  ERR_FORBIDDEN: 'errors:accessDenied',
  ERR_INSUFFICIENT_PERMISSION: 'errors:permissionDenied',
  ERR_FORBIDDEN_CROSS_FACTORY: 'errors:accessDenied',
  ERR_PRIVILEGE_ESCALATION_DENIED: 'errors:permissionDenied',
  ERR_SELF_APPROVAL_DENIED: 'errors:permissionDenied',
  ERR_ENROLLMENT_REQUIRED: 'errors:enrollmentRequired',
  ERR_RATE_LIMITED: 'errors:rateLimited',
  ERR_NOT_FOUND: 'errors:notFound',
  ERR_REQUEST_NOT_FOUND: 'errors:notFound',
  BARCODE_NOT_RESOLVED: 'errors:barcodeNotResolved',
  ERR_VALIDATION: 'errors:validationError',
  ERR_STAGE_CONFLICT: 'errors:productionUpdateFailed',
  ERR_QTY_EXCEEDED: 'errors:quantityExceeded',
  ERR_DUPLICATE_EMPLOYEE_ID: 'errors:duplicateEmployee',
  ERR_DUPLICATE_EMPLOYEE: 'errors:duplicateEmployee',
  ERR_DUPLICATE_EMAIL: 'errors:duplicateEmail',
  ERR_DUPLICATE_SCAN: 'errors:duplicateScan',
  ERR_DUPLICATE_REQUEST: 'errors:duplicateRequest',
  ERR_ACCOUNT_ALREADY_ACTIVE: 'errors:accountAlreadyActive',
  ERR_ACCOUNT_AWAITING_VERIFICATION: 'errors:accountAwaitingVerification',
  ERR_ACCOUNT_SUSPENDED: 'errors:accountSuspended',
  ERR_ACCOUNT_REQUIRES_CLOSURE: 'errors:accountRequiresClosure',
  ERR_CROSS_PORTFOLIO_CONFLICT: 'errors:crossPortfolioConflict',
  ERR_REREGISTRATION_NOT_ALLOWED: 'errors:reregistrationNotAllowed',
  ERR_INVALID_INVITE_TOKEN: 'errors:invalidInviteToken',
  ERR_INVITE_REVOKED: 'errors:inviteRevoked',
  ERR_PROVISIONING_FAILED: 'errors:provisioningFailed',
  ERR_ACCOUNT_PROVISIONING_FAILED: 'errors:provisioningFailed',
};

/**
 * Translate any API/network/runtime error into a safe localized user-facing message.
 * Never exposes raw database errors, stack traces, or SMTP internals.
 */
export function getLocalizedApiError(
  error: unknown,
  fallbackKey = 'errors:unknown',
): string {
  if (error instanceof ApiError) {
    if (error.errorCode && BACKEND_ERROR_KEY_MAP[error.errorCode]) {
      return i18n.t(BACKEND_ERROR_KEY_MAP[error.errorCode]);
    }
    if (error.statusCode === 0) return i18n.t('errors:networkUnavailable');
    if (error.statusCode === 401) return i18n.t('errors:sessionExpired');
    if (error.statusCode === 403) return i18n.t('errors:permissionDenied');
    if (error.statusCode === 404) return i18n.t('errors:notFound');
    if (error.statusCode === 409) return i18n.t('errors:conflictError');
    if (error.statusCode === 400 || error.statusCode === 422) return i18n.t('errors:validationError');
    if (error.statusCode === 429) return i18n.t('errors:rateLimited');
    if (error.statusCode >= 500) return i18n.t('errors:serverError');
  }

  if (error && typeof error === 'object' && 'name' in error && (error as { name?: string }).name === 'AbortError') {
    return i18n.t('errors:networkUnavailable');
  }

  return i18n.t(fallbackKey);
}
