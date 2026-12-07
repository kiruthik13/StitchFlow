/**
 * Camera & Scanner Lifecycle Regression Tests
 *
 * Reproduces the unstable `useScanInput().resetBuffer` dependency defect and verifies
 * full `ScanTabScreen` camera modal, focus, AppState, timeout, torch, and barcode scanning behavior.
 */

const mockRouter = { push: jest.fn(), replace: jest.fn(), back: jest.fn() };
const mockApiRequest = jest.fn();
const mockHapticsNotification = jest.fn().mockResolvedValue(undefined);
const mockRequestPermission = jest.fn();
const mockGetPermissionsAsync = jest.fn();
const mockRequestPermissionsAsync = jest.fn();
const mockShowActionFeedback = jest.fn();
const mockShowConfirmSheet = jest.fn();
const mockShowShareFormatPicker = jest.fn();
const mockShowSuccessWithShare = jest.fn();

// Minimal React hook runtime for deterministic multi-render lifecycle testing without DOM
function createHookTestHarness() {
  let hookSlots: any[] = [];
  let hookIdx = 0;
  let effectQueue: Array<{ idx: number; deps: any[] | undefined; create: () => void | (() => void) }> = [];
  let effectCleanups: Record<number, (() => void) | void> = {};
  let appStateListeners: Array<(state: string) => void> = [];
  let focusCallbacks: Array<() => void | (() => void)> = [];
  let focusCleanups: Array<(() => void) | void> = [];

  const resetForRender = () => {
    hookIdx = 0;
    effectQueue = [];
  };

  const runEffects = () => {
    for (const eff of effectQueue) {
      const prev = hookSlots[eff.idx];
      const changed =
        !prev ||
        !eff.deps ||
        !prev.deps ||
        eff.deps.length !== prev.deps.length ||
        eff.deps.some((d: any, i: number) => !Object.is(d, prev.deps[i]));
      if (changed) {
        if (typeof effectCleanups[eff.idx] === 'function') {
          (effectCleanups[eff.idx] as () => void)();
        }
        effectCleanups[eff.idx] = eff.create();
        hookSlots[eff.idx] = { deps: eff.deps };
      }
    }
  };

  const triggerFocusMount = () => {
    focusCleanups = focusCallbacks.map((cb) => cb());
  };

  const triggerFocusBlur = () => {
    focusCleanups.forEach((c) => {
      if (typeof c === 'function') c();
    });
    focusCleanups = [];
  };

  const emitAppState = (next: string) => {
    appStateListeners.forEach((fn) => fn(next));
  };

  const resetAll = () => {
    Object.values(effectCleanups).forEach((c) => {
      if (typeof c === 'function') c();
    });
    hookSlots = [];
    hookIdx = 0;
    effectQueue = [];
    effectCleanups = {};
    appStateListeners = [];
    focusCallbacks = [];
    focusCleanups = [];
  };

  return {
    resetForRender,
    runEffects,
    triggerFocusMount,
    triggerFocusBlur,
    emitAppState,
    resetAll,
    useState<T>(init: T | (() => T)): [T, (v: T | ((prev: T) => T)) => void] {
      const i = hookIdx++;
      if (!(i in hookSlots)) {
        hookSlots[i] = typeof init === 'function' ? (init as () => T)() : init;
      }
      const setState = (val: T | ((prev: T) => T)) => {
        hookSlots[i] = typeof val === 'function' ? (val as (p: T) => T)(hookSlots[i]) : val;
      };
      return [hookSlots[i], setState];
    },
    useRef<T>(init: T): { current: T } {
      const i = hookIdx++;
      if (!(i in hookSlots)) {
        hookSlots[i] = { current: init };
      }
      return hookSlots[i];
    },
    useCallback<T extends Function>(fn: T, deps: any[]): T {
      const i = hookIdx++;
      const prev = hookSlots[i];
      if (!prev || deps.some((d, idx) => !Object.is(d, prev.deps[idx]))) {
        hookSlots[i] = { fn, deps };
      }
      return hookSlots[i].fn;
    },
    useMemo<T>(fn: () => T, deps: any[]): T {
      const i = hookIdx++;
      const prev = hookSlots[i];
      if (!prev || deps.some((d, idx) => !Object.is(d, prev.deps[idx]))) {
        hookSlots[i] = { val: fn(), deps };
      }
      return hookSlots[i].val;
    },
    useEffect(create: () => void | (() => void), deps?: any[]) {
      const i = hookIdx++;
      effectQueue.push({ idx: i, deps, create });
    },
    useFocusEffect(cb: () => void | (() => void)) {
      const i = hookIdx++;
      const prev = hookSlots[i];
      if (!prev || !Object.is(prev.cb, cb)) {
        if (prev && typeof prev.cleanup === 'function') {
          prev.cleanup();
        }
        const cleanup = cb();
        hookSlots[i] = { cb, cleanup };
        focusCallbacks = [cb];
        focusCleanups = [cleanup];
      }
    },
    registerAppStateListener(cb: (state: string) => void) {
      appStateListeners.push(cb);
      return {
        remove: () => {
          appStateListeners = appStateListeners.filter((l) => l !== cb);
        },
      };
    },
  };
}

const harness = createHookTestHarness();

jest.mock('react', () => {
  const actual = jest.requireActual('react');
  const hooks = {
    useState: (init: any) => harness.useState(init),
    useRef: (init: any) => harness.useRef(init),
    useCallback: (fn: any, deps: any[]) => harness.useCallback(fn, deps),
    useMemo: (fn: any, deps: any[]) => harness.useMemo(fn, deps),
    useEffect: (fn: any, deps?: any[]) => harness.useEffect(fn, deps),
    useSyncExternalStore: (_subscribe: any, getSnapshot: () => any) => getSnapshot(),
    useDebugValue: () => {},
  };
  return {
    __esModule: true,
    ...actual,
    ...hooks,
    default: {
      ...actual,
      ...hooks,
    },
  };
});

jest.mock('react-native', () => ({
  AppState: {
    addEventListener: (_event: string, cb: (s: string) => void) => harness.registerAppStateListener(cb),
  },
  View: 'View',
  ScrollView: 'ScrollView',
  StyleSheet: { create: (s: any) => s, absoluteFill: {} },
  TouchableOpacity: 'TouchableOpacity',
  TextInput: 'TextInput',
  Alert: { alert: jest.fn() },
  Linking: { openSettings: jest.fn() },
  Modal: 'Modal',
  Platform: { OS: 'android', select: (obj: any) => obj.android ?? obj.default ?? obj.ios },
  NativeModules: {},
}));

jest.mock('react-i18next', () => ({
  useTranslation: () => ({ t: (k: string, opts?: any) => opts?.defaultValue ?? k }),
}));

jest.mock('react-native-safe-area-context', () => ({
  useSafeAreaInsets: () => ({ top: 0, bottom: 0, left: 0, right: 0 }),
}));

jest.mock('expo-router', () => ({
  useFocusEffect: (cb: () => void | (() => void)) => harness.useFocusEffect(cb),
  useRouter: () => mockRouter,
}));

jest.mock('@tanstack/react-query', () => ({
  useQueryClient: () => ({ invalidateQueries: jest.fn() }),
}));

let mockPermState: any = { granted: true, canAskAgain: true };
jest.mock('expo-camera', () => ({
  CameraView: 'CameraView',
  useCameraPermissions: () => [mockPermState, mockRequestPermission],
  Camera: {
    getCameraPermissionsAsync: (...args: any[]) => mockGetPermissionsAsync(...args),
    requestCameraPermissionsAsync: (...args: any[]) => mockRequestPermissionsAsync(...args),
  },
}));

jest.mock('expo-haptics', () => ({
  notificationAsync: (...args: any[]) => mockHapticsNotification(...args),
  NotificationFeedbackType: { Success: 'Success', Error: 'Error', Warning: 'Warning' },
}));

jest.mock('expo-constants', () => ({
  __esModule: true,
  default: { expoConfig: { version: '1.0.0' } },
  expoConfig: { version: '1.0.0' },
}));

jest.mock('lucide-react-native', () => new Proxy({}, { get: () => 'Icon' }));

jest.mock('../../src/store/themeStore', () => ({
  useThemeStore: () => ({
    tokens: new Proxy({}, { get: (_t, prop) => String(prop) }),
  }),
}));

jest.mock('../../src/store/authStore', () => ({
  useAuthStore: () => ({
    user: { id: 'u-1', name: 'Operator 1', employeeId: 'EMP-1', role: 'operator', factoryName: 'Unit A' },
    isDemoMode: false,
    serverPermissions: ['CAN_ENTER_PRODUCTION', 'CAN_CREATE_CARTON'],
  }),
}));

const mockStorageMap = new Map<string, string>();
jest.mock('@react-native-async-storage/async-storage', () => {
  const storageApi = {
    getItem: jest.fn(async (k: string) => mockStorageMap.get(k) ?? null),
    setItem: jest.fn(async (k: string, v: string) => {
      mockStorageMap.set(k, v);
    }),
    removeItem: jest.fn(async (k: string) => {
      mockStorageMap.delete(k);
    }),
  };
  return {
    __esModule: true,
    default: storageApi,
    ...storageApi,
  };
});

jest.mock('../../src/store/demoStore', () => ({
  useDemoStore: () => ({
    addScan: jest.fn(),
    submitProductionQty: jest.fn(),
    recentScans: [],
  }),
}));

jest.mock('../../src/store/actionFeedbackStore', () => ({
  showActionFeedback: (...args: any[]) => mockShowActionFeedback(...args),
  showConfirmSheet: (...args: any[]) => mockShowConfirmSheet(...args),
  showShareFormatPicker: (...args: any[]) => mockShowShareFormatPicker(...args),
  showSuccessWithShare: (...args: any[]) => mockShowSuccessWithShare(...args),
}));

jest.mock('../../src/services/api/apiClient', () => ({
  ApiError: class ApiError extends Error {
    statusCode: number;
    errorCode?: string;
    requestId?: string;
    constructor(msg: string, statusCode = 500, errorCode?: string, requestId?: string) {
      super(msg);
      this.statusCode = statusCode;
      this.errorCode = errorCode;
      this.requestId = requestId;
    }
  },
  apiRequest: (...args: any[]) => mockApiRequest(...args),
}));

jest.mock('../../src/services/api/useFactoryUpdates', () => ({
  invalidateOperationalFlow: jest.fn(),
}));

jest.mock('../../src/services/offline/offlineQueueService', () => ({
  enqueueProductionEvent: jest.fn(),
}));

jest.mock('../../src/features/operations/BundleEvidencePanel', () => ({
  BundleEvidencePanel: 'BundleEvidencePanel',
}));

jest.mock('../../src/features/operations/BundleDutyPanel', () => ({
  BundleDutyPanel: 'BundleDutyPanel',
}));

jest.mock('../../src/design-system/components/AppText', () => ({ AppText: 'AppText' }));
jest.mock('../../src/design-system/components/AppCard', () => ({ AppCard: 'AppCard' }));
jest.mock('../../src/design-system/components/AppButton', () => ({ AppButton: 'AppButton' }));
jest.mock('../../src/design-system/components/BarcodeResultCard', () => ({ BarcodeResultCard: 'BarcodeResultCard' }));
jest.mock('../../src/design-system/components/QuantityStepper', () => ({ QuantityStepper: 'QuantityStepper' }));
jest.mock('../../src/design-system/components/ConfirmSheet', () => ({ ConfirmSheet: 'ConfirmSheet' }));
jest.mock('../../src/design-system/components/StatusBadge', () => ({ StatusBadge: 'StatusBadge' }));

import { useScanInput } from '../../src/hooks/useScanInput';
import { useScanHistoryStore } from '../../src/store/scanHistoryStore';
// eslint-disable-next-line @typescript-eslint/no-var-requires
const scanScreenModule = '../../app/(app)/(tabs)/scan';
// eslint-disable-next-line @typescript-eslint/no-var-requires
const ScanTabScreen = require(scanScreenModule).default;

function findElements(node: any, predicate: (el: any) => boolean, out: any[] = []): any[] {
  if (!node || typeof node !== 'object') return out;
  if (Array.isArray(node)) {
    node.forEach((child) => findElements(child, predicate, out));
    return out;
  }
  if (predicate(node)) out.push(node);
  if (node.props?.children) findElements(node.props.children, predicate, out);
  return out;
}

function renderScreen(): any {
  harness.resetForRender();
  const tree = ScanTabScreen();
  harness.runEffects();
  return tree;
}

describe('Camera lifecycle & useScanInput regression suite', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    jest.useFakeTimers();
    harness.resetAll();
    mockPermState = { granted: true, canAskAgain: true };
    mockStorageMap.clear();
    useScanHistoryStore.setState({ entries: [], initialized: false });
  });

  afterEach(() => {
    jest.useRealTimers();
  });

  it('useScanInput memoizes resetBuffer across re-renders so useFocusEffect cleanup does not fire', () => {
    const cleanups = jest.fn();
    let latest: ReturnType<typeof useScanInput>;

    const renderHook = () => {
      harness.resetForRender();
      latest = useScanInput(jest.fn());
      // Simulates scan.tsx subscribing focus cleanup to resetBuffer
      const focusCb = harness.useCallback(() => () => cleanups(), [latest.resetBuffer]);
      harness.useFocusEffect(focusCb);
      harness.runEffects();
      return latest;
    };

    const r1 = renderHook();
    const r2 = renderHook();
    expect(Object.is(r1.resetBuffer, r2.resetBuffer)).toBe(true);
    r2.handleKeyInput('B');
    const r3 = renderHook();
    expect(Object.is(r2.resetBuffer, r3.resetBuffer)).toBe(true);
    expect(cleanups).not.toHaveBeenCalled();
  });

  it('keeps CameraView mounted across state updates, torch toggles, and re-renders until scanned or closed', async () => {
    let tree = renderScreen();
    const openBtn = findElements(tree, (el) => el.type === 'AppButton' && el.props?.title === 'production:openScannerCamera')[0];
    expect(openBtn).toBeDefined();

    await openBtn.props.onPress();
    tree = renderScreen();
    let modal = findElements(tree, (el) => el.type === 'Modal')[0];
    expect(modal.props.visible).toBe(true);
    let cam = findElements(tree, (el) => el.type === 'CameraView')[0];
    expect(cam).toBeDefined();

    // Multiple re-renders while camera is initializing MUST NOT close modal
    tree = renderScreen();
    tree = renderScreen();
    expect(findElements(tree, (el) => el.type === 'Modal')[0].props.visible).toBe(true);

    // onCameraReady transitions to SCANNING_ACTIVE without unmounting CameraView
    cam.props.onCameraReady();
    tree = renderScreen();
    expect(findElements(tree, (el) => el.type === 'Modal')[0].props.visible).toBe(true);
    expect(findElements(tree, (el) => el.type === 'StatusBadge' && el.props?.label === 'SCANNING ACTIVE').length).toBe(1);

    // Torch ON/OFF does not unmount CameraView
    const torchBtn = findElements(
      tree,
      (el) => el.type === 'TouchableOpacity' && JSON.stringify(el.props?.children).includes('common:torch'),
    )[0];
    torchBtn.props.onPress();
    tree = renderScreen();
    cam = findElements(tree, (el) => el.type === 'CameraView')[0];
    expect(cam.props.enableTorch).toBe(true);
    expect(findElements(tree, (el) => el.type === 'Modal')[0].props.visible).toBe(true);
  });

  it('requests permission when not granted and stays open across transient inactive AppState, closing only on background or blur', async () => {
    mockPermState = { granted: false, canAskAgain: true };
    mockRequestPermission.mockResolvedValue({ granted: true, canAskAgain: true });

    let tree = renderScreen();
    const openBtn = findElements(tree, (el) => el.type === 'AppButton' && el.props?.title === 'production:openScannerCamera')[0];
    await openBtn.props.onPress();
    expect(mockRequestPermission).toHaveBeenCalledTimes(1);

    tree = renderScreen();
    expect(findElements(tree, (el) => el.type === 'Modal')[0].props.visible).toBe(true);

    // Transient Android 'inactive' state (e.g. window/permission overlay) MUST keep camera open
    harness.emitAppState('inactive');
    tree = renderScreen();
    expect(findElements(tree, (el) => el.type === 'Modal')[0].props.visible).toBe(true);

    // Actual 'background' transition closes camera cleanly
    harness.emitAppState('background');
    tree = renderScreen();
    expect(findElements(tree, (el) => el.type === 'Modal')[0].props.visible).toBe(false);

    // Reopen and verify actual screen blur closes camera and resets CAMERA_INITIALIZING -> IDLE
    await findElements(tree, (el) => el.type === 'AppButton' && el.props?.title === 'production:openScannerCamera')[0].props.onPress();
    tree = renderScreen();
    expect(findElements(tree, (el) => el.type === 'Modal')[0].props.visible).toBe(true);
    harness.triggerFocusBlur();
    tree = renderScreen();
    expect(findElements(tree, (el) => el.type === 'Modal')[0].props.visible).toBe(false);
    expect(findElements(tree, (el) => el.type === 'StatusBadge' && el.props?.label === 'IDLE').length).toBe(1);
  });

  it('prevents stale close timers when closing and rapidly reopening camera, and handles init timeout', async () => {
    let tree = renderScreen();
    await findElements(tree, (el) => el.type === 'AppButton' && el.props?.title === 'production:openScannerCamera')[0].props.onPress();
    tree = renderScreen();

    // Explicit close starts 90ms deferred unmount timer
    const closeBtn = findElements(
      tree,
      (el) => el.type === 'TouchableOpacity' && JSON.stringify(el.props?.children).includes('Close'),
    )[0];
    closeBtn.props.onPress();

    // Reopen immediately before 90ms elapses
    await findElements(tree, (el) => el.type === 'AppButton' && el.props?.title === 'production:openScannerCamera')[0].props.onPress();
    tree = renderScreen();
    jest.advanceTimersByTime(100);
    tree = renderScreen();
    expect(findElements(tree, (el) => el.type === 'Modal')[0].props.visible).toBe(true);

    // Initialization timeout (8000ms without onCameraReady) closes camera with SCAN_ERROR
    jest.advanceTimersByTime(8100);
    jest.advanceTimersByTime(100);
    tree = renderScreen();
    expect(findElements(tree, (el) => el.type === 'Modal')[0].props.visible).toBe(false);
    expect(mockShowActionFeedback).toHaveBeenCalledWith(expect.objectContaining({ tone: 'error' }));
  });

  it('scans Code-128 & QR, prevents duplicate frame lookup, handles unknown 404, and supports native decoder fallback', async () => {
    mockApiRequest
      .mockResolvedValueOnce({
        id: 'bnd-1',
        bundleCode: 'BND-00521',
        jobCode: 'JOB-1001',
        size: 'L',
        color: 'Navy',
        quantity: 200,
      })
      .mockResolvedValueOnce([]); // route steps

    let tree = renderScreen();
    await findElements(tree, (el) => el.type === 'AppButton' && el.props?.title === 'production:openScannerCamera')[0].props.onPress();
    tree = renderScreen();
    const modalRoots = findElements(tree, (el) => typeof el.props?.onLayout === 'function' && el.props?.style?.length && el.props?.style[0]?.flex === 1);
    if (modalRoots[0]) {
      modalRoots[0].props.onLayout({ nativeEvent: { layout: { width: 390, height: 844 } } });
      tree = renderScreen();
    }
    let cam = findElements(tree, (el) => el.type === 'CameraView')[0];
    cam.props.onCameraReady();
    tree = renderScreen();
    cam = findElements(tree, (el) => el.type === 'CameraView')[0];

    const insideRoiBounds = { origin: { x: 80, y: 340 }, size: { width: 120, height: 60 } };
    // Rapid duplicate frames for Code-128 BND-00521 inside ROI: only 1 API call should execute
    cam.props.onBarcodeScanned({ data: 'BND-00521', type: 'code128', bounds: insideRoiBounds });
    cam.props.onBarcodeScanned({ data: 'BND-00521', type: 'code128', bounds: insideRoiBounds });
    jest.advanceTimersByTime(200);
    await Promise.resolve();
    await Promise.resolve();
    await Promise.resolve();
    await Promise.resolve();
    jest.advanceTimersByTime(120);
    expect(mockApiRequest).toHaveBeenCalledWith('/barcodes/resolve', expect.objectContaining({ method: 'POST' }));
    expect(mockApiRequest).toHaveBeenCalledTimes(2); // 1 resolve + 1 route

    // QR Code scan + 404 unregistered barcode
    const { ApiError } = require('../../src/services/api/apiClient');
    mockApiRequest.mockRejectedValueOnce(new ApiError('Not found', 404, 'BARCODE_NOT_RESOLVED', 'req-404'));
    tree = renderScreen();
    await findElements(tree, (el) => el.type === 'AppButton' && el.props?.title === 'production:openScannerCamera')[0].props.onPress();
    tree = renderScreen();
    const modalRoots2 = findElements(tree, (el) => typeof el.props?.onLayout === 'function' && el.props?.style?.length && el.props?.style[0]?.flex === 1);
    if (modalRoots2[0]) {
      modalRoots2[0].props.onLayout({ nativeEvent: { layout: { width: 390, height: 844 } } });
      tree = renderScreen();
    }
    cam = findElements(tree, (el) => el.type === 'CameraView')[0];
    cam.props.onCameraReady();
    tree = renderScreen();
    cam = findElements(tree, (el) => el.type === 'CameraView')[0];
    cam.props.onBarcodeScanned({ data: 'SF:BND:UNKNOWN-999', type: 'qr', bounds: insideRoiBounds });
    jest.advanceTimersByTime(200);
    await Promise.resolve();
    await Promise.resolve();
    await Promise.resolve();
    await Promise.resolve();
    jest.advanceTimersByTime(120);
    tree = renderScreen();
    expect(findElements(tree, (el) => el.type === 'StatusBadge' && el.props?.label === 'BARCODE UNREGISTERED').length).toBe(1);

    // Both scans must be preserved in persistent history without overriding previous barcode
    const savedHistory = useScanHistoryStore.getState().entries;
    expect(savedHistory.length).toBe(2);
    expect(savedHistory[0].barcode).toBe('SF:BND:UNKNOWN-999');
    expect(savedHistory[0].status).toBe('unregistered');
    expect(savedHistory[1].barcode).toBe('BND-00521');
    expect(savedHistory[1].status).toBe('resolved');
    expect(mockStorageMap.has('stitchflow_scan_history_v1')).toBe(true);

    // Tapping a saved history entry must display its data WITHOUT filling manual input or duplicating history
    mockApiRequest
      .mockResolvedValueOnce({
        id: 'bnd-1',
        bundleCode: 'BND-00521',
        jobCode: 'JOB-1001',
        size: 'L',
        color: 'Navy',
        quantity: 200,
      })
      .mockResolvedValueOnce([]);
    const historyRowBtn = findElements(
      tree,
      (el) => el.type === 'TouchableOpacity' && JSON.stringify(el.props?.children).includes('BND-00521'),
    )[0];
    historyRowBtn.props.onPress();
    await Promise.resolve();
    await Promise.resolve();
    await Promise.resolve();
    await Promise.resolve();
    tree = renderScreen();
    expect(useScanHistoryStore.getState().entries.length).toBe(2);
    const manualInput = findElements(tree, (el) => el.type === 'TextInput')[0];
    expect(manualInput.props.value).toBe('');
    expect(findElements(tree, (el) => el.type === 'StatusBadge' && el.props?.label === 'RESOLVED ENTITY').length).toBe(1);

    // Select & Clear removes only the selected history entry while preserving others
    const selectBtn = findElements(
      tree,
      (el) => el.type === 'TouchableOpacity' && JSON.stringify(el.props?.children).includes('Select'),
    )[0];
    selectBtn.props.onPress();
    tree = renderScreen();
    const selectRowBtn = findElements(
      tree,
      (el) => el.type === 'TouchableOpacity' && JSON.stringify(el.props?.children).includes('SF:BND:UNKNOWN-999'),
    )[0];
    selectRowBtn.props.onPress();
    tree = renderScreen();
    const clearSelectedBtn = findElements(
      tree,
      (el) => el.type === 'TouchableOpacity' && JSON.stringify(el.props?.children).includes('Clear (1)'),
    )[0];
    clearSelectedBtn.props.onPress();
    const confirmOpts = mockShowConfirmSheet.mock.calls[mockShowConfirmSheet.mock.calls.length - 1][0];
    confirmOpts.onConfirm();
    tree = renderScreen();
    expect(useScanHistoryStore.getState().entries.length).toBe(1);
    expect(useScanHistoryStore.getState().entries[0].barcode).toBe('BND-00521');

    // Native decoder fallback (takePictureAsync when native StitchFlowBarcode is absent)
    await findElements(tree, (el) => el.type === 'AppButton' && el.props?.title === 'production:openScannerCamera')[0].props.onPress();
    tree = renderScreen();
    cam = findElements(tree, (el) => el.type === 'CameraView')[0];
    cam.props.onCameraReady();
    tree = renderScreen();
    const microQrBtn = findElements(
      tree,
      (el) =>
        el.type === 'TouchableOpacity' &&
        typeof el.props?.disabled === 'boolean' &&
        JSON.stringify(el.props?.children).includes('MicroQR'),
    )[0];
    expect(microQrBtn.props.disabled).toBe(false);
    await microQrBtn.props.onPress();
    tree = renderScreen();
    expect(JSON.stringify(tree)).toContain('errors:nativeDecoderUnavailable');
    expect(findElements(tree, (el) => el.type === 'CameraView').length).toBe(1);
  });
});
