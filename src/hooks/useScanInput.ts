import { useState, useCallback, useRef } from 'react';
import { validateBarcodeFormat } from '../services/adapters/hidScannerAdapter';

export interface ScanCaptureMeta {
  source: 'hid' | 'bluetooth_hid' | 'usb_hid' | 'manual';
  avgKeystrokeMs: number;
}

export interface UseScanInputOptions {
  prefixStrip?: string;
  suffixStrip?: string;
  defaultHidSource?: 'hid' | 'bluetooth_hid' | 'usb_hid';
}

/**
 * Hook for capturing input from an external hardware scanner (USB OTG / Bluetooth HID keyboard wedge).
 * Hardware scanners typically emit keystrokes < 60ms apart followed by Enter (\r / \n) or Tab (\t).
 */
export function useScanInput(
  onScan: (code: string, meta: ScanCaptureMeta) => void,
  options: UseScanInputOptions = {},
) {
  const [buffer, setBuffer] = useState('');
  const lastKeystrokeRef = useRef<number>(0);
  const intervalsRef = useRef<number[]>([]);

  const submitBuffer = useCallback(
    (rawInput?: string, forcedSource?: 'hid' | 'bluetooth_hid' | 'usb_hid' | 'manual') => {
      const candidateRaw = rawInput ?? buffer;
      if (!candidateRaw) return false;

      let cleaned = candidateRaw;
      if (options.prefixStrip && cleaned.startsWith(options.prefixStrip)) {
        cleaned = cleaned.slice(options.prefixStrip.length);
      }
      if (options.suffixStrip && cleaned.endsWith(options.suffixStrip)) {
        cleaned = cleaned.slice(0, cleaned.length - options.suffixStrip.length);
      }

      const check = validateBarcodeFormat(cleaned, { inputSource: forcedSource ?? 'hid' });
      const intervals = intervalsRef.current;
      const avgKeystrokeMs = intervals.length
        ? Math.round(intervals.reduce((sum, v) => sum + v, 0) / intervals.length)
        : 0;

      setBuffer('');
      intervalsRef.current = [];
      lastKeystrokeRef.current = 0;

      if (!check.valid || !check.normalized) {
        return false;
      }

      const source: ScanCaptureMeta['source'] =
        forcedSource ??
        (intervals.length >= 3 && avgKeystrokeMs <= 60
          ? (options.defaultHidSource ?? 'hid')
          : 'manual');

      onScan(check.normalized, { source, avgKeystrokeMs });
      return true;
    },
    [buffer, onScan, options.defaultHidSource, options.prefixStrip, options.suffixStrip],
  );

  const handleKeyInput = useCallback((char: string) => {
    if (!char) return;
    const now = Date.now();
    if (char === '\n' || char === '\r' || char === '\t' || char === 'Enter' || char === 'Tab') {
      submitBuffer();
      return;
    }

    if (char === 'Backspace') {
      setBuffer((prev) => (prev.length > 0 ? prev.slice(0, -1) : prev));
      lastKeystrokeRef.current = now;
      return;
    }

    // Ignore multi-character Android/Web key names (Shift, Control, Alt, CapsLock, Unidentified, etc.)
    if (char.length > 1) {
      return;
    }

    const charCode = char.charCodeAt(0);
    // Preserve GS1 FNC1 (0x1D) and printable chars; skip other C0 controls
    if (charCode !== 0x1d && charCode < 0x20) {
      return;
    }

    const delta = lastKeystrokeRef.current ? now - lastKeystrokeRef.current : 0;
    if (delta > 150 && buffer.length > 0) {
      setBuffer(char);
      intervalsRef.current = [];
    } else {
      if (delta > 0) intervalsRef.current.push(delta);
      setBuffer((prev) => prev + char);
    }
    lastKeystrokeRef.current = now;
  }, [buffer, submitBuffer]);

  const resetBuffer = useCallback(() => {
    setBuffer('');
    intervalsRef.current = [];
    lastKeystrokeRef.current = 0;
  }, []);

  return {
    buffer,
    handleKeyInput,
    submitBuffer,
    resetBuffer,
  };
}
