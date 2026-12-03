# StitchFlow — P0 Barcode Scanner Pipeline Root Causes & Compatibility Matrix

**Date:** 2026-12-03  
**Scope:** End-to-end camera optical pipeline, native ZXing-C++ (`StitchFlowBarcodeModule`), specialized 1D CV (`stitchflow-1d-cv`), USB/Bluetooth HID keyboard-wedge input, manual entry, error diagnostics (`scanDiagnostics.ts`), and `/api/v1/barcodes/resolve`.

---

## 1. Identified Root Causes of `"Scan failed. Please try again."`

1. **Destructive 2200ms Automatic Capture Polling (`app/(app)/(tabs)/scan.tsx`)**:
   - Previously `setInterval(..., 2200)` repeatedly triggered `cameraRef.current.takePictureAsync({ quality: 0.55, skipProcessing: true })` while scanning was active.
   - Setting `busy = true` disabled `<CameraView onBarcodeScanned>` (ML Kit live streaming), interrupted Android CameraX `ImageAnalysis`, discarded orientation normalization via `skipProcessing: true`, and lacked `onCameraReady` / `onMountError` lifecycle readiness checks.
2. **Truncated GS1 / Binary Live Payloads (`app/(app)/(tabs)/scan.tsx`)**:
   - `onBarcodeScanned` previously read only `data` (`displayValue`) instead of `raw ?? data` (`rawValue`), losing FNC1 `\x1d` group separators on Android ML Kit scans.
3. **Variable-Length ITF Misclassification (`src/services/barcode/barcodeProcessor.ts`)**:
   - Expo Android maps all ML Kit `Barcode.FORMAT_ITF` codes to `'itf14'`. Non-14-digit variable-length ITF labels (e.g., 12-digit `000123456789`) were forced through ITF-14 Mod-10 checksum validation and rejected locally.
4. **HID Modifier Key Corruption & Double Submission (`src/hooks/useScanInput.ts`, `app/(app)/(tabs)/scan.tsx`)**:
   - `useScanInput` appended multi-character Android/Web key names (`Shift`, `Control`, `Alt`, `CapsLock`, `Unidentified`) into the buffer and lacked double-submission suppression between `onKeyPress` and `TextInput.onSubmitEditing`.
5. **Non-Packing Carton `403` & Generic Blanket Alerts (`app/(app)/(tabs)/scan.tsx`, `src/features/operations/CutStockView.tsx`)**:
   - Scanning a registered carton routed non-packing users (`store-dispatch`, `factory-manager`) directly to `/(app)/cartons/${id}` which fetched `/packing/cartons` (`CAN_CREATE_CARTON` only -> `403`).
   - Backend HTTP errors (`401`, `403`, `5xx`), network timeouts, and production stage completion (`completeLive`) errors collapsed to generic `errors:scanFailed` (`"Scan failed. Please try again."`).
6. **Expo Config Plugin Package Registration Gap (`plugins/withStitchFlowBarcodeDecoder.js`, `android-native/StitchFlowBarcodeModule.kt`)**:
   - Config plugin previously checked only `packages.apply {` in `MainApplication.kt` and omitted explicit Android `CAMERA` manifest declaration & camera-autofocus fallback; `StitchFlowBarcodeModule` lacked `getCapabilities` and ROI crop fallback on high-res photos.
7. **Backend Exact-Case Precedence & Multiline 2D Validation (`backend/src/modules/jobs/`)**:
   - `BarcodeInput` rejected `\r`/`\n`/`\t` inside legitimate 2D PDF417/QR payloads, and SQL `UPPER(...)` matching could match wrong case when exact-case match existed.

---

## 2. Truthful Barcode Symbology Compatibility Matrix

| Symbology | Decoder Tier | Status | Notes |
|---|---|---|---|
| **QR Code** | Tier 1 (`expo-camera` ML Kit) + HID/Manual | **Implemented** (Physical camera pending APK) | Preserves `raw ?? data`, exact case, multiline, leading zeros |
| **GS1 QR Code** | Tier 1 (ML Kit + `parseGs1Payload`) | **Implemented** | Extracts AIs (`00`, `01`, `10`, `11`, `17`, `21`, `37`) |
| **Data Matrix / GS1 DataMatrix** | Tier 1 (ML Kit + GS1) | **Implemented** | Preserves `\x1d` FNC1 separator |
| **PDF417** | Tier 1 (ML Kit) | **Implemented** | Supports multiline `\r`/`\n`/`\t` payloads in DTO & processor |
| **Aztec Code** | Tier 1 (ML Kit) | **Implemented** | Supported in `barcodeScannerSettings` & AIM `]z0` |
| **Code-128 / GS1-128** | Tier 1 (ML Kit + GS1) | **Implemented** | Preserves exact case, leading zeros, AIM `]C0`/`]C1` |
| **Code-39 / Full ASCII** | Tier 1 (ML Kit) | **Implemented** | Case & special ASCII preserved |
| **Code-93** | Tier 1 (ML Kit) | **Implemented** | Compact alphanumeric IDs |
| **ITF (Variable-length 2 of 5)** | Tier 1 (ML Kit `itf14` -> `ITF`) | **Implemented** | Fixed misclassification for even-digit non-14-length ITF |
| **ITF-14** | Tier 1 (ML Kit `itf14` -> `ITF_14`) | **Implemented** | 14-digit Mod-10 check digit verified |
| **EAN-13 / EAN-8 / UPC-A / UPC-E** | Tier 1 (ML Kit) | **Implemented** | Checksum verified with leading-zero preservation |
| **Codabar** | Tier 1 (ML Kit) | **Implemented** | Start/Stop A-D normalized |
| **Micro QR** | Tier 2 (`StitchFlowBarcodeModule` ZXing-C++) | **Native decoder required** | Requires custom Dev Client / EAS APK; Expo Go degrades gracefully with `DECODER_UNAVAILABLE` |
| **GS1 DataBar (Omni / Expanded)** | Tier 2 (`StitchFlowBarcodeModule` ZXing-C++) | **Native decoder required** | Requires custom Dev Client / EAS APK |
| **Code-11** | Tier 3 (`stitchflow-1d-cv`) | **Image fixture verified** (`TC-22_code11.png`) | Verified on real PNG pixels (`12`, `checksumValid: true`); physical camera pending APK |
| **MSI / MSI Plessey** | Tier 3 (`stitchflow-1d-cv`) | **Image fixture verified** (`TC-23_msi.png`) | Verified on real PNG pixels (`12`, Mod-10); physical camera pending APK |
| **Pharmacode 1-Track** | Tier 3 (`stitchflow-1d-cv`) | **Image fixture verified** (`TC-24_pharmacode.png`) | Explicit optical fallback mode (`12`); physical camera pending APK |
| **Pharmacode 2-Track** | Tier 3 (`stitchflow-1d-cv`) | **Image fixture verified** (`TC-25_pharmacode2.png`) | Verified on real PNG pixels (`32`); physical camera pending APK |
| **Industrial / Standard 2 of 5** | Tier 3 (`stitchflow-1d-cv`) | **Image fixture verified** (`TC-26_industrial2of5.png`) | Verified on real PNG pixels (`12`); physical camera pending APK |
| **Flattermarken** | Tier 3 (`decodeFlattermarkenTemplateFromGrayscale`) | **Implemented** (Controlled template) | Requires known registration `pitchPx` + `expectedDigits`; unit-tested on synthetic grayscale |
| **MicroPDF417** | Camera unsupported | **Unsupported** (Camera) | Allowed via USB/Bluetooth HID keyboard wedge or manual entry only |
| **USB / Bluetooth HID Scanner** | `useScanInput` + `HIDKeyboardWedgeAdapter` | **Implemented** (Unit-tested; physical HID pending) | Filters `Shift`/`Control`/`Alt`/`CapsLock`, configurable prefix/suffix strip, cooldown deduplication |
