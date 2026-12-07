import { Platform } from 'react-native';
import Constants from 'expo-constants';
import { ApiError } from '../api/apiClient';

export type ScannerState =
  | 'IDLE'
  | 'CAMERA_PERMISSION_REQUIRED'
  | 'CAMERA_INITIALIZING'
  | 'SCANNING_ACTIVE'
  | 'FRAME_DECODING'
  | 'BARCODE_DECODED'
  | 'RESOLVING_SERVER'
  | 'RESOLVED_ENTITY'
  | 'BARCODE_UNREGISTERED'
  | 'SCAN_ERROR';

export type ScannerErrorCode =
  | 'CAMERA_PERMISSION_DENIED'
  | 'CAMERA_NOT_READY'
  | 'CAMERA_INITIALIZATION_TIMEOUT'
  | 'CAMERA_CAPTURE_FAILED'
  | 'IMAGE_FILE_UNREADABLE'
  | 'INVALID_IMAGE_DIMENSIONS'
  | 'ROI_EXTRACTION_FAILED'
  | 'INVALID_BARCODE_GEOMETRY'
  | 'BARCODE_OUTSIDE_ROI'
  | 'BARCODE_PARTIALLY_INSIDE_ROI'
  | 'MULTIPLE_BARCODES_IN_ROI'
  | 'NATIVE_DECODER_UNAVAILABLE'
  | 'NATIVE_DECODER_INITIALIZATION_FAILED'
  | 'NATIVE_DECODER_FAILED'
  | 'MICRO_QR_NOT_DETECTED'
  | 'DECODER_UNAVAILABLE'
  | 'BARCODE_NOT_DETECTED'
  | 'UNSUPPORTED_BARCODE_FORMAT'
  | 'INVALID_BARCODE_PAYLOAD'
  | 'INVALID_CHECKSUM'
  | 'BARCODE_RESOLUTION_FAILED'
  | 'BARCODE_NOT_RESOLVED'
  | 'NETWORK_UNAVAILABLE'
  | 'SESSION_EXPIRED'
  | 'ACCESS_DENIED'
  | 'SERVER_ERROR'
  | 'PRODUCTION_UPDATE_FAILED';

export interface ScannerDiagnosticEntry {
  timestamp: string;
  state: ScannerState;
  errorCode?: ScannerErrorCode;
  decoderTier?: string;
  symbology?: string;
  inputSource?: string;
  httpStatus?: number;
  requestId?: string;
  processingDurationMs?: number;
  deviceModel: string;
  osVersion: string;
  appVersion: string;
  summary: string;
}

const MAX_DIAGNOSTIC_ENTRIES = 40;
const diagnosticBuffer: ScannerDiagnosticEntry[] = [];

const ERROR_TRANSLATION_KEYS: Record<ScannerErrorCode, string> = {
  CAMERA_PERMISSION_DENIED: 'errors:cameraPermissionDenied',
  CAMERA_NOT_READY: 'errors:cameraNotReady',
  CAMERA_INITIALIZATION_TIMEOUT: 'errors:cameraInitializationTimeout',
  CAMERA_CAPTURE_FAILED: 'errors:cameraCaptureFailed',
  IMAGE_FILE_UNREADABLE: 'errors:imageFileUnreadable',
  INVALID_IMAGE_DIMENSIONS: 'errors:invalidImageDimensions',
  ROI_EXTRACTION_FAILED: 'errors:roiExtractionFailed',
  INVALID_BARCODE_GEOMETRY: 'errors:invalidBarcodeGeometry',
  BARCODE_OUTSIDE_ROI: 'errors:barcodeOutsideRoi',
  BARCODE_PARTIALLY_INSIDE_ROI: 'errors:barcodePartiallyInsideRoi',
  MULTIPLE_BARCODES_IN_ROI: 'errors:multipleBarcodesInRoi',
  NATIVE_DECODER_UNAVAILABLE: 'errors:nativeDecoderUnavailable',
  NATIVE_DECODER_INITIALIZATION_FAILED: 'errors:nativeDecoderInitFailed',
  NATIVE_DECODER_FAILED: 'errors:nativeDecoderFailed',
  MICRO_QR_NOT_DETECTED: 'errors:microQrNotDetected',
  DECODER_UNAVAILABLE: 'errors:decoderUnavailable',
  BARCODE_NOT_DETECTED: 'errors:barcodeNotDetected',
  UNSUPPORTED_BARCODE_FORMAT: 'errors:unsupportedBarcodeFormat',
  INVALID_BARCODE_PAYLOAD: 'errors:invalidBarcodePayload',
  INVALID_CHECKSUM: 'errors:invalidBarcodeChecksum',
  BARCODE_RESOLUTION_FAILED: 'errors:barcodeResolutionFailed',
  BARCODE_NOT_RESOLVED: 'errors:barcodeNotResolved',
  NETWORK_UNAVAILABLE: 'errors:networkUnavailable',
  SESSION_EXPIRED: 'errors:sessionExpired',
  ACCESS_DENIED: 'errors:accessDenied',
  SERVER_ERROR: 'errors:serverUnavailable',
  PRODUCTION_UPDATE_FAILED: 'errors:productionUpdateFailed',
};

export function getScannerErrorTranslationKey(code: ScannerErrorCode): string {
  return ERROR_TRANSLATION_KEYS[code] ?? 'errors:scanFailed';
}

export function classifyResolutionError(error: unknown): {
  errorCode: ScannerErrorCode;
  translationKey: string;
  httpStatus?: number;
  requestId?: string;
  serverCode?: string;
} {
  if (error instanceof ApiError) {
    if (error.statusCode === 0 || error.errorCode === 'ERR_REQUEST_TIMEOUT') {
      return {
        errorCode: 'NETWORK_UNAVAILABLE',
        translationKey: getScannerErrorTranslationKey('NETWORK_UNAVAILABLE'),
        httpStatus: error.statusCode,
        requestId: error.requestId,
        serverCode: error.errorCode,
      };
    }
    if (error.statusCode === 401) {
      return {
        errorCode: 'SESSION_EXPIRED',
        translationKey: getScannerErrorTranslationKey('SESSION_EXPIRED'),
        httpStatus: error.statusCode,
        requestId: error.requestId,
        serverCode: error.errorCode,
      };
    }
    if (error.statusCode === 403) {
      return {
        errorCode: 'ACCESS_DENIED',
        translationKey: getScannerErrorTranslationKey('ACCESS_DENIED'),
        httpStatus: error.statusCode,
        requestId: error.requestId,
        serverCode: error.errorCode,
      };
    }
    if (error.statusCode === 404) {
      return {
        errorCode: 'BARCODE_NOT_RESOLVED',
        translationKey: getScannerErrorTranslationKey('BARCODE_NOT_RESOLVED'),
        httpStatus: error.statusCode,
        requestId: error.requestId,
        serverCode: error.errorCode,
      };
    }
    if (error.statusCode === 400 || error.statusCode === 422) {
      return {
        errorCode: 'INVALID_BARCODE_PAYLOAD',
        translationKey: getScannerErrorTranslationKey('INVALID_BARCODE_PAYLOAD'),
        httpStatus: error.statusCode,
        requestId: error.requestId,
        serverCode: error.errorCode,
      };
    }
    if (error.statusCode >= 500) {
      return {
        errorCode: 'SERVER_ERROR',
        translationKey: getScannerErrorTranslationKey('SERVER_ERROR'),
        httpStatus: error.statusCode,
        requestId: error.requestId,
        serverCode: error.errorCode,
      };
    }
    return {
      errorCode: 'BARCODE_NOT_RESOLVED',
      translationKey: getScannerErrorTranslationKey('BARCODE_NOT_RESOLVED'),
      httpStatus: error.statusCode,
      requestId: error.requestId,
      serverCode: error.errorCode,
    };
  }

  return {
    errorCode: 'NETWORK_UNAVAILABLE',
    translationKey: getScannerErrorTranslationKey('NETWORK_UNAVAILABLE'),
  };
}

export function classifyProductionUpdateError(error: unknown): {
  errorCode: ScannerErrorCode;
  translationKey: string;
  httpStatus?: number;
  requestId?: string;
} {
  if (error instanceof ApiError) {
    if (error.statusCode === 0 || error.errorCode === 'ERR_REQUEST_TIMEOUT') {
      return {
        errorCode: 'NETWORK_UNAVAILABLE',
        translationKey: getScannerErrorTranslationKey('NETWORK_UNAVAILABLE'),
        httpStatus: error.statusCode,
        requestId: error.requestId,
      };
    }
    if (error.statusCode === 401) {
      return {
        errorCode: 'SESSION_EXPIRED',
        translationKey: getScannerErrorTranslationKey('SESSION_EXPIRED'),
        httpStatus: error.statusCode,
        requestId: error.requestId,
      };
    }
    if (error.statusCode === 403) {
      return {
        errorCode: 'ACCESS_DENIED',
        translationKey: getScannerErrorTranslationKey('ACCESS_DENIED'),
        httpStatus: error.statusCode,
        requestId: error.requestId,
      };
    }
    return {
      errorCode: 'PRODUCTION_UPDATE_FAILED',
      translationKey: getScannerErrorTranslationKey('PRODUCTION_UPDATE_FAILED'),
      httpStatus: error.statusCode,
      requestId: error.requestId,
    };
  }

  return {
    errorCode: 'PRODUCTION_UPDATE_FAILED',
    translationKey: getScannerErrorTranslationKey('PRODUCTION_UPDATE_FAILED'),
  };
}

function getSafeDeviceInfo(): { deviceModel: string; osVersion: string; appVersion: string } {
  const constantsAny = Constants as unknown as {
    deviceName?: string;
    expoConfig?: { version?: string };
  };
  return {
    deviceModel: constantsAny?.deviceName ?? Platform.OS,
    osVersion: `${Platform.OS} ${String(Platform.Version ?? '')}`.trim(),
    appVersion: constantsAny?.expoConfig?.version ?? '1.0.0',
  };
}

export function recordScannerDiagnostic(
  entry: Omit<ScannerDiagnosticEntry, 'timestamp' | 'deviceModel' | 'osVersion' | 'appVersion'>,
): ScannerDiagnosticEntry {
  const { deviceModel, osVersion, appVersion } = getSafeDeviceInfo();
  const fullEntry: ScannerDiagnosticEntry = {
    ...entry,
    timestamp: new Date().toISOString(),
    deviceModel,
    osVersion,
    appVersion,
  };
  diagnosticBuffer.unshift(fullEntry);
  if (diagnosticBuffer.length > MAX_DIAGNOSTIC_ENTRIES) {
    diagnosticBuffer.length = MAX_DIAGNOSTIC_ENTRIES;
  }
  return fullEntry;
}

export function getScannerDiagnostics(): readonly ScannerDiagnosticEntry[] {
  return diagnosticBuffer;
}

export function clearScannerDiagnostics(): void {
  diagnosticBuffer.length = 0;
}
