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

// Exact rational factor to base unit (numerator / denominator) to prevent binary float drift
const UNIT_TO_BASE_RATIONAL: Record<MeasurementUnit, { num: bigint; den: bigint }> = {
  piece: { num: 1n, den: 1n },
  millimeter: { num: 1n, den: 1n },
  meter: { num: 1000n, den: 1n },
  yard: { num: 9144n, den: 10n },
  gram: { num: 1n, den: 1n },
  kilogram: { num: 1000n, den: 1n },
};

/**
 * Ensures a numeric value does not exceed `maxDecimals` fractional digits (preventing silent rounding).
 */
export function assertMaxDecimalPrecision(
  value: number,
  maxDecimals: number,
  label = 'Quantity',
): void {
  if (typeof value !== 'number' || !Number.isFinite(value)) {
    throw new RangeError(`${label} must be finite (received ${String(value)})`);
  }
  if (!Number.isInteger(maxDecimals) || maxDecimals < 0 || maxDecimals > 6) {
    throw new RangeError(`maxDecimals must be between 0 and 6 (received ${maxDecimals})`);
  }
  const scale = Math.pow(10, maxDecimals);
  const scaled = value * scale;
  if (Math.abs(scaled - Math.round(scaled)) > 1e-6) {
    throw new RangeError(`${label} cannot exceed ${maxDecimals} decimal places (received ${value})`);
  }
}

function parseDecimalToScaledInt(value: number, scaleDecimals: number): bigint {
  if (typeof value !== 'number' || !Number.isFinite(value)) {
    throw new RangeError(`Numeric value must be finite (received ${String(value)})`);
  }
  const fixed = value.toFixed(scaleDecimals);
  const negative = fixed.startsWith('-');
  const clean = negative ? fixed.slice(1) : fixed;
  const [intPart, fracPart = ''] = clean.split('.');
  const digits = `${intPart}${fracPart.padEnd(scaleDecimals, '0')}`;
  const big = BigInt(digits);
  return negative ? -big : big;
}

/**
 * Decimal-safe half-away-from-zero rounding without silently zeroing invalid values.
 */
export function roundDecimal(value: number, decimals = 2): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) {
    throw new RangeError(`Cannot round non-finite value: ${String(value)}`);
  }
  if (!Number.isInteger(decimals) || decimals < 0 || decimals > 10) {
    throw new RangeError(`Decimals must be an integer between 0 and 10 (received ${decimals})`);
  }
  if (Object.is(value, -0)) return 0;
  const sign = value < 0 ? -1 : 1;
  const abs = Math.abs(value);
  const shifted = Number(`${abs}e${decimals}`);
  if (Number.isFinite(shifted)) {
    return (sign * Math.round(shifted)) / Math.pow(10, decimals);
  }
  const factor = Math.pow(10, decimals);
  return (sign * Math.round(abs * factor)) / factor;
}

/**
 * Decimal-safe currency addition preserving exact 2-decimal (or configurable) scaled integers.
 */
export function sumCurrencyAmounts(amounts: ReadonlyArray<number>, decimals = 2): number {
  let scaledTotal = 0n;
  for (const amt of amounts) {
    if (typeof amt !== 'number' || !Number.isFinite(amt) || amt < 0) {
      throw new RangeError(`Invalid monetary amount: ${String(amt)}`);
    }
    scaledTotal += parseDecimalToScaledInt(amt, decimals);
  }
  return Number(scaledTotal) / Math.pow(10, decimals);
}

/**
 * Converts a quantity into exact integer micro-base units (1 base unit = 1,000,000 micro units)
 * for overflow-free inventory comparisons without floating-point slack or 3-decimal truncation.
 */
export function toMicroBaseUnits(
  quantity: number,
  fromUnit: string,
  targetBaseUnit: string,
): bigint {
  if (typeof quantity !== 'number' || !Number.isFinite(quantity) || quantity < 0) {
    throw new RangeError(`Invalid measurement quantity: ${String(quantity)}`);
  }
  assertMaxDecimalPrecision(quantity, 6, 'Measurement quantity');
  const fromKey = fromUnit.trim().toLowerCase() as MeasurementUnit;
  const targetKey = targetBaseUnit.trim().toLowerCase() as BaseMeasurementUnit;
  const fromDim = UNIT_DIMENSION[fromKey];
  const targetDim = UNIT_DIMENSION[targetKey as MeasurementUnit];
  if (!fromDim || !targetDim || targetDim !== targetKey) {
    throw new RangeError(`Unsupported measurement unit (${fromUnit} -> ${targetBaseUnit})`);
  }
  if (fromDim !== targetDim) {
    throw new RangeError(`Incompatible measurement units: cannot convert ${fromUnit} (${fromDim}) to ${targetBaseUnit}`);
  }
  // Parse at 6-decimal precision to preserve exact yard conversions (914.4 mm) and up to 6dp values cleanly.
  const qtyMicro = parseDecimalToScaledInt(quantity, 6); // quantity * 10^6
  const { num, den } = UNIT_TO_BASE_RATIONAL[fromKey];
  return (qtyMicro * num) / den;
}

/**
 * Converts a non-negative quantity between compatible garment inventory units using the
 * system-wide 6-decimal authoritative precision policy (1 base unit = 10^6 micro units).
 */
export function convertToBaseUnit(
  quantity: number,
  fromUnit: string,
  targetBaseUnit: string,
  decimals = 6,
): number {
  if (!Number.isInteger(decimals) || decimals < 0 || decimals > 6) {
    throw new RangeError(`Base conversion decimals must be an integer between 0 and 6 (received ${decimals})`);
  }
  const micro = toMicroBaseUnits(quantity, fromUnit, targetBaseUnit);
  if (decimals === 6) {
    return Number(micro) / 1_000_000;
  }
  const divisor = 10n ** BigInt(6 - decimals);
  const rounded = (micro + divisor / 2n) / divisor;
  return Number(rounded) / Math.pow(10, decimals);
}

/**
 * Computes percentage safely, returning null when the denominator is zero.
 * Rejects non-finite or negative inputs instead of silently coercing to zero.
 */
export function computeSafePercent(
  numerator: number,
  denominator: number,
  decimals = 2,
): number | null {
  if (
    typeof numerator !== 'number' ||
    typeof denominator !== 'number' ||
    !Number.isFinite(numerator) ||
    !Number.isFinite(denominator)
  ) {
    throw new RangeError('Percentage inputs must be finite numbers');
  }
  if (numerator < 0 || denominator < 0) {
    throw new RangeError('Percentage inputs cannot be negative');
  }
  if (denominator === 0) {
    return null;
  }
  return roundDecimal((numerator / denominator) * 100, decimals);
}

/**
 * Computes garment hourly pace (pcs/hr) from positive total SAM minutes.
 * Returns null only when totalSam === 0; throws on negative or non-finite values.
 */
export function computeSamTargetPcsPerHour(
  totalSam: number,
  efficiencyPercent = 100,
): number | null {
  if (
    typeof totalSam !== 'number' ||
    typeof efficiencyPercent !== 'number' ||
    !Number.isFinite(totalSam) ||
    !Number.isFinite(efficiencyPercent)
  ) {
    throw new RangeError('SAM and efficiency inputs must be finite numbers');
  }
  if (totalSam < 0 || efficiencyPercent < 0) {
    throw new RangeError('SAM and efficiency inputs cannot be negative');
  }
  if (totalSam === 0) {
    return null;
  }
  return roundDecimal((60 / totalSam) * (efficiencyPercent / 100), 1);
}

/**
 * Computes operator-hour weighted line efficiency (%) without clamping genuine >100% performance.
 * Returns null when total available labour minutes across valid lines is zero.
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
    const ops = entry.presentOperators;
    const mins = entry.shiftMinutes;
    const eff = entry.efficiencyPercent;
    if (!Number.isFinite(ops) || !Number.isFinite(mins) || !Number.isFinite(eff)) {
      throw new RangeError('Workforce efficiency inputs must be finite numbers');
    }
    if (ops < 0 || mins < 0 || eff < 0) {
      throw new RangeError('Workforce operators, shift minutes, and efficiency cannot be negative');
    }
    if (ops === 0 || mins === 0) {
      continue;
    }
    const weight = ops * mins;
    weightedSum += weight * eff;
    totalMinutes += weight;
  }
  if (totalMinutes === 0) return null;
  return roundDecimal(weightedSum / totalMinutes, decimals);
}
