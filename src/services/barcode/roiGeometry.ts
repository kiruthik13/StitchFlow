export type ScannerMode = 'auto' | '1d' | '2d';

export interface Point2D {
  x: number;
  y: number;
}

export interface Rect2D {
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface Size2D {
  width: number;
  height: number;
}

export interface BarcodeCandidateGeometry {
  bounds?: {
    origin?: { x?: number; y?: number };
    size?: { width?: number; height?: number };
  };
  cornerPoints?: Array<{ x?: number; y?: number }>;
}

export type RoiContainmentStatus =
  | 'INSIDE_ROI'
  | 'OUTSIDE_ROI'
  | 'PARTIALLY_INSIDE_ROI'
  | 'INVALID_GEOMETRY';

export interface NormalizedRoiRect {
  left: number;
  top: number;
  width: number;
  height: number;
}

export interface RoiEvaluationResult {
  status: RoiContainmentStatus;
  polygon?: Point2D[];
  boundingBox?: Rect2D;
  centroid?: Point2D;
  reason: string;
}

function isFiniteNumber(v: unknown): v is number {
  return typeof v === 'number' && Number.isFinite(v);
}

export function isValidRect(rect: Rect2D | null | undefined): rect is Rect2D {
  return Boolean(
    rect &&
      isFiniteNumber(rect.x) &&
      isFiniteNumber(rect.y) &&
      isFiniteNumber(rect.width) &&
      isFiniteNumber(rect.height) &&
      rect.width > 0 &&
      rect.height > 0,
  );
}

/**
 * Compute adaptive ROI rectangle centered within the measured camera preview container.
 * Uses only measured preview dimensions (never hardcoded screen coordinates).
 */
export function computeAdaptiveRoiRect(
  previewSize: Size2D,
  mode: ScannerMode,
): Rect2D {
  const pw = Math.max(1, previewSize.width);
  const ph = Math.max(1, previewSize.height);

  let width: number;
  let height: number;

  if (mode === '1d') {
    width = Math.min(pw * 0.86, 360);
    height = Math.min(ph * 0.24, 150);
  } else if (mode === '2d') {
    const side = Math.min(pw * 0.72, ph * 0.44, 280);
    width = side;
    height = side;
  } else {
    width = Math.min(pw * 0.80, 320);
    height = Math.min(ph * 0.34, 240);
  }

  width = Math.max(80, Math.round(width));
  height = Math.max(80, Math.round(height));

  return {
    x: Math.round((pw - width) / 2),
    y: Math.round((ph - height) / 2),
    width,
    height,
  };
}

/**
 * Extract validated polygon & axis-aligned bounding box from Expo Camera / native barcode geometry.
 * Rejects missing, NaN, negative-dimension, or zero-area geometry.
 */
export function extractCandidatePolygon(
  geometry: BarcodeCandidateGeometry | null | undefined,
): { valid: boolean; polygon?: Point2D[]; boundingBox?: Rect2D; reason?: string } {
  if (!geometry) {
    return { valid: false, reason: 'Missing barcode geometry' };
  }

  const rawCorners = Array.isArray(geometry.cornerPoints) ? geometry.cornerPoints : [];
  if (rawCorners.length >= 3) {
    const validCorners: Point2D[] = [];
    for (const pt of rawCorners) {
      if (!pt || !isFiniteNumber(pt.x) || !isFiniteNumber(pt.y)) {
        return { valid: false, reason: 'Invalid non-finite cornerPoint coordinate' };
      }
      if (pt.x < 0 || pt.y < 0) {
        return { valid: false, reason: 'Negative cornerPoint coordinate' };
      }
      validCorners.push({ x: pt.x, y: pt.y });
    }
    const xs = validCorners.map((p) => p.x);
    const ys = validCorners.map((p) => p.y);
    const minX = Math.min(...xs);
    const maxX = Math.max(...xs);
    const minY = Math.min(...ys);
    const maxY = Math.max(...ys);
    if (maxX - minX <= 0 || maxY - minY <= 0) {
      return { valid: false, reason: 'Zero-area cornerPoints polygon' };
    }
    return {
      valid: true,
      polygon: validCorners,
      boundingBox: {
        x: minX,
        y: minY,
        width: maxX - minX,
        height: maxY - minY,
      },
    };
  }

  const origin = geometry.bounds?.origin;
  const size = geometry.bounds?.size;
  if (
    !origin ||
    !size ||
    !isFiniteNumber(origin.x) ||
    !isFiniteNumber(origin.y) ||
    !isFiniteNumber(size.width) ||
    !isFiniteNumber(size.height)
  ) {
    return { valid: false, reason: 'Missing or non-finite bounding box' };
  }
  if (origin.x < 0 || origin.y < 0 || size.width <= 0 || size.height <= 0) {
    return { valid: false, reason: 'Negative or zero-sized bounding box' };
  }

  const box: Rect2D = {
    x: origin.x,
    y: origin.y,
    width: size.width,
    height: size.height,
  };
  return {
    valid: true,
    polygon: [
      { x: box.x, y: box.y },
      { x: box.x + box.width, y: box.y },
      { x: box.x + box.width, y: box.y + box.height },
      { x: box.x, y: box.y + box.height },
    ],
    boundingBox: box,
  };
}

function rectsIntersect(a: Rect2D, b: Rect2D): boolean {
  return (
    a.x < b.x + b.width &&
    a.x + a.width > b.x &&
    a.y < b.y + b.height &&
    a.y + a.height > b.y
  );
}

function pointInRect(pt: Point2D, rect: Rect2D, tolerancePx = 0): boolean {
  return (
    pt.x >= rect.x - tolerancePx &&
    pt.x <= rect.x + rect.width + tolerancePx &&
    pt.y >= rect.y - tolerancePx &&
    pt.y <= rect.y + rect.height + tolerancePx
  );
}

/**
 * Strict ROI polygon containment check.
 * - All polygon vertices inside ROI -> INSIDE_ROI
 * - Bounding box disjoint from ROI -> OUTSIDE_ROI (ignored)
 * - Intersects ROI without full containment -> PARTIALLY_INSIDE_ROI (rejected, wait for centering)
 */
export function evaluateCandidateInRoi(
  geometry: BarcodeCandidateGeometry | null | undefined,
  roiRect: Rect2D | null | undefined,
  options?: { tolerancePx?: number },
): RoiEvaluationResult {
  if (!isValidRect(roiRect)) {
    return {
      status: 'INVALID_GEOMETRY',
      reason: 'Measured ROI rectangle is not ready',
    };
  }

  const extracted = extractCandidatePolygon(geometry);
  if (!extracted.valid || !extracted.polygon || !extracted.boundingBox) {
    return {
      status: 'INVALID_GEOMETRY',
      reason: extracted.reason ?? 'Invalid barcode geometry',
    };
  }

  const tolerance = options?.tolerancePx ?? 0;
  const allInside = extracted.polygon.every((pt) => pointInRect(pt, roiRect, tolerance));
  const centroid: Point2D = {
    x: extracted.polygon.reduce((sum, p) => sum + p.x, 0) / extracted.polygon.length,
    y: extracted.polygon.reduce((sum, p) => sum + p.y, 0) / extracted.polygon.length,
  };

  if (allInside) {
    return {
      status: 'INSIDE_ROI',
      polygon: extracted.polygon,
      boundingBox: extracted.boundingBox,
      centroid,
      reason: 'Barcode completely inside ROI',
    };
  }

  if (rectsIntersect(extracted.boundingBox, roiRect)) {
    return {
      status: 'PARTIALLY_INSIDE_ROI',
      polygon: extracted.polygon,
      boundingBox: extracted.boundingBox,
      centroid,
      reason: 'Barcode is partially inside ROI',
    };
  }

  return {
    status: 'OUTSIDE_ROI',
    polygon: extracted.polygon,
    boundingBox: extracted.boundingBox,
    centroid,
    reason: 'Barcode is outside ROI',
  };
}

/**
 * Convert a preview-space ROI rectangle into normalized [0..1] coordinates
 * relative to the captured image, accounting for CameraView aspect-fill (cover) cropping.
 */
export function mapPreviewRoiToNormalizedImageRoi(
  roiRect: Rect2D,
  previewSize: Size2D,
  imageSize?: Size2D,
): NormalizedRoiRect {
  if (!isValidRect(roiRect) || previewSize.width <= 0 || previewSize.height <= 0) {
    return { left: 0.1, top: 0.25, width: 0.8, height: 0.5 };
  }

  if (!imageSize || imageSize.width <= 0 || imageSize.height <= 0) {
    const left = Math.max(0, Math.min(1, roiRect.x / previewSize.width));
    const top = Math.max(0, Math.min(1, roiRect.y / previewSize.height));
    const right = Math.max(left, Math.min(1, (roiRect.x + roiRect.width) / previewSize.width));
    const bottom = Math.max(top, Math.min(1, (roiRect.y + roiRect.height) / previewSize.height));
    return {
      left,
      top,
      width: Math.max(0.01, right - left),
      height: Math.max(0.01, bottom - top),
    };
  }

  // CameraView uses aspect-fill (cover) scaling inside previewSize
  const scale = Math.max(previewSize.width / imageSize.width, previewSize.height / imageSize.height);
  const renderedW = imageSize.width * scale;
  const renderedH = imageSize.height * scale;
  const offsetX = (renderedW - previewSize.width) / 2;
  const offsetY = (renderedH - previewSize.height) / 2;

  const imgLeft = Math.max(0, Math.min(imageSize.width, (roiRect.x + offsetX) / scale));
  const imgTop = Math.max(0, Math.min(imageSize.height, (roiRect.y + offsetY) / scale));
  const imgRight = Math.max(imgLeft, Math.min(imageSize.width, (roiRect.x + roiRect.width + offsetX) / scale));
  const imgBottom = Math.max(imgTop, Math.min(imageSize.height, (roiRect.y + roiRect.height + offsetY) / scale));

  return {
    left: imgLeft / imageSize.width,
    top: imgTop / imageSize.height,
    width: Math.max(0.01, (imgRight - imgLeft) / imageSize.width),
    height: Math.max(0.01, (imgBottom - imgTop) / imageSize.height),
  };
}
