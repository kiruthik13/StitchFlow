import {
  BarcodeCandidateGeometry,
  evaluateCandidateInRoi,
  Point2D,
  Rect2D,
} from './roiGeometry';

export interface OpticalCandidateInput {
  rawPayload: string;
  symbology?: string;
  geometry?: BarcodeCandidateGeometry | null;
  observedAtMs?: number;
}

export interface EvaluatedCandidate extends OpticalCandidateInput {
  centroid: Point2D;
  spatialKey: string;
}

export type MultiCandidateDecision =
  | { action: 'IGNORE_OUTSIDE_ROI'; reason: string }
  | { action: 'WAIT_POSITIONING'; errorCode: 'BARCODE_PARTIALLY_INSIDE_ROI'; reason: string }
  | { action: 'REJECT_INVALID_GEOMETRY'; errorCode: 'INVALID_BARCODE_GEOMETRY'; reason: string }
  | {
      action: 'REJECT_MULTIPLE_IN_ROI';
      errorCode: 'MULTIPLE_BARCODES_IN_ROI';
      candidateCount: number;
      reason: string;
    }
  | {
      action: 'ACCEPT_SINGLE';
      candidate: EvaluatedCandidate;
    };

/**
 * Compute a spatial key combining exact payload + quantized ROI position bucket
 * so two distinct physical labels with identical payloads are never merged into one.
 */
export function buildPhysicalCandidateKey(
  rawPayload: string,
  centroid: Point2D,
  bucketPx = 36,
): string {
  const bx = Math.round(centroid.x / bucketPx);
  const by = Math.round(centroid.y / bucketPx);
  return `${rawPayload}::${bx},${by}`;
}

/**
 * Evaluate a set of candidates from a single decoded frame (e.g. native ZXing-C++)
 * strictly against the measured ROI rectangle.
 */
export function evaluateFrameCandidatesInRoi(
  candidates: OpticalCandidateInput[],
  roiRect: Rect2D,
  options?: { tolerancePx?: number; bucketPx?: number },
): MultiCandidateDecision {
  const insideCandidates: EvaluatedCandidate[] = [];
  const insideKeys = new Set<string>();
  let partialCount = 0;
  let invalidCount = 0;

  for (const item of candidates) {
    if (!item.rawPayload || !item.rawPayload.trim()) continue;
    const evalRes = evaluateCandidateInRoi(item.geometry, roiRect, {
      tolerancePx: options?.tolerancePx ?? 0,
    });

    if (evalRes.status === 'OUTSIDE_ROI') {
      continue;
    }
    if (evalRes.status === 'PARTIALLY_INSIDE_ROI') {
      partialCount += 1;
      continue;
    }
    if (evalRes.status === 'INVALID_GEOMETRY' || !evalRes.centroid) {
      invalidCount += 1;
      continue;
    }

    const key = buildPhysicalCandidateKey(
      item.rawPayload,
      evalRes.centroid,
      options?.bucketPx ?? 36,
    );
    if (!insideKeys.has(key)) {
      insideKeys.add(key);
      insideCandidates.push({
        ...item,
        centroid: evalRes.centroid,
        spatialKey: key,
      });
    }
  }

  if (insideCandidates.length >= 2) {
    return {
      action: 'REJECT_MULTIPLE_IN_ROI',
      errorCode: 'MULTIPLE_BARCODES_IN_ROI',
      candidateCount: insideCandidates.length,
      reason: 'Position only one barcode inside the frame.',
    };
  }

  if (insideCandidates.length === 1) {
    return {
      action: 'ACCEPT_SINGLE',
      candidate: insideCandidates[0],
    };
  }

  if (partialCount > 0) {
    return {
      action: 'WAIT_POSITIONING',
      errorCode: 'BARCODE_PARTIALLY_INSIDE_ROI',
      reason: 'Center the entire barcode inside the frame.',
    };
  }

  if (invalidCount > 0) {
    return {
      action: 'REJECT_INVALID_GEOMETRY',
      errorCode: 'INVALID_BARCODE_GEOMETRY',
      reason: 'Barcode bounding geometry could not be verified inside the frame.',
    };
  }

  return {
    action: 'IGNORE_OUTSIDE_ROI',
    reason: 'No barcode inside ROI',
  };
}

/**
 * Stateful burst aggregator for Expo Camera per-barcode callbacks.
 * Collects INSIDE_ROI candidates over a short window (default 180ms) before accepting,
 * ensuring multiple physical barcodes in the ROI are rejected instead of racing on callback order.
 */
export class LiveRoiCandidateCollector {
  private readonly windowMs: number;
  private readonly bucketPx: number;
  private readonly tolerancePx: number;
  private burstStartedAt = 0;
  private candidates = new Map<string, EvaluatedCandidate>();
  private lastAcceptedKey = '';
  private lastAcceptedAt = 0;
  private readonly duplicateCooldownMs: number;

  constructor(options?: {
    windowMs?: number;
    bucketPx?: number;
    tolerancePx?: number;
    duplicateCooldownMs?: number;
  }) {
    this.windowMs = options?.windowMs ?? 180;
    this.bucketPx = options?.bucketPx ?? 36;
    this.tolerancePx = options?.tolerancePx ?? 2;
    this.duplicateCooldownMs = options?.duplicateCooldownMs ?? 1500;
  }

  resetBurst(): void {
    this.burstStartedAt = 0;
    this.candidates.clear();
  }

  clearAll(): void {
    this.resetBurst();
    this.lastAcceptedKey = '';
    this.lastAcceptedAt = 0;
  }

  shouldSuppressDuplicate(rawPayload: string, nowMs = Date.now()): boolean {
    if (!this.lastAcceptedKey) return false;
    return (
      this.lastAcceptedKey === rawPayload &&
      nowMs - this.lastAcceptedAt < this.duplicateCooldownMs
    );
  }

  markAccepted(rawPayload: string, nowMs = Date.now()): void {
    this.lastAcceptedKey = rawPayload;
    this.lastAcceptedAt = nowMs;
    this.resetBurst();
  }

  /**
   * Process one Expo Camera callback immediately against ROI.
   * Returns immediate rejection/ignore decisions synchronously, or queues INSIDE_ROI candidates
   * until the burst window elapses and finalizeBurst() is called.
   */
  ingest(
    input: OpticalCandidateInput,
    roiRect: Rect2D,
    nowMs = Date.now(),
  ): MultiCandidateDecision | { action: 'BUFFERING'; count: number } {
    const evalRes = evaluateCandidateInRoi(input.geometry, roiRect, {
      tolerancePx: this.tolerancePx,
    });

    if (evalRes.status === 'OUTSIDE_ROI') {
      return { action: 'IGNORE_OUTSIDE_ROI', reason: evalRes.reason };
    }
    if (evalRes.status === 'PARTIALLY_INSIDE_ROI') {
      return {
        action: 'WAIT_POSITIONING',
        errorCode: 'BARCODE_PARTIALLY_INSIDE_ROI',
        reason: 'Center the entire barcode inside the frame.',
      };
    }
    if (evalRes.status === 'INVALID_GEOMETRY' || !evalRes.centroid) {
      return {
        action: 'REJECT_INVALID_GEOMETRY',
        errorCode: 'INVALID_BARCODE_GEOMETRY',
        reason: evalRes.reason,
      };
    }

    if (this.burstStartedAt === 0 || nowMs - this.burstStartedAt > this.windowMs) {
      this.burstStartedAt = nowMs;
      this.candidates.clear();
    }

    const spatialKey = buildPhysicalCandidateKey(
      input.rawPayload,
      evalRes.centroid,
      this.bucketPx,
    );
    this.candidates.set(spatialKey, {
      ...input,
      centroid: evalRes.centroid,
      spatialKey,
      observedAtMs: nowMs,
    });

    if (this.candidates.size >= 2) {
      const count = this.candidates.size;
      this.resetBurst();
      return {
        action: 'REJECT_MULTIPLE_IN_ROI',
        errorCode: 'MULTIPLE_BARCODES_IN_ROI',
        candidateCount: count,
        reason: 'Position only one barcode inside the frame.',
      };
    }

    return { action: 'BUFFERING', count: this.candidates.size };
  }

  finalizeBurst(): MultiCandidateDecision {
    if (this.candidates.size >= 2) {
      const count = this.candidates.size;
      this.resetBurst();
      return {
        action: 'REJECT_MULTIPLE_IN_ROI',
        errorCode: 'MULTIPLE_BARCODES_IN_ROI',
        candidateCount: count,
        reason: 'Position only one barcode inside the frame.',
      };
    }
    if (this.candidates.size === 1) {
      const [only] = Array.from(this.candidates.values());
      this.resetBurst();
      return { action: 'ACCEPT_SINGLE', candidate: only };
    }
    this.resetBurst();
    return { action: 'IGNORE_OUTSIDE_ROI', reason: 'No eligible candidate in burst' };
  }
}
