import React, { useCallback, useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import {
  AppState,
  View,
  ScrollView,
  StyleSheet,
  TouchableOpacity,
  TextInput,
  Alert,
  Linking,
  Modal,
} from 'react-native';
import { showActionFeedback, showConfirmSheet, showShareFormatPicker, showSuccessWithShare } from '../../../src/store/actionFeedbackStore';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { useFocusEffect, useRouter } from 'expo-router';
import { useQueryClient } from '@tanstack/react-query';
import { CameraView, useCameraPermissions, Camera as ExpoCamera } from 'expo-camera';
import { BundleEvidencePanel } from '../../../src/features/operations/BundleEvidencePanel';
import { BundleDutyPanel } from '../../../src/features/operations/BundleDutyPanel';
import { ApiError, apiRequest } from '../../../src/services/api/apiClient';
import { invalidateOperationalFlow } from '../../../src/services/api/useFactoryUpdates';
import { enqueueProductionEvent } from '../../../src/services/offline/offlineQueueService';
import { hidScannerAdapter, validateBarcodeFormat } from '../../../src/services/adapters/hidScannerAdapter';
import {
  formatBarcodeShareReport,
  ProcessedBarcode,
  ScannerInputSource,
} from '../../../src/services/barcode/barcodeProcessor';
import {
  decodeCapturedCameraFrame,
  getNativeBarcodeCapabilities,
  NativeBarcodeCapabilities,
} from '../../../src/services/barcode/cameraFrameDecoder';
import {
  computeAdaptiveRoiRect,
  isValidRect,
  Rect2D,
  ScannerMode,
  Size2D,
} from '../../../src/services/barcode/roiGeometry';
import { LiveRoiCandidateCollector } from '../../../src/services/barcode/multiCandidateEvaluator';
import {
  classifyProductionUpdateError,
  classifyResolutionError,
  getScannerErrorTranslationKey,
  recordScannerDiagnostic,
  ScannerErrorCode,
  ScannerState,
} from '../../../src/services/barcode/scanDiagnostics';
import { useScanInput } from '../../../src/hooks/useScanInput';
import * as Haptics from 'expo-haptics';
import {
  Camera,
  Flashlight,
  ScanLine,
  CheckCircle2,
  Barcode as BarcodeIcon,
  Search,
  RotateCcw,
  AlertTriangle,
  History,
  Tag,
  ArrowRight,
  ShieldCheck,
  Package,
  CheckSquare,
  Square,
} from 'lucide-react-native';
import { useThemeStore } from '../../../src/store/themeStore';
import { useAuthStore } from '../../../src/store/authStore';
import { useDemoStore } from '../../../src/store/demoStore';
import { useScanHistoryStore } from '../../../src/store/scanHistoryStore';
import { AppText } from '../../../src/design-system/components/AppText';
import { AppCard } from '../../../src/design-system/components/AppCard';
import { AppButton } from '../../../src/design-system/components/AppButton';
import { BarcodeResultCard } from '../../../src/design-system/components/BarcodeResultCard';
import { QuantityStepper } from '../../../src/design-system/components/QuantityStepper';
import { ConfirmSheet } from '../../../src/design-system/components/ConfirmSheet';
import { StatusBadge } from '../../../src/design-system/components/StatusBadge';
import { spacing } from '../../../src/design-system/tokens/spacing';
import { radii } from '../../../src/design-system/tokens/radii';
import { typography } from '../../../src/design-system/tokens/typography';
import { getBundleByCode, BUNDLES } from '../../../src/fixtures/mockData';
import { ScanResult, Bundle } from '../../../src/core/types';

interface LiveBundle {
  id: string;
  bundleCode: string;
  jobCode: string;
  size: string;
  color: string;
  quantity: number;
  buyerName?: string | null;
  styleName?: string | null;
  factoryName?: string | null;
  unitName?: string | null;
  lineName?: string | null;
  currentStage?: string | null;
  nextEligibleStage?: string | null;
  qcBalance?: {
    inspected: number;
    passed: number;
    rework: number;
    rejected: number;
    released: number;
  } | null;
}
interface LiveStep {
  id: string;
  stageCode: string;
  requestId: string;
  ready: boolean;
  completedAt: string | null;
  completed: number;
  available: number;
}
interface ResolvedEntitySummary {
  id: string;
  entityType: 'carton' | 'job' | 'location';
  barcode?: string;
  bundleCode?: string;
  jobCode?: string;
  quantity?: number;
  code?: string;
  name?: string;
  status?: string;
  orderQuantity?: number;
  factoryId?: string;
  factoryName?: string | null;
  matchedBarcode?: string;
}

const SCANNER_STATE_VARIANT: Record<ScannerState, 'neutral' | 'brand' | 'success' | 'warning' | 'danger'> = {
  IDLE: 'neutral',
  CAMERA_PERMISSION_REQUIRED: 'warning',
  CAMERA_INITIALIZING: 'brand',
  SCANNING_ACTIVE: 'brand',
  FRAME_DECODING: 'brand',
  BARCODE_DECODED: 'brand',
  RESOLVING_SERVER: 'brand',
  RESOLVED_ENTITY: 'success',
  BARCODE_UNREGISTERED: 'warning',
  SCAN_ERROR: 'danger',
};

type ScanPhase = 'idle' | 'resolved' | 'quantity-entry' | 'confirmed';

const DEMO_CODES = ['BND-00521', 'BND-00522', 'BND-00523', 'BND-00524', 'BND-00525'];

interface CameraBoundaryProps {
  onError: (error: Error) => void;
  children: React.ReactNode;
}

class CameraErrorBoundary extends React.Component<CameraBoundaryProps, { hasError: boolean }> {
  constructor(props: CameraBoundaryProps) {
    super(props);
    this.state = { hasError: false };
  }

  static getDerivedStateFromError(): { hasError: boolean } {
    return { hasError: true };
  }

  componentDidCatch(error: Error) {
    this.props.onError(error);
  }

  render() {
    if (this.state.hasError) return null;
    return this.props.children;
  }
}

export default function ScanTabScreen() {
  const { tokens } = useThemeStore();
  const { user, isDemoMode, serverPermissions } = useAuthStore();
  const { addScan, submitProductionQty, recentScans } = useDemoStore();
  const {
    entries: historyEntries,
    initialize: initializeHistory,
    addEntry: addHistoryEntry,
    removeEntries: removeHistoryEntries,
    clearForUser: clearHistoryForUser,
  } = useScanHistoryStore();
  const insets = useSafeAreaInsets();
  const router = useRouter();
  const queryClient = useQueryClient();
  const { t } = useTranslation(['common', 'production', 'quality', 'inventory', 'packing', 'errors']);

  const [manualCode, setManualCode] = useState('');
  const [historySelectMode, setHistorySelectMode] = useState(false);
  const [selectedHistoryIds, setSelectedHistoryIds] = useState<string[]>([]);
  const [phase, setPhase] = useState<ScanPhase>('idle');
  const [scanResult, setScanResult] = useState<ScanResult | null>(null);
  const [quantity, setQuantity] = useState(0);
  const [showConfirm, setShowConfirm] = useState(false);
  const [torchOn, setTorchOn] = useState(false);

  const [permission, requestPermission] = useCameraPermissions();
  const [cameraActive, setCameraActive] = useState(false);
  const [cameraReady, setCameraReady] = useState(false);
  const [scanPaused, setScanPaused] = useState(false);
  const scanLockedRef = useRef(false);
  const closeTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const initTimeoutRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const cameraSessionIdRef = useRef(0);
  const [scannerState, setScannerState] = useState<ScannerState>('IDLE');
  const scannerStateRef = useRef<ScannerState>('IDLE');
  scannerStateRef.current = scannerState;
  const [scannerError, setScannerError] = useState<{ code: ScannerErrorCode; message: string } | null>(null);
  const [liveBundle, setLiveBundle] = useState<LiveBundle | null>(null);
  const [resolvedEntity, setResolvedEntity] = useState<ResolvedEntitySummary | null>(null);
  const [unregisteredDecode, setUnregisteredDecode] = useState<ProcessedBarcode | null>(null);
  const [lastProcessed, setLastProcessed] = useState<ProcessedBarcode | null>(null);
  const [reticleMode, setReticleMode] = useState<'2d' | '1d'>('2d');
  const [stageQuantities, setStageQuantities] = useState<Record<string, string>>({});
  const [steps, setSteps] = useState<LiveStep[]>([]);
  const [busy, setBusy] = useState(false);
  const [hidConnected, setHidConnected] = useState(hidScannerAdapter.isHardwareConnected);
  const inFlight = useRef(false);
  const isMountedRef = useRef(true);
  const scanGenerationRef = useRef(0);
  const activeAbortRef = useRef<AbortController | null>(null);
  const [scannerMode, setScannerMode] = useState<ScannerMode>('auto');
  const [previewSize, setPreviewSize] = useState<Size2D>({ width: 0, height: 0 });
  const [measuredRoi, setMeasuredRoi] = useState<Rect2D | null>(null);
  const [roiFrameStatus, setRoiFrameStatus] = useState<'ready' | 'accepted' | 'warning' | 'error'>('ready');
  const [roiHint, setRoiHint] = useState<string | null>(null);
  const [nativeCaps, setNativeCaps] = useState<NativeBarcodeCapabilities | null>(null);
  const captureInFlightRef = useRef(false);
  const roiCollectorRef = useRef(new LiveRoiCandidateCollector({ windowMs: 180, bucketPx: 36, tolerancePx: 2 }));
  const burstTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const roiWarningTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const lastHidSubmitAtRef = useRef(0);
  const cameraRef = useRef<CameraView>(null);

  const activeRoi: Rect2D | null =
    previewSize.width > 0 && previewSize.height > 0
      ? isValidRect(measuredRoi)
        ? measuredRoi
        : computeAdaptiveRoiRect(previewSize, scannerMode)
      : null;

  const { handleKeyInput, resetBuffer } = useScanInput((scannedCode, meta) => {
    lastHidSubmitAtRef.current = Date.now();
    setHidConnected(meta.source !== 'manual');
    hidScannerAdapter.emitScan(scannedCode, meta.source);
  });
  const resetBufferRef = useRef(resetBuffer);
  resetBufferRef.current = resetBuffer;

  useEffect(() => {
    isMountedRef.current = true;
    void initializeHistory();
    void getNativeBarcodeCapabilities().then((caps) => {
      if (isMountedRef.current) setNativeCaps(caps);
    }).catch(() => {});
    return () => {
      isMountedRef.current = false;
      scanGenerationRef.current += 1;
      cameraSessionIdRef.current += 1;
      if (closeTimerRef.current) clearTimeout(closeTimerRef.current);
      if (initTimeoutRef.current) clearTimeout(initTimeoutRef.current);
      if (burstTimerRef.current) clearTimeout(burstTimerRef.current);
      if (roiWarningTimerRef.current) clearTimeout(roiWarningTimerRef.current);
      roiCollectorRef.current.clearAll();
      captureInFlightRef.current = false;
      activeAbortRef.current?.abort();
      activeAbortRef.current = null;
    };
  }, []);

  useEffect(() => {
    return hidScannerAdapter.onBarcodeScanned((barcode, processed) => {
      setHidConnected(true);
      setManualCode(barcode);
      if (isDemoMode) {
        resolveCode(barcode);
      } else {
        void lookupLive(processed?.rawValue ?? barcode, { inputSource: processed?.inputSource ?? 'hid' });
      }
    });
  }, [isDemoMode]);

  // Execute focus cleanup ONLY on actual screen blur or unmount (never on normal re-renders)
  useFocusEffect(useCallback(() => () => {
    scanGenerationRef.current += 1;
    cameraSessionIdRef.current += 1;
    if (closeTimerRef.current) {
      clearTimeout(closeTimerRef.current);
      closeTimerRef.current = null;
    }
    if (initTimeoutRef.current) {
      clearTimeout(initTimeoutRef.current);
      initTimeoutRef.current = null;
    }
    if (burstTimerRef.current) {
      clearTimeout(burstTimerRef.current);
      burstTimerRef.current = null;
    }
    if (roiWarningTimerRef.current) {
      clearTimeout(roiWarningTimerRef.current);
      roiWarningTimerRef.current = null;
    }
    roiCollectorRef.current.clearAll();
    captureInFlightRef.current = false;
    activeAbortRef.current?.abort();
    activeAbortRef.current = null;
    inFlight.current = false;
    scanLockedRef.current = false;
    setBusy(false);
    setScanPaused(false);
    setCameraActive(false);
    setCameraReady(false);
    setTorchOn(false);
    setScannerState((prev) =>
      prev === 'CAMERA_INITIALIZING' || prev === 'SCANNING_ACTIVE' ? 'IDLE' : prev,
    );
    resetBufferRef.current();
  }, []));

  useEffect(() => {
    const sub = AppState.addEventListener('change', (state) => {
      // Only close camera on actual background transitions, not transient Android 'inactive' window/permission states
      if (state === 'background') {
        scanGenerationRef.current += 1;
        cameraSessionIdRef.current += 1;
        if (closeTimerRef.current) {
          clearTimeout(closeTimerRef.current);
          closeTimerRef.current = null;
        }
        if (initTimeoutRef.current) {
          clearTimeout(initTimeoutRef.current);
          initTimeoutRef.current = null;
        }
        if (burstTimerRef.current) {
          clearTimeout(burstTimerRef.current);
          burstTimerRef.current = null;
        }
        if (roiWarningTimerRef.current) {
          clearTimeout(roiWarningTimerRef.current);
          roiWarningTimerRef.current = null;
        }
        roiCollectorRef.current.clearAll();
        captureInFlightRef.current = false;
        activeAbortRef.current?.abort();
        activeAbortRef.current = null;
        inFlight.current = false;
        scanLockedRef.current = false;
        setBusy(false);
        setScanPaused(false);
        setCameraActive(false);
        setCameraReady(false);
        setTorchOn(false);
        setScannerState((prev) =>
          prev === 'CAMERA_INITIALIZING' || prev === 'SCANNING_ACTIVE' ? 'IDLE' : prev,
        );
      } else if (state === 'active' && scannerStateRef.current === 'CAMERA_PERMISSION_REQUIRED') {
        void ExpoCamera.getCameraPermissionsAsync().then((perm) => {
          if (isMountedRef.current && perm.granted) {
            setScannerState('IDLE');
            setScannerError(null);
          }
        }).catch(() => {});
      }
    });
    return () => sub.remove();
  }, []);

  const showTransientRoiWarning = useCallback((message: string, status: 'warning' | 'error' = 'warning') => {
    setRoiFrameStatus(status);
    setRoiHint(message);
    if (roiWarningTimerRef.current) clearTimeout(roiWarningTimerRef.current);
    roiWarningTimerRef.current = setTimeout(() => {
      roiWarningTimerRef.current = null;
      if (isMountedRef.current) {
        setRoiFrameStatus('ready');
        setRoiHint(null);
      }
    }, 1800);
  }, []);

  const scanExtendedFrame = useCallback(async () => {
    if (nativeCaps && !nativeCaps.available) {
      const code: ScannerErrorCode =
        nativeCaps.errorCode === 'NATIVE_DECODER_INITIALIZATION_FAILED'
          ? 'NATIVE_DECODER_INITIALIZATION_FAILED'
          : 'NATIVE_DECODER_UNAVAILABLE';
      const msg = t(getScannerErrorTranslationKey(code));
      showTransientRoiWarning(msg, 'warning');
      recordScannerDiagnostic({
        state: 'SCAN_ERROR',
        errorCode: code,
        inputSource: 'camera',
        summary: nativeCaps.reason ?? 'Native ZXing-C++ decoder unavailable',
      });
      return;
    }
    if (!cameraRef.current || !cameraReady) {
      const msg = t(getScannerErrorTranslationKey('CAMERA_NOT_READY'));
      setScannerState('SCAN_ERROR');
      setScannerError({ code: 'CAMERA_NOT_READY', message: msg });
      showTransientRoiWarning(msg, 'error');
      return;
    }
    if (busy || inFlight.current || captureInFlightRef.current) return;

    captureInFlightRef.current = true;
    scanLockedRef.current = true;
    if (burstTimerRef.current) {
      clearTimeout(burstTimerRef.current);
      burstTimerRef.current = null;
    }
    roiCollectorRef.current.resetBurst();
    setScanPaused(true);
    setBusy(true);
    setScannerError(null);
    setScannerState('FRAME_DECODING');
    setRoiFrameStatus('ready');
    setRoiHint(t('production:decodingRoi', { defaultValue: 'Decoding inside frame...' }));

    let handedOffToLookup = false;
    try {
      const pic = await cameraRef.current.takePictureAsync({
        quality: 0.9,
        skipProcessing: false,
        exif: true,
        shutterSound: false,
      });
      if (!pic?.uri) {
        const msg = t(getScannerErrorTranslationKey('CAMERA_CAPTURE_FAILED'));
        recordScannerDiagnostic({
          state: 'SCAN_ERROR',
          errorCode: 'CAMERA_CAPTURE_FAILED',
          inputSource: 'camera',
          summary: 'takePictureAsync returned empty URI',
        });
        setScannerState('SCANNING_ACTIVE');
        setScannerError({ code: 'CAMERA_CAPTURE_FAILED', message: msg });
        showTransientRoiWarning(msg, 'error');
        return;
      }

      const outcome = await decodeCapturedCameraFrame(pic.uri, {
        roiRect: activeRoi ?? undefined,
        previewSize: previewSize.width > 0 && previewSize.height > 0 ? previewSize : undefined,
        imageSize: pic.width && pic.height ? { width: pic.width, height: pic.height } : undefined,
        scannerMode,
      });

      recordScannerDiagnostic({
        state: outcome.decoded ? 'BARCODE_DECODED' : 'SCAN_ERROR',
        decoderTier: outcome.decoderTier,
        symbology: outcome.symbology,
        errorCode: outcome.decoded ? undefined : ((outcome.errorCode as ScannerErrorCode) ?? 'BARCODE_NOT_DETECTED'),
        processingDurationMs: outcome.processingDurationMs,
        inputSource: 'camera',
        summary: outcome.decoded
          ? `Extended decode succeeded (${outcome.decoderTier})`
          : (outcome.reason ?? 'Extended decode returned no barcode'),
      });

      if (outcome.decoded && outcome.rawText) {
        setRoiFrameStatus('accepted');
        setRoiHint(null);
        inFlight.current = false;
        captureInFlightRef.current = false;
        handedOffToLookup = true;
        await lookupLive(outcome.rawText, { inputSource: 'camera', expoType: outcome.symbology });
      } else {
        const code: ScannerErrorCode = (outcome.errorCode as ScannerErrorCode) ?? 'BARCODE_NOT_DETECTED';
        const msg = t(getScannerErrorTranslationKey(code));
        const isPositionWarning =
          code === 'MULTIPLE_BARCODES_IN_ROI' || code === 'BARCODE_PARTIALLY_INSIDE_ROI';
        setScannerState('SCANNING_ACTIVE');
        setScannerError({ code, message: msg });
        showTransientRoiWarning(msg, isPositionWarning ? 'warning' : 'error');
      }
    } catch (err) {
      const msg = t(getScannerErrorTranslationKey('CAMERA_CAPTURE_FAILED'));
      recordScannerDiagnostic({
        state: 'SCAN_ERROR',
        errorCode: 'CAMERA_CAPTURE_FAILED',
        inputSource: 'camera',
        summary: `takePictureAsync failed: ${err instanceof Error ? err.message : 'unknown'}`,
      });
      setScannerState('SCANNING_ACTIVE');
      setScannerError({ code: 'CAMERA_CAPTURE_FAILED', message: msg });
      showTransientRoiWarning(msg, 'error');
    } finally {
      captureInFlightRef.current = false;
      if (!handedOffToLookup) {
        inFlight.current = false;
        scanLockedRef.current = false;
        if (isMountedRef.current) setScanPaused(false);
      }
      if (isMountedRef.current) setBusy(false);
    }
  }, [activeRoi, busy, cameraReady, nativeCaps, previewSize, scannerMode, showTransientRoiWarning, t]);

  const openCamera = async () => {
    setScannerError(null);
    try {
      const access = permission?.granted
        ? permission
        : typeof requestPermission === 'function'
        ? await requestPermission()
        : await ExpoCamera.requestCameraPermissionsAsync();
      if (!access?.granted) {
        const msg = t(getScannerErrorTranslationKey('CAMERA_PERMISSION_DENIED'));
        setScannerState('CAMERA_PERMISSION_REQUIRED');
        setScannerError({ code: 'CAMERA_PERMISSION_DENIED', message: msg });
        recordScannerDiagnostic({
          state: 'CAMERA_PERMISSION_REQUIRED',
          errorCode: 'CAMERA_PERMISSION_DENIED',
          inputSource: 'camera',
          summary: 'Camera permission denied by user or policy',
        });
        if (access && access.canAskAgain === false) {
          Alert.alert(t('common:scanBarcode'), msg, [
            { text: t('common:cancel', { defaultValue: 'Cancel' }), style: 'cancel' },
            {
              text: t('common:settings', { defaultValue: 'Open Settings' }),
              onPress: () => {
                void Linking.openSettings();
              },
            },
          ]);
        } else {
          Alert.alert(t('common:scanBarcode'), msg);
        }
        return;
      }
      setCameraReady(false);
      setScanPaused(false);
      scanLockedRef.current = false;
      if (closeTimerRef.current) {
        clearTimeout(closeTimerRef.current);
        closeTimerRef.current = null;
      }
      if (initTimeoutRef.current) {
        clearTimeout(initTimeoutRef.current);
        initTimeoutRef.current = null;
      }
      const sessionId = ++cameraSessionIdRef.current;
      roiCollectorRef.current.clearAll();
      setRoiFrameStatus('ready');
      setRoiHint(null);
      setResolvedEntity(null);
      setUnregisteredDecode(null);
      setLiveBundle(null);
      setScannerState('CAMERA_INITIALIZING');
      setCameraActive(true);
      initTimeoutRef.current = setTimeout(() => {
        initTimeoutRef.current = null;
        if (!isMountedRef.current || cameraSessionIdRef.current !== sessionId) return;
        const msg = t(getScannerErrorTranslationKey('CAMERA_NOT_READY'));
        closeCameraSafely();
        setScannerState('SCAN_ERROR');
        setScannerError({
          code: 'CAMERA_NOT_READY',
          message: `${msg} (Camera initialization timed out. Close other camera apps and try again.)`,
        });
        recordScannerDiagnostic({
          state: 'SCAN_ERROR',
          errorCode: 'CAMERA_NOT_READY',
          inputSource: 'camera',
          summary: 'Camera initialization timed out after 8000ms',
        });
        showActionFeedback({
          tone: 'error',
          title: t('common:scanBarcode'),
          message: `${msg} Camera preview did not start in time. Please try again.`,
        });
      }, 8000);
    } catch (err) {
      const msg = t(getScannerErrorTranslationKey('CAMERA_NOT_READY'));
      setCameraActive(false);
      setCameraReady(false);
      setScannerState('SCAN_ERROR');
      setScannerError({
        code: 'CAMERA_NOT_READY',
        message: `${msg}${err instanceof Error && err.message ? ` (${err.message})` : ''}`,
      });
      recordScannerDiagnostic({
        state: 'SCAN_ERROR',
        errorCode: 'CAMERA_NOT_READY',
        inputSource: 'camera',
        summary: `Camera open failed: ${err instanceof Error ? err.message : 'unknown'}`,
      });
      Alert.alert(t('common:scanBarcode'), msg);
    }
  };

  const closeCameraSafely = useCallback((nextState?: ScannerState) => {
    const closingSessionId = cameraSessionIdRef.current;
    scanLockedRef.current = true;
    setScanPaused(true);
    setCameraReady(false);
    setTorchOn(false);
    if (initTimeoutRef.current) {
      clearTimeout(initTimeoutRef.current);
      initTimeoutRef.current = null;
    }
    if (burstTimerRef.current) {
      clearTimeout(burstTimerRef.current);
      burstTimerRef.current = null;
    }
    if (roiWarningTimerRef.current) {
      clearTimeout(roiWarningTimerRef.current);
      roiWarningTimerRef.current = null;
    }
    roiCollectorRef.current.clearAll();
    captureInFlightRef.current = false;
    setRoiFrameStatus('ready');
    setRoiHint(null);
    if (nextState) {
      setScannerState(nextState);
    } else {
      setScannerState((prev) =>
        prev === 'CAMERA_INITIALIZING' || prev === 'SCANNING_ACTIVE' ? 'IDLE' : prev,
      );
    }
    if (closeTimerRef.current) clearTimeout(closeTimerRef.current);
    closeTimerRef.current = setTimeout(() => {
      closeTimerRef.current = null;
      if (isMountedRef.current && cameraSessionIdRef.current === closingSessionId) {
        setCameraActive(false);
      }
    }, 90);
  }, []);

  const lookupLive = async (
    value: string,
    opts?: { expoType?: string; inputSource?: ScannerInputSource; skipHistory?: boolean },
  ) => {
    if (inFlight.current) return;
    const validation = validateBarcodeFormat(value, opts);
    if (!validation.valid || !validation.processed) {
      const code: ScannerErrorCode = validation.errorCode ?? 'INVALID_BARCODE_PAYLOAD';
      const msg = validation.reason ?? t(getScannerErrorTranslationKey(code));
      closeCameraSafely();
      setScannerState('SCAN_ERROR');
      setScannerError({ code, message: msg });
      recordScannerDiagnostic({
        state: 'SCAN_ERROR',
        errorCode: code,
        inputSource: opts?.inputSource ?? 'manual',
        summary: `Local barcode validation failed: ${validation.reason ?? code}`,
      });
      showActionFeedback({ tone: 'warning', title: t('errors:validationError'), message: msg });
      return;
    }

    const processed = validation.processed;
    const barcode = processed.normalizedValue;
    const gen = ++scanGenerationRef.current;
    activeAbortRef.current?.abort();
    const abortController = new AbortController();
    activeAbortRef.current = abortController;

    setLastProcessed(processed);
    inFlight.current = true;
    setBusy(true);
    closeCameraSafely();
    setScannerError(null);
    setScannerState('BARCODE_DECODED');
    setLiveBundle(null);
    setResolvedEntity(null);
    setUnregisteredDecode(null);
    setSteps([]);
    setStageQuantities({});

    try {
      setScannerState('RESOLVING_SERVER');
      const resolved = await apiRequest<
        (LiveBundle & { entityType?: 'bundle' | 'carton' | 'job' | 'location' })
        | (ResolvedEntitySummary & { entityType: 'carton' | 'job' | 'location' })
      >('/barcodes/resolve', {
        method: 'POST',
        signal: abortController.signal,
        body: JSON.stringify({
          barcode,
          symbology: processed.symbology,
          inputSource: processed.inputSource,
          rawPayload: processed.rawValue,
          clientRequestId: `scan-${gen}-${Date.now()}`,
        }),
      });
      if (!isMountedRef.current || gen !== scanGenerationRef.current) return;

      if (resolved.entityType && resolved.entityType !== 'bundle') {
        const entity = resolved as ResolvedEntitySummary;
        setScannerState('RESOLVED_ENTITY');
        setResolvedEntity(entity);
        if (!opts?.skipHistory) {
          addHistoryEntry({
            userId: user?.id,
            barcode: entity.matchedBarcode ?? barcode,
            symbology: processed.symbology,
            inputSource: processed.inputSource,
            status: 'resolved',
            entityType: entity.entityType,
            jobCode: entity.jobCode,
            summary: entity.name || entity.code || entity.jobCode || entity.factoryName || entity.entityType.toUpperCase(),
          });
        }
        recordScannerDiagnostic({
          state: 'RESOLVED_ENTITY',
          symbology: processed.symbology,
          inputSource: processed.inputSource,
          summary: `Resolved ${entity.entityType} (${entity.matchedBarcode ?? barcode})`,
        });
        Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success).catch(() => {});
        if (entity.entityType === 'job' && entity.id) {
          router.push(`/(app)/jobs/${entity.id}` as never);
        } else if (entity.entityType === 'carton' && entity.id && serverPermissions.includes('CAN_CREATE_CARTON')) {
          router.push(`/(app)/cartons/${entity.id}` as never);
        }
        return;
      }

      const bundleResolved = resolved as LiveBundle;
      setScannerState('RESOLVED_ENTITY');
      setLiveBundle(bundleResolved);
      if (!opts?.skipHistory) {
        addHistoryEntry({
          userId: user?.id,
          barcode: bundleResolved.bundleCode || barcode,
          symbology: processed.symbology,
          inputSource: processed.inputSource,
          status: 'resolved',
          entityType: 'bundle',
          jobCode: bundleResolved.jobCode,
          summary: `${bundleResolved.color} · ${bundleResolved.size} · ${bundleResolved.quantity} pcs`,
        });
      }
      recordScannerDiagnostic({
        state: 'RESOLVED_ENTITY',
        symbology: processed.symbology,
        inputSource: processed.inputSource,
        summary: `Resolved bundle ${bundleResolved.bundleCode}`,
      });
      Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success).catch(() => {});
      try {
        const routeSteps = await apiRequest<LiveStep[]>(`/production/bundles/${bundleResolved.id}/route`, {
          signal: abortController.signal,
        });
        if (isMountedRef.current && gen === scanGenerationRef.current) {
          setSteps(routeSteps);
        }
      } catch {
        if (isMountedRef.current && gen === scanGenerationRef.current) {
          setSteps([]);
        }
      }
    } catch (error) {
      if (!isMountedRef.current || gen !== scanGenerationRef.current) return;
      if (error instanceof ApiError && error.errorCode === 'ERR_REQUEST_CANCELLED') {
        setScannerState('IDLE');
        return;
      }
      if (error instanceof ApiError && error.statusCode === 404) {
        setScannerState('BARCODE_UNREGISTERED');
        setUnregisteredDecode(processed);
        if (!opts?.skipHistory) {
          addHistoryEntry({
            userId: user?.id,
            barcode,
            symbology: processed.symbology,
            inputSource: processed.inputSource,
            status: 'unregistered',
            summary: 'Decoded payload not registered in workspace',
          });
        }
        recordScannerDiagnostic({
          state: 'BARCODE_UNREGISTERED',
          errorCode: 'BARCODE_NOT_RESOLVED',
          symbology: processed.symbology,
          inputSource: processed.inputSource,
          httpStatus: 404,
          requestId: error.requestId,
          summary: `Decoded ${processed.symbology} payload not registered in workspace`,
        });
        Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success).catch(() => {});
      } else {
        const classified = classifyResolutionError(error);
        const localizedMsg = t(classified.translationKey);
        setScannerState('SCAN_ERROR');
        setScannerError({ code: classified.errorCode, message: localizedMsg });
        recordScannerDiagnostic({
          state: 'SCAN_ERROR',
          errorCode: classified.errorCode,
          symbology: processed.symbology,
          inputSource: processed.inputSource,
          httpStatus: classified.httpStatus,
          requestId: classified.requestId,
          summary: `Server lookup failed (${classified.errorCode})`,
        });
        Alert.alert(t('common:scanBarcode'), localizedMsg);
      }
    } finally {
      if (activeAbortRef.current === abortController) {
        activeAbortRef.current = null;
      }
      inFlight.current = false;
      if (isMountedRef.current) setBusy(false);
    }
  };

  const completeLive = async (step: LiveStep, quantity: number) => {
    if (!liveBundle || inFlight.current || !step.ready) return;
    inFlight.current = true;
    setBusy(true);
    const occurredAt = new Date().toISOString();
    try {
      await apiRequest('/production/stages/complete', {
        method: 'POST',
        body: JSON.stringify({
          bundleId: liveBundle.id,
          stepId: step.id,
          requestId: step.requestId,
          quantity,
          clientOccurredAt: occurredAt,
        }),
      });
      setSteps(current => current.map(item => item.id === step.id
        ? { ...item, ready: false, completed: item.completed + quantity } : item));
      setSteps(await apiRequest<LiveStep[]>(`/production/bundles/${liveBundle.id}/route`));
      invalidateOperationalFlow(queryClient);
      const details = [
        { label: 'Bundle Code', value: liveBundle.bundleCode },
        { label: t('production:jobCodeLabel'), value: liveBundle.jobCode },
        { label: 'Stage', value: step.stageCode },
        { label: 'Quantity', value: `${quantity} pcs` },
      ];
      showSuccessWithShare({
        title: t('production:confirmRouteStep'),
        message: `${liveBundle.bundleCode} · ${step.stageCode} · ${quantity} pcs confirmed`,
        details,
        shareRecord: {
          title: t('production:confirmRouteStep'),
          subtitle: `${liveBundle.jobCode} · ${step.stageCode}`,
          category: 'Production Stage',
          referenceId: liveBundle.bundleCode,
          status: 'Confirmed',
          rows: details,
        },
      });
    } catch (error) {
      if (error instanceof ApiError && error.statusCode === 0 && user?.id) {
        await enqueueProductionEvent({
          kind: 'stage',
          requestId: step.requestId,
          bundleId: liveBundle.id,
          stepId: step.id,
          quantity,
          occurredAt,
          actorId: user.id,
        });
        setSteps(current => current.map(item => item.id === step.id
          ? { ...item, ready: false, completed: item.completed + quantity } : item));
        showActionFeedback({
          tone: 'warning',
          title: t('common:sync'),
          message: `${liveBundle.bundleCode} · ${step.stageCode} · ${quantity} (Queued Offline)`,
        });
      } else {
        const classified = classifyProductionUpdateError(error);
        const msg = t(classified.translationKey);
        setScannerError({ code: classified.errorCode, message: msg });
        recordScannerDiagnostic({
          state: 'SCAN_ERROR',
          errorCode: classified.errorCode,
          httpStatus: classified.httpStatus,
          requestId: classified.requestId,
          summary: `Stage completion failed (${classified.errorCode})`,
        });
        showActionFeedback({ tone: 'error', title: t('production:confirmRouteStep'), message: msg });
      }
    } finally {
      inFlight.current = false;
      if (isMountedRef.current) setBusy(false);
    }
  };

  const resolveCode = (code: string, opts?: { skipHistory?: boolean }) => {
    const trimmed = code.trim().toUpperCase();
    if (!trimmed) return;

    const isDuplicate = recentScans.includes(trimmed);
    const bundle =
      getBundleByCode(trimmed) ??
      BUNDLES.find((b) => b.bundleCode.includes(trimmed.replace('BND-', '')));

    const result: ScanResult = {
      code: trimmed,
      type: 'QR_CODE',
      timestamp: new Date().toISOString(),
      resolvedBundle: bundle,
      status: isDuplicate ? 'duplicate' : bundle ? 'success' : 'not-found',
    };

    setScanResult(result);
    if (bundle) {
      setQuantity(bundle.quantity);
    }
    if (result.status === 'success') {
      Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success).catch(() => {});
    } else if (result.status === 'duplicate') {
      Haptics.notificationAsync(Haptics.NotificationFeedbackType.Warning).catch(() => {});
    } else {
      Haptics.notificationAsync(Haptics.NotificationFeedbackType.Error).catch(() => {});
    }
    if (!opts?.skipHistory) {
      addScan(trimmed);
      addHistoryEntry({
        userId: user?.id,
        barcode: trimmed,
        symbology: 'QR_CODE',
        inputSource: 'manual',
        status: 'demo',
        entityType: bundle ? 'bundle' : undefined,
        jobCode: bundle?.jobCode,
        summary: bundle ? `${bundle.color} · ${bundle.size} · ${bundle.quantity} pcs` : 'Demo scan',
      });
    }
    setPhase('resolved');
  };

  const handleDemoScan = (code: string) => {
    setManualCode(code);
    resolveCode(code);
  };

  const handleManualLookup = () => {
    if (Date.now() - lastHidSubmitAtRef.current < 350) return;
    if (isDemoMode) resolveCode(manualCode);
    else void lookupLive(manualCode, { inputSource: 'manual' });
  };

  const handleConfirmQuantity = () => {
    if (!scanResult?.resolvedBundle) return;
    const success = submitProductionQty(
      scanResult.resolvedBundle.id,
      quantity,
      scanResult.resolvedBundle.currentStage
    );
    setShowConfirm(false);
    if (success) setPhase('confirmed');
  };

  const handleReset = () => {
    setPhase('idle');
    setScanResult(null);
    setManualCode('');
    setQuantity(0);
  };

  const getActionLabel = (): string => {
    const role = user?.role;
    if (role === 'operator') return t('production:enterOutputQty');
    if (role === 'qc-inspector') return t('quality:startQualityInspection');
    if (role === 'packing-staff') return t('packing:packVerifiedBundle');
    if (role === 'store-dispatch') return t('inventory:recordDispatchMovement');
    return t('common:viewBundleDetails');
  };

  const handlePrimaryAction = () => {
    const role = user?.role;
    if (role === 'operator') {
      setPhase('quantity-entry');
    } else if (role === 'qc-inspector' && scanResult?.resolvedBundle) {
      router.push(`/(app)/inspections/${scanResult.resolvedBundle.id}`);
    } else if (role === 'packing-staff' && scanResult?.resolvedBundle) {
      setShowConfirm(true);
    } else if (scanResult?.resolvedBundle) {
      router.push(`/(app)/bundles/${scanResult.resolvedBundle.id}`);
    }
  };

  return (
    <View style={[styles.flex, { backgroundColor: tokens.background }]}>
      {/* Header */}
      <View
        style={[
          styles.header,
          {
            backgroundColor: tokens.surface,
            borderBottomColor: tokens.border,
            paddingTop: insets.top + spacing[3],
          },
        ]}
      >
        <View style={styles.headerRow}>
          <View>
            <AppText variant="h3" bold style={{ color: tokens.textPrimary }}>
              {t('common:scanBarcode')}
            </AppText>
            <AppText variant="caption" color="secondary">
              Optical QR / 1D & HID Scanner
            </AppText>
          </View>
          {isDemoMode
            ? <StatusBadge label={t('common:demoModeBadge')} variant="warning" size="sm" />
            : <StatusBadge label={scannerState.replace(/_/g, ' ')} variant={SCANNER_STATE_VARIANT[scannerState]} size="sm" />
          }
        </View>
      </View>

      <ScrollView
        contentContainerStyle={[
          styles.scroll,
          { paddingBottom: insets.bottom + spacing[8] },
        ]}
        showsVerticalScrollIndicator={false}
      >
        {/* Dedicated Full-Screen Camera Modal (outside ScrollView/borderRadius so Android SurfaceView never crashes) */}
        <Modal
          visible={!isDemoMode && cameraActive}
          animationType="slide"
          statusBarTranslucent
          onRequestClose={() => {
            closeCameraSafely();
            setScannerState('IDLE');
          }}
        >
          <View
            style={[styles.cameraModalRoot, { backgroundColor: tokens.overlay }]}
            onLayout={(e) => {
              const { width, height } = e.nativeEvent.layout;
              if (width > 0 && height > 0 && (width !== previewSize.width || height !== previewSize.height)) {
                setPreviewSize({ width, height });
                setMeasuredRoi(null);
              }
            }}
          >
            <CameraErrorBoundary
              onError={(err) => {
                const msg = t(getScannerErrorTranslationKey('CAMERA_NOT_READY'));
                closeCameraSafely('SCAN_ERROR');
                setScannerError({
                  code: 'CAMERA_NOT_READY',
                  message: `${msg}${err?.message ? ` (${err.message})` : ''}`,
                });
                recordScannerDiagnostic({
                  state: 'SCAN_ERROR',
                  errorCode: 'CAMERA_NOT_READY',
                  inputSource: 'camera',
                  summary: `Camera render failed: ${err?.message ?? 'unknown'}`,
                });
                showActionFeedback({ tone: 'error', title: t('common:scanBarcode'), message: msg });
              }}
            >
              <CameraView
                ref={cameraRef}
                style={StyleSheet.absoluteFill}
                facing="back"
                enableTorch={torchOn}
                onCameraReady={() => {
                  if (initTimeoutRef.current) {
                    clearTimeout(initTimeoutRef.current);
                    initTimeoutRef.current = null;
                  }
                  setCameraReady(true);
                  setScannerState('SCANNING_ACTIVE');
                }}
                onMountError={(event) => {
                  const msg = t(getScannerErrorTranslationKey('CAMERA_NOT_READY'));
                  closeCameraSafely('SCAN_ERROR');
                  setScannerError({
                    code: 'CAMERA_NOT_READY',
                    message: `${msg}${event?.message ? ` (${event.message})` : ''}`,
                  });
                  recordScannerDiagnostic({
                    state: 'SCAN_ERROR',
                    errorCode: 'CAMERA_NOT_READY',
                    inputSource: 'camera',
                    summary: `Camera mount failed: ${event?.message ?? 'unknown'}`,
                  });
                  showActionFeedback({ tone: 'error', title: t('common:scanBarcode'), message: msg });
                }}
                barcodeScannerSettings={{
                  barcodeTypes: [
                    'qr', 'code128', 'code39', 'code93', 'itf14',
                    'ean13', 'ean8', 'upc_a', 'upc_e', 'codabar',
                    'datamatrix', 'pdf417', 'aztec',
                  ],
                }}
                onBarcodeScanned={busy || scanPaused ? undefined : (event) => {
                  if (scanLockedRef.current || inFlight.current || captureInFlightRef.current) return;
                  if (!activeRoi) return;
                  try {
                    const rawPayload = (event as { raw?: string; data?: string })?.raw ?? event?.data;
                    if (typeof rawPayload !== 'string' || !rawPayload.trim()) return;

                    const verdict = roiCollectorRef.current.ingest(
                      {
                        rawPayload,
                        symbology: event?.type,
                        geometry: {
                          bounds: (event as { bounds?: any })?.bounds,
                          cornerPoints: (event as { cornerPoints?: any })?.cornerPoints,
                        },
                      },
                      activeRoi,
                    );

                    if (verdict.action === 'IGNORE_OUTSIDE_ROI') {
                      return;
                    }
                    if (verdict.action === 'WAIT_POSITIONING') {
                      showTransientRoiWarning(t(getScannerErrorTranslationKey('BARCODE_PARTIALLY_INSIDE_ROI')), 'warning');
                      return;
                    }
                    if (verdict.action === 'REJECT_INVALID_GEOMETRY') {
                      showTransientRoiWarning(t(getScannerErrorTranslationKey('INVALID_BARCODE_GEOMETRY')), 'warning');
                      return;
                    }
                    if (verdict.action === 'REJECT_MULTIPLE_IN_ROI') {
                      if (burstTimerRef.current) {
                        clearTimeout(burstTimerRef.current);
                        burstTimerRef.current = null;
                      }
                      showTransientRoiWarning(t(getScannerErrorTranslationKey('MULTIPLE_BARCODES_IN_ROI')), 'warning');
                      recordScannerDiagnostic({
                        state: 'SCANNING_ACTIVE',
                        errorCode: 'MULTIPLE_BARCODES_IN_ROI',
                        inputSource: 'camera',
                        summary: `Rejected ${verdict.candidateCount} simultaneous barcodes inside ROI`,
                      });
                      return;
                    }

                    if (!burstTimerRef.current) {
                      const sessionAtStart = cameraSessionIdRef.current;
                      burstTimerRef.current = setTimeout(() => {
                        burstTimerRef.current = null;
                        if (
                          !isMountedRef.current ||
                          cameraSessionIdRef.current !== sessionAtStart ||
                          scanLockedRef.current ||
                          inFlight.current ||
                          captureInFlightRef.current
                        ) {
                          return;
                        }
                        const finalVerdict = roiCollectorRef.current.finalizeBurst();
                        if (finalVerdict.action === 'REJECT_MULTIPLE_IN_ROI') {
                          showTransientRoiWarning(t(getScannerErrorTranslationKey('MULTIPLE_BARCODES_IN_ROI')), 'warning');
                          return;
                        }
                        if (finalVerdict.action !== 'ACCEPT_SINGLE') {
                          return;
                        }
                        const accepted = finalVerdict.candidate;
                        if (roiCollectorRef.current.shouldSuppressDuplicate(accepted.rawPayload)) {
                          return;
                        }
                        roiCollectorRef.current.markAccepted(accepted.rawPayload);
                        setRoiFrameStatus('accepted');
                        setRoiHint(null);
                        scanLockedRef.current = true;
                        setScanPaused(true);
                        void lookupLive(accepted.rawPayload, {
                          expoType: accepted.symbology,
                          inputSource: 'camera',
                        });
                      }, 180);
                    }
                  } catch (err) {
                    if (burstTimerRef.current) {
                      clearTimeout(burstTimerRef.current);
                      burstTimerRef.current = null;
                    }
                    roiCollectorRef.current.resetBurst();
                    scanLockedRef.current = false;
                    setScanPaused(false);
                    recordScannerDiagnostic({
                      state: 'SCAN_ERROR',
                      errorCode: 'INVALID_BARCODE_PAYLOAD',
                      inputSource: 'camera',
                      summary: `onBarcodeScanned threw: ${err instanceof Error ? err.message : 'unknown'}`,
                    });
                  }
                }}
              />
            </CameraErrorBoundary>

            {/* 4-panel dimmed overlay outside active ROI */}
            {activeRoi && previewSize.width > 0 && previewSize.height > 0 && (
              <View pointerEvents="none" style={StyleSheet.absoluteFill}>
                <View style={{ position: 'absolute', top: 0, left: 0, right: 0, height: activeRoi.y, backgroundColor: tokens.overlay }} />
                <View style={{ position: 'absolute', top: activeRoi.y + activeRoi.height, left: 0, right: 0, bottom: 0, backgroundColor: tokens.overlay }} />
                <View style={{ position: 'absolute', top: activeRoi.y, left: 0, width: activeRoi.x, height: activeRoi.height, backgroundColor: tokens.overlay }} />
                <View style={{ position: 'absolute', top: activeRoi.y, left: activeRoi.x + activeRoi.width, right: 0, height: activeRoi.height, backgroundColor: tokens.overlay }} />
              </View>
            )}

            {/* Measured ROI Frame with status color & 1D/2D targeting guide */}
            {activeRoi && (
              <View
                pointerEvents="none"
                onLayout={(e) => {
                  const l = e.nativeEvent.layout;
                  if (l.width > 0 && l.height > 0) {
                    setMeasuredRoi({ x: l.x, y: l.y, width: l.width, height: l.height });
                  }
                }}
                style={[
                  styles.cameraModalFrame,
                  {
                    position: 'absolute',
                    left: activeRoi.x,
                    top: activeRoi.y,
                    width: activeRoi.width,
                    height: activeRoi.height,
                    borderColor:
                      roiFrameStatus === 'accepted'
                        ? tokens.success
                        : roiFrameStatus === 'warning'
                          ? tokens.warning
                          : roiFrameStatus === 'error'
                            ? tokens.danger
                            : tokens.brand,
                  },
                ]}
              >
                {scannerMode === '1d' && (
                  <View
                    style={{
                      position: 'absolute',
                      left: spacing[3],
                      right: spacing[3],
                      top: '50%',
                      height: 2,
                      backgroundColor: tokens.danger,
                      opacity: 0.85,
                    }}
                  />
                )}
              </View>
            )}

            <View style={[styles.cameraModalTopBar, { top: insets.top + spacing[3] }]}>
              <AppText variant="label" bold style={{ color: tokens.textInverse }}>
                {t('common:scanBarcode')}
              </AppText>
              <AppText variant="caption" style={{ color: tokens.textInverse, marginTop: 2, textAlign: 'center' }}>
                {roiHint
                  ? roiHint
                  : cameraReady
                    ? t('production:alignInsideFrame', { defaultValue: 'Position only one barcode inside the frame' })
                    : t('errors:cameraNotReady')}
              </AppText>
              <View style={{ flexDirection: 'row', gap: spacing[1.5], marginTop: spacing[2] }}>
                {(['auto', '1d', '2d'] as ScannerMode[]).map((mode) => {
                  const active = scannerMode === mode;
                  const label = mode === 'auto' ? 'Auto' : mode === '1d' ? '1D' : '2D / MicroQR';
                  return (
                    <TouchableOpacity
                      key={mode}
                      activeOpacity={0.8}
                      onPress={() => {
                        setScannerMode(mode);
                        setMeasuredRoi(null);
                        roiCollectorRef.current.resetBurst();
                        setRoiFrameStatus('ready');
                        setRoiHint(null);
                      }}
                      style={[
                        styles.cameraChipBtn,
                        {
                          minHeight: 34,
                          paddingVertical: spacing[1],
                          backgroundColor: active ? tokens.brand : tokens.surface,
                          borderColor: active ? tokens.brand : tokens.border,
                        },
                      ]}
                    >
                      <AppText variant="caption" bold style={{ color: active ? tokens.textInverse : tokens.textPrimary }}>
                        {label}
                      </AppText>
                    </TouchableOpacity>
                  );
                })}
              </View>
              <AppText variant="caption" style={{ color: tokens.textInverse, marginTop: spacing[1], opacity: 0.85 }}>
                {nativeCaps?.available
                  ? `ZXing-C++ ${nativeCaps.zxingVersion ?? ''} Ready`
                  : 'Standard Camera Mode (Expo Go)'}
              </AppText>
            </View>
            <View style={[styles.cameraOverlayBar, { bottom: insets.bottom + spacing[5] }]}>
              <TouchableOpacity
                activeOpacity={0.8}
                onPress={() => {
                  closeCameraSafely();
                  setScannerState('IDLE');
                }}
                style={[styles.cameraChipBtn, { backgroundColor: tokens.surface, borderColor: tokens.border }]}
              >
                <AppText variant="caption" bold style={{ color: tokens.textPrimary }}>
                  {t('common:close', { defaultValue: 'Close' })}
                </AppText>
              </TouchableOpacity>
              <TouchableOpacity
                activeOpacity={0.8}
                onPress={() => setTorchOn(!torchOn)}
                style={[
                  styles.cameraChipBtn,
                  {
                    backgroundColor: torchOn ? tokens.warning : tokens.surface,
                    borderColor: torchOn ? tokens.warning : tokens.border,
                  },
                ]}
              >
                <Flashlight
                  size={14}
                  color={torchOn ? tokens.textInverse : tokens.textSecondary}
                  strokeWidth={2}
                />
                <AppText
                  variant="caption"
                  bold
                  style={{
                    color: torchOn ? tokens.textInverse : tokens.textSecondary,
                    marginLeft: spacing[1],
                  }}
                >
                  {t('common:torch')}: {torchOn ? t('common:on') : t('common:off')}
                </AppText>
              </TouchableOpacity>
              <TouchableOpacity
                activeOpacity={0.8}
                disabled={busy || !cameraReady}
                onPress={() => void scanExtendedFrame()}
                style={[
                  styles.cameraChipBtn,
                  {
                    backgroundColor: tokens.surface,
                    borderColor: nativeCaps?.available === false ? tokens.border : tokens.brand,
                    opacity: busy || !cameraReady || nativeCaps?.available === false ? 0.55 : 1,
                  },
                ]}
              >
                <AppText
                  variant="caption"
                  bold
                  style={{ color: nativeCaps?.available === false ? tokens.textSecondary : tokens.brand }}
                >
                  {t('production:extendedCapture', { defaultValue: 'MicroQR' })}
                </AppText>
              </TouchableOpacity>
            </View>
          </View>
        </Modal>

        {/* Optical Viewport / Industrial HUD */}
        <View
          style={[
            styles.viewport,
            {
              height: 250,
              borderColor: tokens.border,
              backgroundColor: tokens.surfaceSecondary,
            },
          ]}
        >
          {/* Laser Corner Reticles */}
          <View pointerEvents="none" style={[styles.bracketTL, { borderColor: tokens.brand }]} />
          <View pointerEvents="none" style={[styles.bracketTR, { borderColor: tokens.brand }]} />
          <View pointerEvents="none" style={[styles.bracketBL, { borderColor: tokens.brand }]} />
          <View pointerEvents="none" style={[styles.bracketBR, { borderColor: tokens.brand }]} />

          {/* Central Target Reticle */}
          <View style={styles.viewportContent}>
            <View style={[styles.iconAura, { backgroundColor: tokens.brandLight }]}>
              <ScanLine size={44} color={tokens.brand} strokeWidth={1.75} />
            </View>

            <AppText variant="label" bold center style={{ color: tokens.textPrimary, marginTop: spacing[3] }}>
              {t('common:scanBarcode')}
            </AppText>
            <AppText variant="caption" color="secondary" center style={{ marginTop: 2, paddingHorizontal: spacing[4] }}>
              {t('production:instantDecodeSubtitle')}
            </AppText>

            {!isDemoMode && (
              <AppButton title={t('production:openScannerCamera')} onPress={() => void openCamera()} disabled={busy} />
            )}
            {/* Torch Control Button */}
            <TouchableOpacity
              activeOpacity={0.8}
              onPress={() => { if (isDemoMode) setTorchOn(!torchOn); }}
              style={[
                styles.torchBtn,
                {
                  backgroundColor: torchOn ? tokens.warning : tokens.surface,
                  borderColor: torchOn ? tokens.warning : tokens.border,
                },
              ]}
            >
              <Flashlight
                size={16}
                color={torchOn ? tokens.textInverse : tokens.textSecondary}
                strokeWidth={2}
              />
              <AppText
                variant="caption"
                bold
                style={{
                  color: torchOn ? tokens.textInverse : tokens.textSecondary,
                  marginLeft: spacing[1.5],
                }}
              >
                TORCH: {torchOn ? 'ON' : 'OFF'}
              </AppText>
            </TouchableOpacity>
          </View>
        </View>

        {/* Quick Demo Scan Chips */}
        {isDemoMode && <View style={styles.demoSection}>
          <View style={styles.demoSectionHeader}>
            <Tag size={13} color={tokens.textSecondary} />
            <AppText
              variant="caption"
              color="secondary"
              uppercase
              bold
              style={{ marginLeft: spacing[1.5], letterSpacing: 0.6 }}
            >
              Quick Test Bundles (Tap to Simulate Scan)
            </AppText>
          </View>
          <View style={styles.hintRow}>
            {DEMO_CODES.map((code) => (
              <TouchableOpacity
                key={code}
                onPress={() => handleDemoScan(code)}
                activeOpacity={0.7}
                style={[
                  styles.hintChip,
                  {
                    backgroundColor: tokens.surfaceSecondary,
                    borderColor: tokens.border,
                  },
                ]}
              >
                <BarcodeIcon size={12} color={tokens.brand} />
                <AppText variant="codeSmall" mono bold style={{ color: tokens.textPrimary, marginLeft: 4 }}>
                  {code}
                </AppText>
              </TouchableOpacity>
            ))}
          </View>
        </View>

        }

        {/* Manual Input Card */}
        <AppCard padding={spacing[3.5]} style={{ marginBottom: spacing[3] }}>
          <AppText variant="caption" color="secondary" uppercase bold style={{ letterSpacing: 0.6, marginBottom: spacing[2] }}>
            Manual Barcode Entry
          </AppText>
          <View
            style={[
              styles.inputRow,
              {
                borderColor: tokens.border,
                backgroundColor: tokens.surfaceSecondary,
              },
            ]}
          >
            <View style={{ paddingLeft: spacing[3] }}>
              <Search size={18} color={tokens.textSecondary} />
            </View>
            <TextInput
              value={manualCode}
              onChangeText={setManualCode}
              placeholder={isDemoMode ? "e.g. BND-00521" : t("common:scanBarcode")}
              placeholderTextColor={tokens.textDisabled}
              autoCapitalize="none"
              autoCorrect={false}
              style={[
                styles.textInput,
                {
                  color: tokens.textPrimary,
                  fontFamily: typography.fontFamily.mono,
                  fontSize: typography.fontSize.base,
                },
              ]}
              onSubmitEditing={handleManualLookup}
              onKeyPress={(e) => handleKeyInput(e.nativeEvent.key)}
              returnKeyType="search"
            />
            <TouchableOpacity
              onPress={handleManualLookup}
              activeOpacity={0.8}
              style={[styles.lookupBtn, { backgroundColor: tokens.brand }]}
            >
              <AppText variant="label" color="inverse" bold>
                {t('common:search')}
              </AppText>
            </TouchableOpacity>
          </View>
          <View style={{ flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', marginTop: spacing[2] }}>
            <AppText variant="caption" color="secondary">
              {`CAM: ${permission?.granted ? 'OK' : 'PENDING'} · HID: ${hidConnected ? 'READY' : 'WEDGE'} · ${reticleMode.toUpperCase()}`}
            </AppText>
            <View style={{ flexDirection: 'row', gap: spacing[3] }}>
              <TouchableOpacity onPress={() => setReticleMode(m => m === '2d' ? '1d' : '2d')}>
                <AppText variant="caption" color="brand" bold>{reticleMode === '2d' ? '1D MODE' : '2D MODE'}</AppText>
              </TouchableOpacity>
              {isDemoMode && (
                <TouchableOpacity onPress={() => hidScannerAdapter.sendSimulatedScan(DEMO_CODES[0])}>
                  <AppText variant="caption" color="brand" bold>HID TEST</AppText>
                </TouchableOpacity>
              )}
            </View>
          </View>
        </AppCard>

        {!isDemoMode && scannerError && (
          <View
            style={[
              styles.warningBox,
              {
                backgroundColor: tokens.dangerLight,
                borderColor: tokens.danger,
                marginBottom: spacing[3],
              },
            ]}
          >
            <AlertTriangle size={18} color={tokens.danger} />
            <View style={{ flex: 1, marginLeft: spacing[2.5] }}>
              <AppText variant="label" bold style={{ color: tokens.danger }}>
                {scannerError.code}
              </AppText>
              <AppText variant="caption" color="secondary">
                {scannerError.message}
              </AppText>
            </View>
          </View>
        )}

        {!isDemoMode && resolvedEntity && (
          <AppCard padding={spacing[3.5]} style={{ marginBottom: spacing[3] }}>
            <View style={{ flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center' }}>
              <StatusBadge label={resolvedEntity.entityType.toUpperCase()} variant="success" size="sm" />
              {resolvedEntity.factoryName && (
                <AppText variant="caption" color="secondary">{resolvedEntity.factoryName}</AppText>
              )}
            </View>
            <AppText variant="h4" bold style={{ marginTop: spacing[1.5] }}>
              {resolvedEntity.barcode ?? resolvedEntity.code ?? resolvedEntity.jobCode ?? resolvedEntity.matchedBarcode}
            </AppText>
            <AppText variant="bodySmall" color="secondary">
              {[
                resolvedEntity.name,
                resolvedEntity.bundleCode,
                resolvedEntity.jobCode,
                resolvedEntity.quantity !== undefined ? `${resolvedEntity.quantity} pcs` : undefined,
                resolvedEntity.orderQuantity !== undefined ? `${resolvedEntity.orderQuantity} pcs` : undefined,
                resolvedEntity.status,
              ].filter(Boolean).join(' · ')}
            </AppText>
            {resolvedEntity.entityType === 'carton' && serverPermissions.includes('CAN_CREATE_CARTON') && (
              <AppButton
                title={t('packing:openCarton', { defaultValue: 'Open Carton' })}
                variant="outline"
                size="sm"
                style={{ marginTop: spacing[2] }}
                onPress={() => router.push(`/(app)/cartons/${resolvedEntity.id}` as never)}
              />
            )}
          </AppCard>
        )}

        {lastProcessed && (
          <AppCard padding={spacing[3]} style={{ marginBottom: spacing[3] }}>
            <View style={{ flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center' }}>
              <StatusBadge label={lastProcessed.symbology} variant="brand" size="sm" />
              <View style={{ flexDirection: 'row', alignItems: 'center', gap: spacing[2] }}>
                {lastProcessed.checksumValid !== undefined && (
                  <StatusBadge
                    label={lastProcessed.checksumValid ? 'CHECKSUM OK' : 'CHECKSUM ERR'}
                    variant={lastProcessed.checksumValid ? 'success' : 'danger'}
                    size="sm"
                  />
                )}
                <AppText variant="caption" color="secondary">
                  {lastProcessed.inputSource.toUpperCase()}
                </AppText>
              </View>
            </View>
            <AppText variant="codeSmall" mono color="secondary" numberOfLines={2} style={{ marginTop: spacing[1] }}>
              {lastProcessed.rawValue}
            </AppText>
            {unregisteredDecode && (
              <View style={{ marginTop: spacing[2], padding: spacing[2], borderRadius: radii.md, backgroundColor: tokens.brandLight }}>
                <AppText variant="caption" bold style={{ color: tokens.brand }}>
                  Barcode decoded successfully. This barcode is not registered in StitchFlow.
                </AppText>
              </View>
            )}
            <View style={{ flexDirection: 'row', gap: spacing[2], marginTop: spacing[2] }}>
              <AppButton
                title={t('common:share', { defaultValue: 'Share Report' })}
                variant="outline"
                size="sm"
                onPress={() => {
                  const report = formatBarcodeShareReport(lastProcessed, {
                    bundle: liveBundle,
                    unregistered: !!unregisteredDecode,
                    operatorName: user?.name,
                    factoryName: user?.factoryName,
                  });
                  showShareFormatPicker({
                    title: report.title,
                    subtitle: liveBundle ? `${liveBundle.jobCode} · ${liveBundle.styleName ?? ''}` : lastProcessed.symbology,
                    category: 'Barcode Scan',
                    referenceId: lastProcessed.normalizedValue,
                    status: unregisteredDecode ? 'Unregistered' : 'Resolved',
                    rows: [
                      { label: 'Barcode', value: lastProcessed.normalizedValue },
                      { label: 'Symbology', value: lastProcessed.symbology },
                      ...(liveBundle ? [
                        { label: t('production:jobCodeLabel'), value: liveBundle.jobCode },
                        { label: 'Color / Size', value: `${liveBundle.color} · ${liveBundle.size}` },
                        { label: 'Quantity', value: liveBundle.quantity },
                      ] : []),
                    ],
                  });
                }}
              />
              {!isDemoMode && (
                <AppButton
                  title={t('production:openScannerCamera')}
                  variant="outline"
                  size="sm"
                  onPress={() => {
                    setUnregisteredDecode(null);
                    setLiveBundle(null);
                    void openCamera();
                  }}
                />
              )}
            </View>
            {lastProcessed.gs1 && (
              <View style={{ marginTop: spacing[1.5], gap: 2 }}>
                {Object.entries(lastProcessed.gs1.ais).map(([ai, val]) => (
                  <AppText key={ai} variant="caption" mono style={{ color: tokens.textPrimary }}>
                    {`AI (${ai}): ${val}`}
                  </AppText>
                ))}
              </View>
            )}
          </AppCard>
        )}

        {!isDemoMode && liveBundle && (
          <AppCard padding={spacing[4]} style={{ marginBottom: spacing[3] }}>
            <AppText variant="h4" bold>{liveBundle.bundleCode}</AppText>
            <AppText variant="bodySmall" color="secondary">
              {liveBundle.jobCode} · {liveBundle.color} · {liveBundle.size} · {liveBundle.quantity}
            </AppText>
            {(liveBundle.buyerName || liveBundle.styleName || liveBundle.lineName) && (
              <AppText variant="caption" color="secondary" style={{ marginTop: 2 }}>
                {[liveBundle.buyerName, liveBundle.styleName, liveBundle.factoryName, liveBundle.unitName, liveBundle.lineName]
                  .filter(Boolean)
                  .join(' · ')}
              </AppText>
            )}
            {(liveBundle.currentStage || liveBundle.nextEligibleStage) && (
              <AppText variant="caption" style={{ color: tokens.brand, marginTop: 2 }}>
                {liveBundle.currentStage ? `Current: ${liveBundle.currentStage}` : ''}
                {liveBundle.currentStage && liveBundle.nextEligibleStage ? ' · ' : ''}
                {liveBundle.nextEligibleStage ? `Next: ${liveBundle.nextEligibleStage}` : ''}
              </AppText>
            )}
            {liveBundle.qcBalance && (
              <AppText variant="caption" color="secondary" style={{ marginTop: 2 }}>
                {`QC: ${liveBundle.qcBalance.inspected} inspected · ${liveBundle.qcBalance.passed} passed · ${liveBundle.qcBalance.rework} rework · ${liveBundle.qcBalance.rejected} rejected · ${liveBundle.qcBalance.released} released`}
              </AppText>
            )}
            {steps.filter(step => step.ready).map(step => {
              const value = stageQuantities[step.id] ?? String(step.available);
              const amount = Number(value);
              return (
                <View key={step.id} style={{ marginTop: spacing[2] }}>
                  <AppText variant="label">{step.stageCode} · {step.completed}/{liveBundle.quantity}</AppText>
                  {serverPermissions.includes('CAN_ENTER_PRODUCTION') && <>
                    <TextInput value={value} keyboardType="numeric" accessibilityLabel={t('production:enterQuantity')}
                      style={[styles.textInput, { minHeight: 44, color: tokens.textPrimary }]}
                      onChangeText={text => setStageQuantities(current => ({ ...current, [step.id]: text }))} />
                    <AppButton title={t('production:confirmRouteStep')}
                      disabled={busy || !Number.isInteger(amount) || amount < 1 || amount > step.available}
                      onPress={() =>
                        showConfirmSheet({
                          title: t('production:confirmRouteStep'),
                          message: 'Confirm completed quantity for this production route step.',
                          details: [
                            { label: 'Bundle', value: liveBundle.bundleCode },
                            { label: 'Job', value: liveBundle.jobCode },
                            { label: 'Stage', value: step.stageCode },
                            { label: 'Quantity', value: `${amount} pcs` },
                          ],
                          confirmLabel: t('common:confirm'),
                          cancelLabel: t('common:cancel'),
                          onConfirm: async () => {
                            await completeLive(step, amount);
                          },
                        })
                      }
                    />
                  </>}
                </View>
              );
            })}
            <BundleDutyPanel key={liveBundle.id} bundleId={liveBundle.id} />
            <AppButton
              title={t('production:digitalPassport', { defaultValue: 'Digital Garment Passport' })}
              variant="outline"
              size="sm"
              style={{ marginTop: spacing[2] }}
              onPress={() => router.push({ pathname: '/(app)/bundles/passport', params: { bundleId: liveBundle.id } } as never)}
            />
            {(user?.role === 'qc-inspector' || user?.role === 'factory-manager') && (
              <BundleEvidencePanel key={liveBundle.id} bundleId={liveBundle.id} />
            )}
          </AppCard>
        )}

        {/* Scan Result Notice */}
        {scanResult && phase !== 'idle' && (
          <View style={{ marginBottom: spacing[3] }}>
            {scanResult.status === 'duplicate' && (
              <View
                style={[
                  styles.warningBox,
                  {
                    backgroundColor: tokens.warningLight,
                    borderColor: tokens.warning,
                  },
                ]}
              >
                <AlertTriangle size={18} color={tokens.warning} />
                <View style={{ flex: 1, marginLeft: spacing[2.5] }}>
                  <AppText variant="label" bold style={{ color: tokens.warning }}>
                    Duplicate Scan Warning
                  </AppText>
                  <AppText variant="caption" color="secondary">
                    This barcode was already registered during this active shift session.
                  </AppText>
                </View>
              </View>
            )}
            <BarcodeResultCard result={scanResult} />
          </View>
        )}

        {/* Bundle Details & Primary Action */}
        {scanResult?.resolvedBundle && phase === 'resolved' && (
          <AppCard padding={spacing[4]} style={{ marginBottom: spacing[3] }}>
            <View style={styles.cardHeaderRow}>
              <View>
                <AppText variant="h4" bold style={{ color: tokens.textPrimary }}>
                  Bundle Specification
                </AppText>
                <AppText variant="caption" color="secondary">
                  Ready for station processing
                </AppText>
              </View>
              <StatusBadge
                label={scanResult.resolvedBundle.currentStage.toUpperCase()}
                variant="brand"
                size="sm"
              />
            </View>

            <View style={[styles.divider, { backgroundColor: tokens.border }]} />

            <BundleDetail bundle={scanResult.resolvedBundle} tokens={tokens} />

            <AppButton
              title={getActionLabel()}
              fullWidth
              size="lg"
              style={{ marginTop: spacing[4] }}
              onPress={handlePrimaryAction}
            />
          </AppCard>
        )}

        {/* Operator Output Quantity Entry */}
        {phase === 'quantity-entry' && scanResult?.resolvedBundle && (
          <AppCard padding={spacing[4]} style={{ marginBottom: spacing[3] }}>
            <AppText variant="h4" bold style={{ color: tokens.textPrimary, marginBottom: 2 }}>
              Enter Completed Units
            </AppText>
            <AppText variant="caption" color="secondary" style={{ marginBottom: spacing[4] }}>
              Bundle: {scanResult.resolvedBundle.bundleCode} · Max Batch Size: {scanResult.resolvedBundle.quantity} pcs
            </AppText>

            <View style={{ alignItems: 'center', marginBottom: spacing[4] }}>
              <QuantityStepper
                value={quantity}
                onChange={setQuantity}
                min={0}
                max={scanResult.resolvedBundle.quantity}
              />
            </View>

            <AppButton
              title={`Confirm ${quantity} pcs Completed`}
              fullWidth
              size="lg"
              onPress={() => setShowConfirm(true)}
              disabled={quantity === 0}
            />
          </AppCard>
        )}

        {/* Success Confirmation State */}
        {phase === 'confirmed' && (
          <AppCard
            padding={spacing[5]}
            style={[styles.confirmedCard, { marginBottom: spacing[3] }]}
          >
            <View style={[styles.successIconCircle, { backgroundColor: tokens.successLight }]}>
              <CheckCircle2 size={44} color={tokens.success} strokeWidth={2.2} />
            </View>
            <AppText variant="h3" bold center style={{ color: tokens.textPrimary, marginTop: spacing[3] }}>
              Production Recorded
            </AppText>
            <AppText variant="body" color="secondary" center style={{ marginTop: 2 }}>
              {quantity} units registered for bundle {scanResult?.code}
            </AppText>
            <View style={[styles.demoStamp, { backgroundColor: tokens.surfaceSecondary }]}>
              <AppText variant="caption" color="secondary" mono>
                SESSION SYNCED · MOCK STORE
              </AppText>
            </View>
            <AppButton
              title={t('production:scanNext')}
              fullWidth
              size="lg"
              style={{ marginTop: spacing[4] }}
              onPress={handleReset}
            />
          </AppCard>
        )}

        {/* Persistent Scan History (never overridden by subsequent scans) */}
        {(() => {
          const userHistory = historyEntries.filter((entry) => !entry.userId || !user?.id || entry.userId === user.id);
          if (userHistory.length === 0) return null;
          const visibleHistory = userHistory.slice(0, 20);
          return (
            <AppCard padding={spacing[3.5]}>
              <View style={[styles.historyHeader, { justifyContent: 'space-between' }]}>
                <View style={{ flexDirection: 'row', alignItems: 'center' }}>
                  <History size={16} color={tokens.textSecondary} />
                  <AppText variant="label" bold style={{ marginLeft: spacing[2], color: tokens.textPrimary }}>
                    {t('production:scanHistory', { defaultValue: 'Scan History' })} ({userHistory.length})
                  </AppText>
                </View>
                <View style={{ flexDirection: 'row', alignItems: 'center', gap: spacing[1] }}>
                  {historySelectMode ? (
                    <>
                      <TouchableOpacity
                        activeOpacity={0.75}
                        disabled={selectedHistoryIds.length === 0}
                        onPress={() =>
                          showConfirmSheet({
                            title: t('common:clear', { defaultValue: 'Clear Selected' }),
                            message: `Remove ${selectedHistoryIds.length} selected scan history entry(s)?`,
                            variant: 'danger',
                            confirmLabel: t('common:clear', { defaultValue: 'Clear' }),
                            cancelLabel: t('common:cancel', { defaultValue: 'Cancel' }),
                            onConfirm: () => {
                              removeHistoryEntries(selectedHistoryIds);
                              setSelectedHistoryIds([]);
                              setHistorySelectMode(false);
                            },
                          })
                        }
                        style={{
                          minHeight: 36,
                          justifyContent: 'center',
                          paddingHorizontal: spacing[2],
                          opacity: selectedHistoryIds.length === 0 ? 0.4 : 1,
                        }}
                      >
                        <AppText variant="caption" bold style={{ color: tokens.danger }}>
                          {t('common:clearSelected', { defaultValue: `Clear (${selectedHistoryIds.length})` })}
                        </AppText>
                      </TouchableOpacity>
                      <TouchableOpacity
                        activeOpacity={0.75}
                        onPress={() => {
                          setHistorySelectMode(false);
                          setSelectedHistoryIds([]);
                        }}
                        style={{ minHeight: 36, justifyContent: 'center', paddingHorizontal: spacing[2] }}
                      >
                        <AppText variant="caption" bold style={{ color: tokens.textSecondary }}>
                          {t('common:cancel', { defaultValue: 'Cancel' })}
                        </AppText>
                      </TouchableOpacity>
                    </>
                  ) : (
                    <>
                      <TouchableOpacity
                        activeOpacity={0.75}
                        onPress={() =>
                          showShareFormatPicker({
                            title: 'StitchFlow Scan History Log',
                            subtitle: `${userHistory.length} scanned barcode(s)`,
                            category: 'Scan History',
                            referenceId: userHistory[0]?.barcode || 'SCAN-LOG',
                            status: `${userHistory.length} Records`,
                            rows: visibleHistory.map((item, idx) => ({
                              label: `${idx + 1}. ${item.barcode}`,
                              value: `${item.status.toUpperCase()} · ${item.jobCode || item.symbology}${item.summary ? ` · ${item.summary}` : ''}`,
                            })),
                          })
                        }
                        style={{ minHeight: 36, justifyContent: 'center', paddingHorizontal: spacing[2] }}
                      >
                        <AppText variant="caption" bold style={{ color: tokens.brand }}>
                          {t('common:share', { defaultValue: 'Share' })}
                        </AppText>
                      </TouchableOpacity>
                      <TouchableOpacity
                        activeOpacity={0.75}
                        onPress={() => {
                          setHistorySelectMode(true);
                          setSelectedHistoryIds([]);
                        }}
                        style={{ minHeight: 36, justifyContent: 'center', paddingHorizontal: spacing[2] }}
                      >
                        <AppText variant="caption" bold style={{ color: tokens.textSecondary }}>
                          {t('common:select', { defaultValue: 'Select' })}
                        </AppText>
                      </TouchableOpacity>
                      <TouchableOpacity
                        activeOpacity={0.75}
                        onPress={() =>
                          showConfirmSheet({
                            title: t('common:clear', { defaultValue: 'Clear History' }),
                            message: `Remove all ${userHistory.length} saved scan history entries?`,
                            variant: 'danger',
                            confirmLabel: t('common:clear', { defaultValue: 'Clear' }),
                            cancelLabel: t('common:cancel', { defaultValue: 'Cancel' }),
                            onConfirm: () => clearHistoryForUser(user?.id),
                          })
                        }
                        style={{ minHeight: 36, justifyContent: 'center', paddingHorizontal: spacing[2] }}
                      >
                        <AppText variant="caption" bold style={{ color: tokens.danger }}>
                          {t('common:clearAll', { defaultValue: 'Clear All' })}
                        </AppText>
                      </TouchableOpacity>
                    </>
                  )}
                </View>
              </View>
              {visibleHistory.map((item, i) => {
                const badgeVariant =
                  item.status === 'resolved'
                    ? 'success'
                    : item.status === 'unregistered'
                    ? 'warning'
                    : item.status === 'error'
                    ? 'danger'
                    : 'brand';
                const badgeLabel =
                  item.status === 'resolved'
                    ? 'RESOLVED'
                    : item.status === 'unregistered'
                    ? 'UNREGISTERED'
                    : item.status === 'error'
                    ? 'ERROR'
                    : 'DEMO';
                const timeStr = (() => {
                  try {
                    return new Date(item.scannedAt).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
                  } catch {
                    return '';
                  }
                })();
                const isSelected = selectedHistoryIds.includes(item.id);
                return (
                  <TouchableOpacity
                    key={item.id}
                    activeOpacity={0.75}
                    onPress={() => {
                      if (historySelectMode) {
                        setSelectedHistoryIds((prev) =>
                          prev.includes(item.id) ? prev.filter((id) => id !== item.id) : [...prev, item.id],
                        );
                        return;
                      }
                      if (isDemoMode) {
                        resolveCode(item.barcode, { skipHistory: true });
                      } else {
                        const source: ScannerInputSource =
                          item.inputSource === 'camera' || item.inputSource === 'hid' || item.inputSource === 'manual'
                            ? item.inputSource
                            : 'camera';
                        void lookupLive(item.barcode, { inputSource: source, skipHistory: true });
                      }
                    }}
                    style={[
                      styles.historyRow,
                      { borderBottomColor: tokens.border },
                      historySelectMode && isSelected && { backgroundColor: tokens.brandLight, borderRadius: radii.md, paddingHorizontal: spacing[2] },
                      i === visibleHistory.length - 1 && { borderBottomWidth: 0 },
                    ]}
                  >
                    <View style={{ flexDirection: 'row', alignItems: 'center', flex: 1, marginRight: spacing[2] }}>
                      {historySelectMode ? (
                        isSelected
                          ? <CheckSquare size={16} color={tokens.brand} />
                          : <Square size={16} color={tokens.textSecondary} />
                      ) : (
                        <BarcodeIcon size={14} color={tokens.textSecondary} />
                      )}
                      <View style={{ marginLeft: spacing[2], flex: 1 }}>
                        <AppText variant="codeSmall" mono bold style={{ color: tokens.textPrimary }}>
                          {item.barcode}
                        </AppText>
                        <AppText variant="caption" color="secondary" numberOfLines={1}>
                          {[item.symbology, item.jobCode, item.summary, timeStr].filter(Boolean).join(' · ')}
                        </AppText>
                      </View>
                    </View>
                    <StatusBadge label={badgeLabel} variant={badgeVariant} size="sm" />
                  </TouchableOpacity>
                );
              })}
            </AppCard>
          );
        })()}
      </ScrollView>

      {/* Confirm Action Sheet */}
      <ConfirmSheet
        visible={showConfirm}
        title={t('production:confirmFloorUpdate')}
        message={
          user?.role === 'operator'
            ? t('production:confirmOperatorUpdateMsg', { quantity, code: scanResult?.code ?? '' })
            : t('production:confirmPackUpdateMsg', { code: scanResult?.code ?? '' })
        }
        confirmLabel={t('production:confirmUpdate')}
        cancelLabel={t('common:review')}
        onConfirm={handleConfirmQuantity}
        onCancel={() => setShowConfirm(false)}
      />
    </View>
  );
}

function BundleDetail({ bundle, tokens }: { bundle: Bundle; tokens: any }) {
  const rows = [
    { label: 'Bundle Code', value: bundle.bundleCode, mono: true },
    { label: 'Job Order', value: bundle.jobCode, mono: true },
    { label: 'Style Name', value: bundle.styleName, mono: false },
    { label: 'Color / Wash', value: bundle.color, mono: false },
    { label: 'Size', value: bundle.size, mono: true },
    { label: 'Batch Qty', value: `${bundle.quantity} pcs`, mono: true },
    { label: 'Current Stage', value: bundle.currentStage, mono: false },
    { label: 'Assigned Operator', value: bundle.operatorName ?? 'Unassigned', mono: false },
  ];

  return (
    <View style={styles.detailContainer}>
      {rows.map((r, i) => (
        <View
          key={r.label}
          style={[
            styles.detailRow,
            { borderBottomColor: tokens.border },
            i === rows.length - 1 && { borderBottomWidth: 0 },
          ]}
        >
          <AppText variant="caption" color="secondary" style={{ width: 110 }}>
            {r.label}
          </AppText>
          <AppText
            variant="label"
            mono={r.mono}
            bold={r.mono}
            style={{ color: tokens.textPrimary, flex: 1, textAlign: 'right' }}
          >
            {r.value}
          </AppText>
        </View>
      ))}
    </View>
  );
}

const styles = StyleSheet.create({
  flex: { flex: 1 },
  header: {
    paddingHorizontal: spacing[4],
    paddingBottom: spacing[3],
    borderBottomWidth: 1,
  },
  headerRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
  },
  scroll: {
    padding: spacing[4],
  },
  viewport: {
    width: '100%',
    height: 250,
    borderWidth: 1.5,
    borderRadius: radii.xl,
    marginBottom: spacing[3],
    position: 'relative',
    overflow: 'hidden',
    alignItems: 'center',
    justifyContent: 'center',
  },
  viewportContent: {
    alignItems: 'center',
  },
  iconAura: {
    width: 72,
    height: 72,
    borderRadius: 36,
    alignItems: 'center',
    justifyContent: 'center',
  },
  bracketTL: {
    position: 'absolute',
    top: 16,
    left: 16,
    width: 28,
    height: 28,
    borderTopWidth: 3,
    borderLeftWidth: 3,
    borderRadius: 2,
  },
  bracketTR: {
    position: 'absolute',
    top: 16,
    right: 16,
    width: 28,
    height: 28,
    borderTopWidth: 3,
    borderRightWidth: 3,
    borderRadius: 2,
  },
  bracketBL: {
    position: 'absolute',
    bottom: 16,
    left: 16,
    width: 28,
    height: 28,
    borderBottomWidth: 3,
    borderLeftWidth: 3,
    borderRadius: 2,
  },
  bracketBR: {
    position: 'absolute',
    bottom: 16,
    right: 16,
    width: 28,
    height: 28,
    borderBottomWidth: 3,
    borderRightWidth: 3,
    borderRadius: 2,
  },
  torchBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    paddingHorizontal: spacing[3.5],
    paddingVertical: spacing[1.5],
    borderRadius: radii.full,
    borderWidth: 1,
    marginTop: spacing[3],
    minHeight: 36,
  },
  cameraOverlayBar: {
    position: 'absolute',
    left: spacing[3],
    right: spacing[3],
    bottom: spacing[3],
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: spacing[2],
  },
  cameraModalRoot: {
    flex: 1,
    justifyContent: 'center',
    alignItems: 'center',
  },
  cameraModalTopBar: {
    position: 'absolute',
    left: spacing[4],
    right: spacing[4],
    alignItems: 'center',
  },
  cameraModalFrame: {
    width: 260,
    height: 260,
    borderWidth: 2,
    borderRadius: radii.xl,
  },
  cameraChipBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    paddingHorizontal: spacing[3],
    paddingVertical: spacing[1.5],
    borderRadius: radii.full,
    borderWidth: 1,
    minHeight: 44,
  },
  demoSection: {
    marginBottom: spacing[3],
  },
  demoSectionHeader: {
    flexDirection: 'row',
    alignItems: 'center',
    marginBottom: spacing[1.5],
  },
  hintRow: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: spacing[1.5],
  },
  hintChip: {
    flexDirection: 'row',
    alignItems: 'center',
    paddingHorizontal: spacing[2.5],
    paddingVertical: spacing[1.5],
    borderRadius: radii.md,
    borderWidth: 1,
    minHeight: 32,
  },
  inputRow: {
    flexDirection: 'row',
    alignItems: 'center',
    borderWidth: 1,
    borderRadius: radii.md,
    overflow: 'hidden',
  },
  textInput: {
    flex: 1,
    paddingHorizontal: spacing[2.5],
    paddingVertical: spacing[2.5],
    minHeight: 48,
  },
  lookupBtn: {
    paddingHorizontal: spacing[4],
    paddingVertical: spacing[2.5],
    minHeight: 48,
    alignItems: 'center',
    justifyContent: 'center',
  },
  warningBox: {
    flexDirection: 'row',
    alignItems: 'center',
    borderWidth: 1,
    borderRadius: radii.md,
    padding: spacing[3],
    marginBottom: spacing[2],
  },
  cardHeaderRow: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'flex-start',
  },
  divider: {
    height: 1,
    marginVertical: spacing[3],
  },
  detailContainer: {
    gap: 0,
  },
  detailRow: {
    flexDirection: 'row',
    alignItems: 'center',
    paddingVertical: spacing[2],
    borderBottomWidth: 1,
  },
  confirmedCard: {
    alignItems: 'center',
  },
  successIconCircle: {
    width: 72,
    height: 72,
    borderRadius: 36,
    alignItems: 'center',
    justifyContent: 'center',
  },
  demoStamp: {
    paddingHorizontal: spacing[3],
    paddingVertical: spacing[1],
    borderRadius: radii.full,
    marginTop: spacing[3],
  },
  historyHeader: {
    flexDirection: 'row',
    alignItems: 'center',
    marginBottom: spacing[2.5],
  },
  historyRow: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    paddingVertical: spacing[2],
    borderBottomWidth: 1,
  },
});
