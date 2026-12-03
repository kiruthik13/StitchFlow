import {
  ProcessedBarcode,
  ScannerInputSource,
  processBarcodePayload,
} from '../barcode/barcodeProcessor';

/**
 * HID Keyboard-Wedge Scanner Adapter Interface
 *
 * Supports physical USB OTG, Bluetooth HID, and industrial Android handheld scanners
 * operating in Human Interface Device (HID) keyboard emulation mode.
 */
export interface BarcodeValidationResult {
  valid: boolean;
  normalized: string;
  reason?: string;
  errorCode?: ProcessedBarcode['errorCode'];
  processed?: ProcessedBarcode;
}

export function validateBarcodeFormat(
  raw: string,
  options?: { expoType?: string; inputSource?: ScannerInputSource },
): BarcodeValidationResult {
  const processed = processBarcodePayload(raw, options);
  return {
    valid: processed.valid,
    normalized: processed.normalizedValue,
    reason: processed.reason,
    errorCode: processed.errorCode,
    processed,
  };
}

export interface IHIDScannerAdapter {
  isHardwareConnected: boolean;
  lastScanAt: number | null;
  onBarcodeScanned: (callback: (barcode: string, processed?: ProcessedBarcode) => void) => () => void;
  emitScan: (barcode: string, source?: ScannerInputSource) => boolean;
  sendSimulatedScan: (barcode: string) => void;
}

export interface HIDAdapterConfig {
  prefixStrip?: string;
  suffixStrip?: string;
  cooldownMs?: number;
  defaultSource?: ScannerInputSource;
}

export class HIDKeyboardWedgeAdapter implements IHIDScannerAdapter {
  public isHardwareConnected = false;
  public lastScanAt: number | null = null;
  private lastBarcode = '';
  private listeners: ((barcode: string, processed?: ProcessedBarcode) => void)[] = [];
  private cooldownMs = 1200;
  private prefixStrip = '';
  private suffixStrip = '';
  private defaultSource: ScannerInputSource = 'hid';

  setConfig(config: HIDAdapterConfig): void {
    if (config.prefixStrip !== undefined) this.prefixStrip = config.prefixStrip;
    if (config.suffixStrip !== undefined) this.suffixStrip = config.suffixStrip;
    if (config.cooldownMs !== undefined && config.cooldownMs >= 0) {
      this.cooldownMs = config.cooldownMs;
    }
    if (config.defaultSource !== undefined) this.defaultSource = config.defaultSource;
  }

  resetCooldown(): void {
    this.lastBarcode = '';
    this.lastScanAt = null;
  }

  private applyStrip(raw: string): string {
    let cleaned = raw;
    if (this.prefixStrip && cleaned.startsWith(this.prefixStrip)) {
      cleaned = cleaned.slice(this.prefixStrip.length);
    }
    if (this.suffixStrip && cleaned.endsWith(this.suffixStrip)) {
      cleaned = cleaned.slice(0, cleaned.length - this.suffixStrip.length);
    }
    return cleaned;
  }

  onBarcodeScanned(callback: (barcode: string, processed?: ProcessedBarcode) => void): () => void {
    this.listeners.push(callback);
    return () => {
      this.listeners = this.listeners.filter((cb) => cb !== callback);
    };
  }

  emitScan(barcode: string, source: ScannerInputSource = this.defaultSource): boolean {
    const stripped = this.applyStrip(barcode);
    const check = validateBarcodeFormat(stripped, { inputSource: source });
    if (!check.valid || !check.processed) return false;
    const now = Date.now();
    if (check.normalized === this.lastBarcode && this.lastScanAt && now - this.lastScanAt < this.cooldownMs) {
      return false;
    }
    this.isHardwareConnected = true;
    this.lastBarcode = check.normalized;
    this.lastScanAt = now;
    this.listeners.forEach((cb) => cb(check.normalized, check.processed));
    return true;
  }

  sendSimulatedScan(barcode: string): void {
    this.emitScan(barcode, 'hid');
  }
}

export const hidScannerAdapter = new HIDKeyboardWedgeAdapter();
