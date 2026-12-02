export type MeasurementUnit = 'piece' | 'millimeter' | 'meter' | 'yard' | 'gram' | 'kilogram';
export type BaseMeasurementUnit = 'piece' | 'millimeter' | 'gram';

const UNIT_DIMENSION: Record<MeasurementUnit, BaseMeasurementUnit> = {
  piece: 'piece',
  millimeter: 'millimeter',
  meter: 'millimeter',
  yard: 'millimeter',
  gram: 'gram',
  kilogram: 'gram',
};

const UNIT_TO_BASE_FACTOR: Record<MeasurementUnit, number> = {
  piece: 1,
  millimeter: 1,
  meter: 1000,
  yard: 914.4,
  gram: 1,
  kilogram: 1000,
};

/**
 * Rounds a finite numeric value deterministically to the given number of decimals.
 */
export function roundDecimal(value: number, decimals = 2): number {
  if (!Number.isFinite(value)) return 0;
  const factor = Math.pow(10, decimals);
  return Math.round((value + Number.EPSILON) * factor) / factor;
}

/**
 * Converts a non-negative quantity between compatible garment inventory units.
 * Throws when units belong to incompatible physical dimensions (e.g. length vs mass vs pieces).
 */
export function convertToBaseUnit(
  quantity: number,
  fromUnit: string,
  targetBaseUnit: string,
): number {
  if (!Number.isFinite(quantity) || quantity < 0) {
    throw new Error(`Invalid measurement quantity: ${quantity}`);
  }
  const fromKey = fromUnit.trim().toLowerCase() as MeasurementUnit;
  const targetKey = targetBaseUnit.trim().toLowerCase() as BaseMeasurementUnit;
  const fromDim = UNIT_DIMENSION[fromKey];
  const targetDim = UNIT_DIMENSION[targetKey as MeasurementUnit];
  if (!fromDim || !targetDim || targetDim !== targetKey) {
    throw new Error(`Unsupported measurement unit (${fromUnit} -> ${targetBaseUnit})`);
  }
  if (fromDim !== targetDim) {
    throw new Error(`Incompatible measurement units: cannot convert ${fromUnit} (${fromDim}) to ${targetBaseUnit}`);
  }
  return roundDecimal(quantity * UNIT_TO_BASE_FACTOR[fromKey], 3);
}

/**
 * Computes percentage safely, returning null when the denominator is zero or non-finite.
 */
export function computeSafePercent(
  numerator: number,
  denominator: number,
  decimals = 2,
): number | null {
  if (!Number.isFinite(numerator) || !Number.isFinite(denominator) || denominator <= 0) {
    return null;
  }
  return roundDecimal((Math.max(0, numerator) / denominator) * 100, decimals);
}

/**
 * Computes theoretical or efficiency-adjusted garment hourly pace (pcs/hr) from total SAM minutes.
 */
export function computeSamTargetPcsPerHour(
  totalSam: number,
  efficiencyPercent = 100,
): number | null {
  if (!Number.isFinite(totalSam) || totalSam <= 0 || !Number.isFinite(efficiencyPercent)) {
    return null;
  }
  return roundDecimal((60 / totalSam) * (Math.max(0, efficiencyPercent) / 100), 1);
}

/**
 * Computes operator-hour weighted line efficiency (%) without clamping genuine >100% performance.
 */
export function computeWeightedEfficiency(
  entries: ReadonlyArray<{
    presentOperators: number;
    shiftMinutes: number;
    efficiencyPercent: number;
  }>,
  decimals = 1,
): number | null {
  let weightedSum = 0;
  let totalMinutes = 0;
  for (const entry of entries) {
    const ops = Number(entry.presentOperators);
    const mins = Number(entry.shiftMinutes);
    const eff = Number(entry.efficiencyPercent);
    if (!Number.isFinite(ops) || !Number.isFinite(mins) || !Number.isFinite(eff) || ops <= 0 || mins <= 0) {
      continue;
    }
    const weight = ops * mins;
    weightedSum += weight * Math.max(0, eff);
    totalMinutes += weight;
  }
  if (totalMinutes <= 0) return null;
  return roundDecimal(weightedSum / totalMinutes, decimals);
}
