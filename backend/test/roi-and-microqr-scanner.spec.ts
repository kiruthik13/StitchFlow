import * as fs from 'fs';
import * as path from 'path';
import {
  computeAdaptiveRoiRect,
  evaluateCandidateInRoi,
  mapPreviewRoiToNormalizedImageRoi,
} from '../../src/services/barcode/roiGeometry';
import {
  evaluateFrameCandidatesInRoi,
  LiveRoiCandidateCollector,
} from '../../src/services/barcode/multiCandidateEvaluator';
import {
  decodeCapturedCameraFrame,
  getNativeBarcodeCapabilities,
} from '../../src/services/barcode/cameraFrameDecoder';
import {
  getScannerErrorTranslationKey,
  ScannerErrorCode,
} from '../../src/services/barcode/scanDiagnostics';

const enErrors = JSON.parse(
  fs.readFileSync(path.resolve(__dirname, '../../src/i18n/locales/en/errors.json'), 'utf8'),
);
const taErrors = JSON.parse(
  fs.readFileSync(path.resolve(__dirname, '../../src/i18n/locales/ta/errors.json'), 'utf8'),
);
const hiErrors = JSON.parse(
  fs.readFileSync(path.resolve(__dirname, '../../src/i18n/locales/hi/errors.json'), 'utf8'),
);

describe('Industrial Precision ROI & MicroQR Scanner Pipeline', () => {
  const portraitPreview = { width: 390, height: 844 };
  const roi = computeAdaptiveRoiRect(portraitPreview, 'auto');

  describe('Strict ROI Geometry & Coordinate Normalization', () => {
    it('accepts a single barcode completely inside ROI', () => {
      const res = evaluateCandidateInRoi(
        {
          bounds: {
            origin: { x: roi.x + 20, y: roi.y + 20 },
            size: { width: 100, height: 60 },
          },
        },
        roi,
      );
      expect(res.status).toBe('INSIDE_ROI');
    });

    it('ignores a barcode completely outside ROI', () => {
      const res = evaluateCandidateInRoi(
        {
          bounds: {
            origin: { x: 5, y: 10 },
            size: { width: 80, height: 40 },
          },
        },
        roi,
      );
      expect(res.status).toBe('OUTSIDE_ROI');
    });

    it('rejects a barcode partially inside ROI', () => {
      const res = evaluateCandidateInRoi(
        {
          bounds: {
            origin: { x: roi.x - 20, y: roi.y + 20 },
            size: { width: 80, height: 50 },
          },
        },
        roi,
      );
      expect(res.status).toBe('PARTIALLY_INSIDE_ROI');
    });

    it('handles rotated cornerPoints polygons accurately inside and clipped outside ROI', () => {
      const cx = roi.x + roi.width / 2;
      const cy = roi.y + roi.height / 2;
      const insideRotated = evaluateCandidateInRoi(
        {
          cornerPoints: [
            { x: cx, y: cy - 30 },
            { x: cx + 30, y: cy },
            { x: cx, y: cy + 30 },
            { x: cx - 30, y: cy },
          ],
        },
        roi,
      );
      expect(insideRotated.status).toBe('INSIDE_ROI');

      const clippedRotated = evaluateCandidateInRoi(
        {
          cornerPoints: [
            { x: roi.x + 10, y: roi.y - 10 },
            { x: roi.x + 40, y: roi.y + 20 },
            { x: roi.x + 10, y: roi.y + 50 },
            { x: roi.x - 15, y: roi.y + 20 },
          ],
        },
        roi,
      );
      expect(clippedRotated.status).toBe('PARTIALLY_INSIDE_ROI');
    });

    it('rejects missing, negative, NaN, and zero-area bounding geometry', () => {
      expect(evaluateCandidateInRoi(undefined, roi).status).toBe('INVALID_GEOMETRY');
      expect(
        evaluateCandidateInRoi({ bounds: { origin: { x: -5, y: roi.y }, size: { width: 50, height: 50 } } }, roi)
          .status,
      ).toBe('INVALID_GEOMETRY');
      expect(
        evaluateCandidateInRoi({ bounds: { origin: { x: Number.NaN, y: roi.y }, size: { width: 50, height: 50 } } }, roi)
          .status,
      ).toBe('INVALID_GEOMETRY');
      expect(
        evaluateCandidateInRoi({ bounds: { origin: { x: roi.x + 10, y: roi.y + 10 }, size: { width: 0, height: 40 } } }, roi)
          .status,
      ).toBe('INVALID_GEOMETRY');
    });

    it('adapts ROI cleanly across 1D/2D modes, screen resolutions, aspect ratios, and aspect-fill image crops', () => {
      const smallPhone = { width: 320, height: 568 };
      const tablet = { width: 800, height: 1280 };
      const roi1d = computeAdaptiveRoiRect(smallPhone, '1d');
      const roi2d = computeAdaptiveRoiRect(tablet, '2d');

      expect(roi1d.width).toBeGreaterThan(roi1d.height);
      expect(roi2d.width).toBe(roi2d.height);
      expect(roi1d.x).toBeGreaterThanOrEqual(0);
      expect(roi2d.y).toBeGreaterThanOrEqual(0);

      // 390x844 portrait preview (aspect ~0.462) displaying a 3000x4000 (aspect 0.75) captured photo via aspect-fill
      const norm = mapPreviewRoiToNormalizedImageRoi(roi, portraitPreview, { width: 3000, height: 4000 });
      expect(norm.left).toBeGreaterThan(0.15);
      expect(norm.left + norm.width).toBeLessThan(0.85);
      expect(norm.top).toBeGreaterThan(0.2);
      expect(norm.top + norm.height).toBeLessThan(0.8);
    });
  });

  describe('Deterministic Multi-Barcode & Duplicate Handling', () => {
    it('accepts only the inside barcode when multiple outside barcodes are also present', () => {
      const decision = evaluateFrameCandidatesInRoi(
        [
          {
            rawPayload: 'OUTSIDE-1',
            geometry: { bounds: { origin: { x: 10, y: 10 }, size: { width: 70, height: 30 } } },
          },
          {
            rawPayload: 'OUTSIDE-2',
            geometry: { bounds: { origin: { x: 10, y: 760 }, size: { width: 70, height: 30 } } },
          },
          {
            rawPayload: 'BND-00521',
            geometry: { bounds: { origin: { x: roi.x + 30, y: roi.y + 30 }, size: { width: 120, height: 50 } } },
          },
        ],
        roi,
      );
      expect(decision.action).toBe('ACCEPT_SINGLE');
      if (decision.action === 'ACCEPT_SINGLE') {
        expect(decision.candidate.rawPayload).toBe('BND-00521');
      }
    });

    it('rejects multiple distinct barcodes inside ROI (e.g., QR + Code 128 together)', () => {
      const decision = evaluateFrameCandidatesInRoi(
        [
          {
            rawPayload: 'BND-00521',
            symbology: 'CODE_128',
            geometry: { bounds: { origin: { x: roi.x + 15, y: roi.y + 20 }, size: { width: 100, height: 40 } } },
          },
          {
            rawPayload: 'JOB-1001',
            symbology: 'QR_CODE',
            geometry: { bounds: { origin: { x: roi.x + 150, y: roi.y + 20 }, size: { width: 80, height: 80 } } },
          },
        ],
        roi,
      );
      expect(decision.action).toBe('REJECT_MULTIPLE_IN_ROI');
      if (decision.action === 'REJECT_MULTIPLE_IN_ROI') {
        expect(decision.errorCode).toBe('MULTIPLE_BARCODES_IN_ROI');
        expect(decision.reason).toBe('Position only one barcode inside the frame.');
      }
    });

    it('rejects two physical labels containing the SAME payload at different ROI coordinates', () => {
      const decision = evaluateFrameCandidatesInRoi(
        [
          {
            rawPayload: 'BND-00521',
            geometry: { bounds: { origin: { x: roi.x + 10, y: roi.y + 20 }, size: { width: 80, height: 40 } } },
          },
          {
            rawPayload: 'BND-00521',
            geometry: { bounds: { origin: { x: roi.x + 180, y: roi.y + 120 }, size: { width: 80, height: 40 } } },
          },
        ],
        roi,
      );
      expect(decision.action).toBe('REJECT_MULTIPLE_IN_ROI');
    });

    it('collects live burst callbacks and suppresses repeated detection of the same target', () => {
      const collector = new LiveRoiCandidateCollector({ windowMs: 180, duplicateCooldownMs: 1500 });

      // Outside ROI ignored immediately without starting burst
      expect(
        collector.ingest(
          {
            rawPayload: 'OUTSIDE-X',
            geometry: { bounds: { origin: { x: 5, y: 5 }, size: { width: 40, height: 40 } } },
          },
          roi,
          1000,
        ).action,
      ).toBe('IGNORE_OUTSIDE_ROI');

      // Single inside candidate buffers and then accepts
      const first = collector.ingest(
        {
          rawPayload: 'BND-00522',
          geometry: { bounds: { origin: { x: roi.x + 40, y: roi.y + 40 }, size: { width: 90, height: 50 } } },
        },
        roi,
        1050,
      );
      expect(first.action).toBe('BUFFERING');
      const finalized = collector.finalizeBurst();
      expect(finalized.action).toBe('ACCEPT_SINGLE');

      collector.markAccepted('BND-00522', 1230);
      expect(collector.shouldSuppressDuplicate('BND-00522', 1500)).toBe(true);
      expect(collector.shouldSuppressDuplicate('BND-00522', 3000)).toBe(false);
    });
  });

  describe('Native StitchFlowBarcode Contract, MicroQR Errors & Localization', () => {
    it('verifies TC-19 MicroQR fixture exists on disk as valid PNG', () => {
      const tc19Path = path.resolve(__dirname, '../../test-fixtures/barcodes/TC-19_microqrcode.png');
      expect(fs.existsSync(tc19Path)).toBe(true);
      const buf = fs.readFileSync(tc19Path);
      expect(buf.slice(0, 4).toString('hex')).toBe('89504e47');
    });

    it('reports Expo Go / unavailable native module accurately without crashing', async () => {
      const caps = await getNativeBarcodeCapabilities();
      expect(caps.available).toBe(false);
      const res = await decodeCapturedCameraFrame('file:///tmp/microqr.jpg', {
        roiRect: roi,
        previewSize: portraitPreview,
        scannerMode: '2d',
      });
      expect(res.decoded).toBe(false);
      expect(res.errorCode).toBe('DECODER_UNAVAILABLE');
    });

    it('preserves distinct native error codes across mocked StitchFlowBarcode invocations', async () => {
      const rn = require('react-native');
      const origPlatform = rn.Platform.OS;
      const origNative = rn.NativeModules.StitchFlowBarcode;

      rn.Platform.OS = 'android';
      try {
        for (const [nativeCode, expectedCode] of [
          ['IMAGE_FILE_UNREADABLE', 'IMAGE_FILE_UNREADABLE'],
          ['INVALID_IMAGE_DIMENSIONS', 'INVALID_IMAGE_DIMENSIONS'],
          ['ROI_EXTRACTION_FAILED', 'ROI_EXTRACTION_FAILED'],
          ['MULTIPLE_BARCODES_IN_ROI', 'MULTIPLE_BARCODES_IN_ROI'],
          ['BARCODE_PARTIALLY_INSIDE_ROI', 'BARCODE_PARTIALLY_INSIDE_ROI'],
          ['NATIVE_DECODER_INITIALIZATION_FAILED', 'NATIVE_DECODER_INITIALIZATION_FAILED'],
          ['MICRO_QR_NOT_DETECTED', 'MICRO_QR_NOT_DETECTED'],
        ] as const) {
          rn.NativeModules.StitchFlowBarcode = {
            decodeOrExtractRoi: jest.fn().mockResolvedValue({
              decoded: false,
              errorCode: nativeCode,
              reason: `Simulated ${nativeCode}`,
            }),
            getCapabilities: jest.fn().mockResolvedValue({
              available: true,
              decoder: 'zxing-cpp',
              zxingVersion: '2.2.0',
              formats: ['MICRO_QR_CODE', 'QR_CODE'],
            }),
          };

          const outcome = await decodeCapturedCameraFrame('file:///cache/mqr.jpg', {
            roiRect: roi,
            previewSize: portraitPreview,
            scannerMode: '2d',
          });
          expect(outcome.decoded).toBe(false);
          expect(outcome.errorCode).toBe(expectedCode);
        }

        // Successful MicroQR decode returns MQR42 cleanly
        rn.NativeModules.StitchFlowBarcode.decodeOrExtractRoi = jest.fn().mockResolvedValue({
          decoded: true,
          text: 'MQR42',
          format: 'MICRO_QR_CODE',
          decoder: 'zxing-cpp',
          processingDurationMs: 42,
        });
        const ok = await decodeCapturedCameraFrame('file:///cache/mqr.jpg', {
          roiRect: roi,
          previewSize: portraitPreview,
          scannerMode: '2d',
        });
        expect(ok.decoded).toBe(true);
        expect(ok.rawText).toBe('MQR42');
        expect(ok.symbology).toBe('MICRO_QR_CODE');
        expect(ok.decoder).toBe('zxing-cpp');
      } finally {
        rn.Platform.OS = origPlatform;
        rn.NativeModules.StitchFlowBarcode = origNative;
      }
    });

    it('provides localized English, Tamil, and Hindi messages for every scanner error code without lighting blame on capture failure', () => {
      const codes: ScannerErrorCode[] = [
        'CAMERA_PERMISSION_DENIED',
        'CAMERA_NOT_READY',
        'CAMERA_INITIALIZATION_TIMEOUT',
        'CAMERA_CAPTURE_FAILED',
        'IMAGE_FILE_UNREADABLE',
        'INVALID_IMAGE_DIMENSIONS',
        'ROI_EXTRACTION_FAILED',
        'INVALID_BARCODE_GEOMETRY',
        'BARCODE_OUTSIDE_ROI',
        'BARCODE_PARTIALLY_INSIDE_ROI',
        'MULTIPLE_BARCODES_IN_ROI',
        'NATIVE_DECODER_UNAVAILABLE',
        'NATIVE_DECODER_INITIALIZATION_FAILED',
        'NATIVE_DECODER_FAILED',
        'MICRO_QR_NOT_DETECTED',
        'BARCODE_NOT_DETECTED',
        'UNSUPPORTED_BARCODE_FORMAT',
        'INVALID_BARCODE_PAYLOAD',
        'BARCODE_RESOLUTION_FAILED',
      ];

      for (const code of codes) {
        const key = getScannerErrorTranslationKey(code).replace('errors:', '');
        expect(typeof enErrors[key]).toBe('string');
        expect(enErrors[key].length).toBeGreaterThan(5);
        expect(typeof taErrors[key]).toBe('string');
        expect(taErrors[key].length).toBeGreaterThan(5);
        expect(typeof hiErrors[key]).toBe('string');
        expect(hiErrors[key].length).toBeGreaterThan(5);
      }

      expect(enErrors.cameraCaptureFailed.toLowerCase()).not.toContain('lighting');
      expect(enErrors.multipleBarcodesInRoi).toBe('Position only one barcode inside the frame.');
    });
  });
});
