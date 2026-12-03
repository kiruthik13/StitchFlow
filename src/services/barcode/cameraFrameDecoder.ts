import { NativeModules, Platform } from 'react-native';
import {
  decodePharmacode2TrackFromGrayscale,
  decodeSpecializedFromGrayscale,
  rgbaToGrayscale,
  SpecializedDecodeResult,
} from './specialized1dDecoder';

export interface NativeZxingResult {
  decoded: boolean;
  text?: string;
  format?: string;
  decoder?: string;
  errorCode?: string;
  reason?: string;
  processingDurationMs?: number;
  roiGrayscaleBase64?: string;
  roiWidth?: number;
  roiHeight?: number;
}

export interface NativeBarcodeCapabilities {
  available: boolean;
  decoder: string;
  zxingVersion?: string;
  formats: string[];
}

interface StitchFlowBarcodeNativeModule {
  decodeImageFile(uri: string): Promise<NativeZxingResult>;
  decodeOrExtractRoi(uri: string, includeRoi: boolean): Promise<NativeZxingResult>;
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
    } catch {
      // Fallback to presence detection if older native binary lacks getCapabilities
    }
  }
  return {
    available: Boolean(mod.decodeOrExtractRoi || mod.decodeImageFile),
    decoder: 'zxing-cpp',
    formats: [
      'MICRO_QR_CODE',
      'DATA_BAR',
      'DATA_BAR_EXPANDED',
      'QR_CODE',
      'DATA_MATRIX',
      'AZTEC',
      'PDF_417',
      'CODE_128',
      'CODE_39',
      'CODE_93',
      'ITF',
      'EAN_13',
      'EAN_8',
      'UPC_A',
      'UPC_E',
      'CODABAR',
    ],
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

export interface CameraFrameDecodeOutcome {
  decoded: boolean;
  rawText?: string;
  symbology?: string;
  decoder?: 'zxing-cpp' | 'stitchflow-1d-cv';
  decoderTier?: 'tier2' | 'tier3';
  checksumValid?: boolean;
  errorCode?: 'DECODER_UNAVAILABLE' | 'CAMERA_CAPTURE_FAILED' | 'BARCODE_NOT_DETECTED';
  processingDurationMs?: number;
  reason?: string;
}

/**
 * Tier 2 -> Tier 3 fallback pipeline for an explicitly captured CameraView frame URI.
 * 1. Invokes native ZXing-C++ (`StitchFlowBarcode.decodeOrExtractRoi`) with EXIF rotation & bounded ROI.
 * 2. Falls back to Tier 3 specialized 1D/2T CV decoder using the native grayscale ROI buffer or passed RGBA buffer.
 */
export async function decodeCapturedCameraFrame(
  imageUri: string,
  options?: {
    allowPharmacode?: boolean;
    rgbaBuffer?: { data: Uint8Array; width: number; height: number };
  },
): Promise<CameraFrameDecodeOutcome> {
  const startedAt = Date.now();
  const nativeMod = getNativeBarcodeModule();
  let nativeRoi: { gray: Uint8Array; width: number; height: number } | undefined;
  let nativeError: string | undefined;

  if (nativeMod?.decodeOrExtractRoi || nativeMod?.decodeImageFile) {
    try {
      const nativeRes = nativeMod.decodeOrExtractRoi
        ? await nativeMod.decodeOrExtractRoi(imageUri, true)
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
      if (nativeRes.errorCode === 'CAMERA_CAPTURE_FAILED') {
        return {
          decoded: false,
          errorCode: 'CAMERA_CAPTURE_FAILED',
          processingDurationMs: Date.now() - startedAt,
          reason: nativeRes.reason ?? 'Captured camera frame could not be read',
        };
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
      errorCode: 'BARCODE_NOT_DETECTED',
      processingDurationMs: Date.now() - startedAt,
      reason: res.reason ?? 'No extended or specialized barcode detected in frame',
    };
  }

  if (nativeError) {
    return {
      decoded: false,
      errorCode: 'CAMERA_CAPTURE_FAILED',
      processingDurationMs: Date.now() - startedAt,
      reason: nativeError,
    };
  }

  return {
    decoded: false,
    errorCode: nativeMod ? 'BARCODE_NOT_DETECTED' : 'DECODER_UNAVAILABLE',
    processingDurationMs: Date.now() - startedAt,
    reason: nativeMod
      ? 'No extended or specialized barcode detected in frame'
      : 'Extended native ZXing decoder is only available in custom EAS Android builds (preview-test-arm64 / production). Live Tier 1 ML Kit scanning remains active.',
  };
}
