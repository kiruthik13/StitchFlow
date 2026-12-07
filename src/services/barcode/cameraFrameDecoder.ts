import { NativeModules, Platform } from 'react-native';
import {
  decodePharmacode2TrackFromGrayscale,
  decodeSpecializedFromGrayscale,
  rgbaToGrayscale,
  SpecializedDecodeResult,
} from './specialized1dDecoder';

import {
  mapPreviewRoiToNormalizedImageRoi,
  NormalizedRoiRect,
  Rect2D,
  ScannerMode,
  Size2D,
} from './roiGeometry';

export interface NativeZxingResult {
  decoded: boolean;
  text?: string;
  format?: string;
  decoder?: string;
  errorCode?: string;
  reason?: string;
  candidateCount?: number;
  cornerPoints?: Array<{ x: number; y: number }>;
  processingDurationMs?: number;
  roiGrayscaleBase64?: string;
  roiWidth?: number;
  roiHeight?: number;
}

export interface NativeBarcodeCapabilities {
  available: boolean;
  decoder: string;
  zxingVersion?: string;
  errorCode?: string;
  reason?: string;
  formats: string[];
}

interface StitchFlowBarcodeNativeModule {
  decodeImageFile(uri: string): Promise<NativeZxingResult>;
  decodeOrExtractRoi(
    uri: string,
    includeRoi: boolean,
    roiLeft?: number,
    roiTop?: number,
    roiWidth?: number,
    roiHeight?: number,
    scannerMode?: string,
  ): Promise<NativeZxingResult>;
  getCapabilities?: () => Promise<NativeBarcodeCapabilities>;
}

function getNativeBarcodeModule(): StitchFlowBarcodeNativeModule | undefined {
  if (Platform.OS !== 'android') return undefined;
  return NativeModules?.StitchFlowBarcode as StitchFlowBarcodeNativeModule | undefined;
}

export function isNativeBarcodeDecoderAvailable(): boolean {
  const mod = getNativeBarcodeModule();
  return Boolean(mod && (mod.decodeOrExtractRoi || mod.decodeImageFile));
}

export async function getNativeBarcodeCapabilities(): Promise<NativeBarcodeCapabilities> {
  const mod = getNativeBarcodeModule();
  if (!mod) {
    return { available: false, decoder: 'none', formats: [] };
  }
  if (mod.getCapabilities) {
    try {
      return await mod.getCapabilities();
    } catch (err) {
      return {
        available: false,
        decoder: 'zxing-cpp',
        errorCode: 'NATIVE_DECODER_INITIALIZATION_FAILED',
        reason: err instanceof Error ? err.message : 'Unable to query native capabilities',
        formats: [],
      };
    }
  }
  return {
    available: false,
    decoder: 'zxing-cpp',
    errorCode: 'NATIVE_DECODER_INITIALIZATION_FAILED',
    reason: 'Native capabilities method unavailable in this build',
    formats: [],
  };
}

function base64ToUint8Array(b64: string): Uint8Array {
  const chars = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';
  const clean = b64.replace(/=+$/, '');
  const out = new Uint8Array(Math.floor((clean.length * 3) / 4));
  let p = 0;
  for (let i = 0; i < clean.length; i += 4) {
    const a = chars.indexOf(clean[i]);
    const b = chars.indexOf(clean[i + 1]);
    const c = i + 2 < clean.length ? chars.indexOf(clean[i + 2]) : 0;
    const d = i + 3 < clean.length ? chars.indexOf(clean[i + 3]) : 0;
    const n = (a << 18) | (b << 12) | (c << 6) | d;
    out[p++] = (n >> 16) & 0xff;
    if (i + 2 < clean.length && p < out.length) out[p++] = (n >> 8) & 0xff;
    if (i + 3 < clean.length && p < out.length) out[p++] = n & 0xff;
  }
  return out;
}

export type FrameDecodeErrorCode =
  | 'DECODER_UNAVAILABLE'
  | 'NATIVE_DECODER_UNAVAILABLE'
  | 'NATIVE_DECODER_INITIALIZATION_FAILED'
  | 'NATIVE_DECODER_FAILED'
  | 'CAMERA_CAPTURE_FAILED'
  | 'IMAGE_FILE_UNREADABLE'
  | 'INVALID_IMAGE_DIMENSIONS'
  | 'ROI_EXTRACTION_FAILED'
  | 'MULTIPLE_BARCODES_IN_ROI'
  | 'BARCODE_PARTIALLY_INSIDE_ROI'
  | 'MICRO_QR_NOT_DETECTED'
  | 'BARCODE_NOT_DETECTED';

export interface CameraFrameDecodeOutcome {
  decoded: boolean;
  rawText?: string;
  symbology?: string;
  decoder?: 'zxing-cpp' | 'stitchflow-1d-cv';
  decoderTier?: 'tier2' | 'tier3';
  checksumValid?: boolean;
  candidateCount?: number;
  errorCode?: FrameDecodeErrorCode;
  processingDurationMs?: number;
  reason?: string;
}

const NATIVE_ERROR_CODES = new Set<string>([
  'CAMERA_CAPTURE_FAILED',
  'IMAGE_FILE_UNREADABLE',
  'INVALID_IMAGE_DIMENSIONS',
  'ROI_EXTRACTION_FAILED',
  'MULTIPLE_BARCODES_IN_ROI',
  'BARCODE_PARTIALLY_INSIDE_ROI',
  'NATIVE_DECODER_UNAVAILABLE',
  'NATIVE_DECODER_INITIALIZATION_FAILED',
  'NATIVE_DECODER_FAILED',
  'MICRO_QR_NOT_DETECTED',
  'BARCODE_NOT_DETECTED',
]);

/**
 * Tier 2 -> Tier 3 fallback pipeline for an explicitly captured CameraView frame URI.
 * 1. Maps preview ROI to captured image ROI (accounting for aspect-fill & orientation).
 * 2. Invokes native ZXing-C++ (`StitchFlowBarcode.decodeOrExtractRoi`) with strict ROI containment & multi-candidate checks.
 * 3. Falls back to Tier 3 specialized 1D/2T CV decoder strictly on the cropped ROI buffer.
 */
export async function decodeCapturedCameraFrame(
  imageUri: string,
  options?: {
    allowPharmacode?: boolean;
    roiRect?: Rect2D;
    previewSize?: Size2D;
    imageSize?: Size2D;
    scannerMode?: ScannerMode;
    rgbaBuffer?: { data: Uint8Array; width: number; height: number };
  },
): Promise<CameraFrameDecodeOutcome> {
  const startedAt = Date.now();
  const nativeMod = getNativeBarcodeModule();
  let nativeRoi: { gray: Uint8Array; width: number; height: number } | undefined;
  let nativeError: string | undefined;
  let nativeTerminalErrorCode: FrameDecodeErrorCode | undefined;

  const normRoi: NormalizedRoiRect =
    options?.roiRect && options?.previewSize
      ? mapPreviewRoiToNormalizedImageRoi(options.roiRect, options.previewSize, options.imageSize)
      : { left: 0.1, top: 0.25, width: 0.8, height: 0.5 };

  if (nativeMod?.decodeOrExtractRoi || nativeMod?.decodeImageFile) {
    try {
      const nativeRes = nativeMod.decodeOrExtractRoi
        ? nativeMod.decodeOrExtractRoi.length >= 7
          ? await nativeMod.decodeOrExtractRoi(
              imageUri,
              true,
              normRoi.left,
              normRoi.top,
              normRoi.width,
              normRoi.height,
              options?.scannerMode ?? 'auto',
            )
          : await nativeMod.decodeOrExtractRoi(imageUri, true)
        : await nativeMod.decodeImageFile(imageUri);

      if (nativeRes.decoded && nativeRes.text) {
        return {
          decoded: true,
          rawText: nativeRes.text,
          symbology: nativeRes.format ?? 'ZXING_EXTENDED',
          decoder: 'zxing-cpp',
          decoderTier: 'tier2',
          processingDurationMs: nativeRes.processingDurationMs ?? Date.now() - startedAt,
        };
      }

      const errCode = nativeRes.errorCode;
      if (
        errCode === 'IMAGE_FILE_UNREADABLE' ||
        errCode === 'INVALID_IMAGE_DIMENSIONS' ||
        errCode === 'ROI_EXTRACTION_FAILED' ||
        errCode === 'CAMERA_CAPTURE_FAILED' ||
        errCode === 'MULTIPLE_BARCODES_IN_ROI' ||
        errCode === 'BARCODE_PARTIALLY_INSIDE_ROI' ||
        errCode === 'NATIVE_DECODER_INITIALIZATION_FAILED' ||
        errCode === 'NATIVE_DECODER_FAILED'
      ) {
        return {
          decoded: false,
          errorCode: errCode,
          candidateCount: nativeRes.candidateCount,
          processingDurationMs: nativeRes.processingDurationMs ?? Date.now() - startedAt,
          reason: nativeRes.reason ?? 'Native ROI barcode decode failed',
        };
      }

      if (errCode && NATIVE_ERROR_CODES.has(errCode)) {
        nativeTerminalErrorCode = errCode as FrameDecodeErrorCode;
      }

      if (nativeRes.roiGrayscaleBase64 && nativeRes.roiWidth && nativeRes.roiHeight) {
        nativeRoi = {
          gray: base64ToUint8Array(nativeRes.roiGrayscaleBase64),
          width: nativeRes.roiWidth,
          height: nativeRes.roiHeight,
        };
      }
    } catch (err) {
      nativeError = err instanceof Error ? err.message : 'Native barcode decode failed';
    }
  }

  const graySource = nativeRoi
    ? nativeRoi
    : options?.rgbaBuffer
      ? {
        gray: rgbaToGrayscale(options.rgbaBuffer.data, options.rgbaBuffer.width, options.rgbaBuffer.height),
        width: options.rgbaBuffer.width,
        height: options.rgbaBuffer.height,
      }
      : undefined;

  if (graySource) {
    const res: SpecializedDecodeResult = decodeSpecializedFromGrayscale(
      graySource.gray,
      graySource.width,
      graySource.height,
      { allowPharmacode: options?.allowPharmacode },
    );
    if (res.decoded && res.value) {
      return {
        decoded: true,
        rawText: res.value,
        symbology: res.symbology,
        decoder: 'stitchflow-1d-cv',
        decoderTier: 'tier3',
        checksumValid: res.checksumValid,
        processingDurationMs: Date.now() - startedAt,
      };
    }
    if (options?.allowPharmacode) {
      const p2t = decodePharmacode2TrackFromGrayscale(graySource.gray, graySource.width, graySource.height);
      if (p2t?.decoded && p2t.value) {
        return {
          decoded: true,
          rawText: p2t.value,
          symbology: p2t.symbology,
          decoder: 'stitchflow-1d-cv',
          decoderTier: 'tier3',
          processingDurationMs: Date.now() - startedAt,
        };
      }
    }
    return {
      decoded: false,
      errorCode: nativeTerminalErrorCode ?? 'BARCODE_NOT_DETECTED',
      processingDurationMs: Date.now() - startedAt,
      reason: res.reason ?? 'No extended or specialized barcode detected in ROI',
    };
  }

  if (nativeError) {
    return {
      decoded: false,
      errorCode: 'NATIVE_DECODER_FAILED',
      processingDurationMs: Date.now() - startedAt,
      reason: nativeError,
    };
  }

  return {
    decoded: false,
    errorCode: nativeMod ? (nativeTerminalErrorCode ?? 'BARCODE_NOT_DETECTED') : 'DECODER_UNAVAILABLE',
    processingDurationMs: Date.now() - startedAt,
    reason: nativeMod
      ? 'No extended or specialized barcode detected in ROI'
      : 'Extended native ZXing decoder is only available in custom EAS Android builds (preview-arm64 / production). Live Expo Camera scanning remains active.',
  };
}
