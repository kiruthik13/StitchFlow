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

export function calculateEfficiency(actualQty: number, targetQty: number): number {
  if (!Number.isFinite(actualQty) || !Number.isFinite(targetQty) || actualQty < 0 || targetQty <= 0) return 0;
  return Math.round((actualQty / targetQty) * 100);
}

export function calculateDHU(defectCount: number, totalPieces: number): number {
  if (!Number.isFinite(defectCount) || !Number.isFinite(totalPieces) || defectCount < 0 || totalPieces <= 0) return 0;
  return Number(((defectCount / totalPieces) * 100).toFixed(1));
}
