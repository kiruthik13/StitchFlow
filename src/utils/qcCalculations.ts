/**
 * Strictly verifies the garment manufacturing QC release rule:
 * Passed + Rework + Rejected (+ optional Held) must equal Inspected.
 * All disposition counts must be non-negative finite integers and Released <= Passed.
 */
export function validateQCReconciliation(
  inspected: number,
  passed: number,
  rework: number,
  rejected: number,
  held = 0,
  released = 0,
): { isValid: boolean; error?: string } {
  const fields = [inspected, passed, rework, rejected, held, released];
  if (fields.some((v) => !Number.isFinite(v) || !Number.isInteger(v))) {
    return { isValid: false, error: 'All QC quantities must be valid whole integers.' };
  }
  if (inspected <= 0) {
    return { isValid: false, error: 'Inspected quantity must be greater than zero.' };
  }
  if (passed < 0 || rework < 0 || rejected < 0 || held < 0 || released < 0) {
    return { isValid: false, error: 'QC disposition and release quantities cannot be negative.' };
  }
  if (released > passed) {
    return { isValid: false, error: `Released (${released}) cannot exceed Passed (${passed}).` };
  }
  const sum = passed + rework + rejected + held;
  if (sum !== inspected) {
    return {
      isValid: false,
      error: `QC reconciliation mismatch: Passed (${passed}) + Rework (${rework}) + Rejected (${rejected})${held > 0 ? ` + Held (${held})` : ''} = ${sum}, which does not match Inspected (${inspected}).`,
    };
  }
  return { isValid: true };
}

export function validateReinspectionBalance(params: {
  fromRework: number;
  fromHold: number;
  passed: number;
  rejected: number;
  rework: number;
  held: number;
  readyRework: number;
  readyHold: number;
  previouslyPassed?: number;
  alreadyReleased?: number;
  releaseQty?: number;
}): { isValid: boolean; error?: string } {
  const ints = [
    params.fromRework,
    params.fromHold,
    params.passed,
    params.rejected,
    params.rework,
    params.held,
    params.readyRework,
    params.readyHold,
    params.previouslyPassed ?? 0,
    params.alreadyReleased ?? 0,
    params.releaseQty ?? 0,
  ];
  if (ints.some((v) => !Number.isFinite(v) || !Number.isInteger(v) || v < 0)) {
    return { isValid: false, error: 'All reinspection and release quantities must be non-negative integers.' };
  }
  if (params.fromRework > params.readyRework) {
    return { isValid: false, error: `Selected rework (${params.fromRework}) exceeds rectified balance (${params.readyRework}).` };
  }
  if (params.fromHold > params.readyHold) {
    return { isValid: false, error: `Selected hold (${params.fromHold}) exceeds held balance (${params.readyHold}).` };
  }
  const inputTotal = params.fromRework + params.fromHold;
  const outputTotal = params.passed + params.rejected + params.rework + params.held;
  if (inputTotal > 0 && outputTotal !== inputTotal) {
    return {
      isValid: false,
      error: `Reinspection mismatch: ${outputTotal} dispositioned vs ${inputTotal} selected.`,
    };
  }
  const releasableAfter =
    Math.max(0, (params.previouslyPassed ?? 0) - (params.alreadyReleased ?? 0)) + params.passed;
  if ((params.releaseQty ?? 0) > releasableAfter) {
    return {
      isValid: false,
      error: `Release (${params.releaseQty}) exceeds available passed balance (${releasableAfter}).`,
    };
  }
  if (inputTotal === 0 && (params.releaseQty ?? 0) === 0) {
    return { isValid: false, error: 'Select pieces to reinspect or enter a release quantity.' };
  }
  return { isValid: true };
}

export function calculateEfficiency(actualQty: number, targetQty: number): number | null {
  if (!Number.isFinite(actualQty) || !Number.isFinite(targetQty) || actualQty < 0 || targetQty < 0) {
    throw new RangeError('Efficiency inputs must be non-negative finite numbers');
  }
  if (targetQty === 0) return null;
  return Math.round((actualQty / targetQty) * 100);
}

export function calculateDHU(defectCount: number, totalPieces: number): number | null {
  if (!Number.isFinite(defectCount) || !Number.isFinite(totalPieces) || defectCount < 0 || totalPieces < 0) {
    throw new RangeError('DHU inputs must be non-negative finite numbers');
  }
  if (totalPieces === 0) return null;
  return Number(((defectCount / totalPieces) * 100).toFixed(1));
}
