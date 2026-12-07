import i18n from '../i18n';

const ROLE_KEY_MAP: Record<string, string> = {
  md: 'common:roles.md',
  'factory-manager': 'common:roles.factoryManager',
  supervisor: 'common:roles.supervisor',
  operator: 'common:roles.operator',
  'qc-inspector': 'common:roles.qcInspector',
  'store-dispatch': 'common:roles.storeDispatch',
  'packing-staff': 'common:roles.packingStaff',
};

const STAGE_KEY_MAP: Record<string, string> = {
  cutting: 'production:stages.cutting',
  'input-in': 'production:stages.inputIn',
  'input-out': 'production:stages.inputOut',
  sewing: 'production:stages.sewing',
  production: 'production:stages.production',
  'output-in': 'production:stages.outputIn',
  'output-out': 'production:stages.outputOut',
  'kaja-button': 'production:stages.kajaButton',
  ironing: 'production:stages.ironing',
  packing: 'production:stages.packing',
  dispatch: 'production:stages.dispatch',
  qc: 'quality:title',
};

const STATUS_KEY_MAP: Record<string, string> = {
  active: 'common:statuses.active',
  pending: 'common:statuses.pending',
  suspended: 'common:statuses.suspended',
  draft: 'common:statuses.draft',
  in_progress: 'common:statuses.inProgress',
  'in-progress': 'common:statuses.inProgress',
  completed: 'common:statuses.completed',
  closed: 'common:statuses.closed',
  approved: 'common:statuses.approved',
  rejected: 'common:statuses.rejected',
  expired: 'common:statuses.expired',
  passed: 'quality:passed',
  rework: 'quality:rework',
  PENDING_APPROVAL: 'auth:statusPendingApproval',
  APPROVED_PROVISIONING: 'auth:statusProvisioning',
  AWAITING_VERIFICATION: 'auth:statusAwaitingVerification',
  ACTIVE: 'common:statuses.active',
  REJECTED: 'common:statuses.rejected',
  EXPIRED: 'common:statuses.expired',
  PROVISIONING_FAILED: 'auth:statusProvisioningFailed',
};

export function getLocalizedRoleLabel(roleCode: string | null | undefined): string {
  if (!roleCode) return '';
  const key = ROLE_KEY_MAP[roleCode.toLowerCase()];
  return key ? i18n.t(key) : roleCode;
}

export function getLocalizedStageLabel(stageCode: string | null | undefined): string {
  if (!stageCode) return '';
  const key = STAGE_KEY_MAP[stageCode.toLowerCase()];
  return key ? i18n.t(key) : stageCode;
}

export function getLocalizedStatusLabel(status: string | null | undefined): string {
  if (!status) return '';
  const key = STATUS_KEY_MAP[status] ?? STATUS_KEY_MAP[status.toLowerCase()];
  return key ? i18n.t(key) : status;
}
