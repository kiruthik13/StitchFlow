import * as fs from 'fs';
import * as path from 'path';
import { NotFoundException } from '@nestjs/common';
import { validate } from 'class-validator';
import { plainToInstance } from 'class-transformer';
const { PNG } = require('pngjs');
import { processBarcodePayload } from '../../src/services/barcode/barcodeProcessor';
import { HIDKeyboardWedgeAdapter } from '../../src/services/adapters/hidScannerAdapter';
import { rgbaToGrayscale, decodeSpecializedFromGrayscale, decodePharmacode2TrackFromGrayscale } from '../../src/services/barcode/specialized1dDecoder';
import { BarcodeInput } from '../src/modules/jobs/job-workflow.dto';
import { extractLookupCandidates } from '../src/modules/jobs/barcode-processor';
import { JobWorkflowService } from '../src/modules/jobs/job-workflow.service';
import { DatabaseService } from '../src/database/database.service';
import { AuditService } from '../src/modules/audit/audit.service';
import { AuthenticatedUser } from '../src/common/types/auth-user.type';

jest.mock('react-native', () => ({
  Platform: { OS: 'android', Version: 34 },
  NativeModules: {},
}), { virtual: true });

jest.mock('expo-constants', () => ({
  __esModule: true,
  default: {
    deviceName: 'IndustrialHandheld',
    expoConfig: { version: '1.0.0' },
  },
}), { virtual: true });

jest.mock('@react-native-async-storage/async-storage', () => ({
  __esModule: true,
  default: { getItem: jest.fn(), setItem: jest.fn(), removeItem: jest.fn() },
}), { virtual: true });

jest.mock('expo-secure-store', () => ({
  isAvailableAsync: jest.fn().mockResolvedValue(false),
  getItemAsync: jest.fn().mockResolvedValue(null),
  setItemAsync: jest.fn().mockResolvedValue(undefined),
  deleteItemAsync: jest.fn().mockResolvedValue(undefined),
}), { virtual: true });

const {
  clearScannerDiagnostics,
  classifyProductionUpdateError,
  classifyResolutionError,
  getScannerDiagnostics,
  recordScannerDiagnostic,
} = require('../../src/services/barcode/scanDiagnostics');
const {
  decodeCapturedCameraFrame,
  getNativeBarcodeCapabilities,
  isNativeBarcodeDecoderAvailable,
} = require('../../src/services/barcode/cameraFrameDecoder');
const { ApiError } = require('../../src/services/api/apiClient');

const supervisorUser: AuthenticatedUser = {
  id: 'user-sup-1',
  email: 'sup@stitchflow.dev',
  employeeId: 'EMP-SUP01',
  name: 'Line Supervisor',
  role: 'supervisor',
  accountStatus: 'active',
  organizationId: '11111111-1111-1111-1111-111111111111',
  assignedFactoryIds: ['22222222-2222-2222-2222-222222222201'],
  primaryFactoryId: '22222222-2222-2222-2222-222222222201',
  permissions: ['CAN_LOOKUP_BARCODE', 'CAN_VIEW_JOBS'],
};

describe('Barcode Scanner Pipeline Hardening & Root-Cause Regressions', () => {
  it('distinguishes variable-length ITF from 14-digit ITF-14 when Expo reports itf14', () => {
    const varItf = processBarcodePayload('000123456789', { expoType: 'itf14', inputSource: 'camera' });
    expect(varItf.valid).toBe(true);
    expect(varItf.symbology).toBe('ITF');
    expect(varItf.normalizedValue).toBe('000123456789');

    const validItf14 = processBarcodePayload('00012345678905', { expoType: 'itf14', inputSource: 'camera' });
    expect(validItf14.valid).toBe(true);
    expect(validItf14.symbology).toBe('ITF_14');
    expect(validItf14.checksumValid).toBe(true);

    const badItf14 = processBarcodePayload('00012345678909', { expoType: 'itf14', inputSource: 'camera' });
    expect(badItf14.valid).toBe(false);
    expect(badItf14.errorCode).toBe('INVALID_CHECKSUM');
  });

  it('preserves exact case, leading zeros, GS1 FNC1 separators, and rejects NUL control bytes', () => {
    const customQr = processBarcodePayload('LotCase-00091-AbC', { expoType: 'qr', inputSource: 'camera' });
    expect(customQr.valid).toBe(true);
    expect(customQr.normalizedValue).toBe('LotCase-00091-AbC');

    const gs1 = processBarcodePayload(']C1010123456789012810LOT42\x1d21SER0099\x1d37150', {
      expoType: 'code128',
      inputSource: 'camera',
    });
    expect(gs1.valid).toBe(true);
    expect(gs1.symbology).toBe('GS1_128');
    expect(gs1.gs1?.gtin).toBe('01234567890128');
    expect(gs1.gs1?.serialNumber).toBe('SER0099');
    expect(gs1.gs1?.count).toBe('150');

    const loc = processBarcodePayload('loc-raw-a1', { inputSource: 'manual' });
    expect(loc.valid).toBe(true);
    expect(loc.normalizedValue).toBe('LOC-raw-a1');

    const multiline2d = processBarcodePayload('JOB-1001\nLOT42\nQTY200', {
      expoType: 'pdf417',
      inputSource: 'camera',
    });
    expect(multiline2d.valid).toBe(true);

    const badCtrl = processBarcodePayload('BND\x001001', { inputSource: 'manual' });
    expect(badCtrl.valid).toBe(false);
    expect(badCtrl.errorCode).toBe('INVALID_BARCODE_PAYLOAD');
  });

  it('supports HID prefix/suffix stripping, duplicate cooldown suppression, and cooldown reset', () => {
    const adapter = new HIDKeyboardWedgeAdapter();
    const received: Array<{ code: string; source?: string }> = [];
    adapter.onBarcodeScanned((code, processed) => {
      received.push({ code, source: processed?.inputSource });
    });
    adapter.setConfig({
      prefixStrip: 'STX|',
      suffixStrip: '|ETX',
      cooldownMs: 5000,
      defaultSource: 'bluetooth_hid',
    });

    expect(adapter.emitScan('STX|BND-00521|ETX')).toBe(true);
    expect(received).toHaveLength(1);
    expect(received[0]).toEqual({ code: 'BND-00521', source: 'bluetooth_hid' });

    // Suppressed duplicate inside cooldown window
    expect(adapter.emitScan('STX|BND-00521|ETX')).toBe(false);
    expect(received).toHaveLength(1);

    adapter.resetCooldown();
    expect(adapter.emitScan('STX|BND-00521|ETX')).toBe(true);
    expect(received).toHaveLength(2);
  });

  it('classifies all scanner HTTP/network/stage errors specifically and records redacted diagnostics', () => {
    clearScannerDiagnostics();
    expect(classifyResolutionError(new ApiError(0, 'ERR_REQUEST_TIMEOUT', 'timeout')).errorCode).toBe('NETWORK_UNAVAILABLE');
    expect(classifyResolutionError(new ApiError(401, 'ERR_UNAUTHORIZED', 'expired')).errorCode).toBe('SESSION_EXPIRED');
    expect(classifyResolutionError(new ApiError(403, 'ERR_INSUFFICIENT_PERMISSION', 'denied')).errorCode).toBe('ACCESS_DENIED');
    expect(classifyResolutionError(new ApiError(404, 'ERR_NOT_FOUND', 'missing')).errorCode).toBe('BARCODE_NOT_RESOLVED');
    expect(classifyResolutionError(new ApiError(400, 'ERR_VALIDATION', 'bad')).errorCode).toBe('INVALID_BARCODE_PAYLOAD');
    expect(classifyResolutionError(new ApiError(502, 'ERR_BAD_GATEWAY', 'down')).errorCode).toBe('SERVER_ERROR');
    expect(classifyProductionUpdateError(new ApiError(409, 'ERR_STAGE_CONFLICT', 'blocked')).errorCode).toBe('PRODUCTION_UPDATE_FAILED');
    expect(classifyProductionUpdateError(new ApiError(403, 'ERR_FORBIDDEN', 'no perm')).errorCode).toBe('ACCESS_DENIED');

    recordScannerDiagnostic({
      state: 'SCAN_ERROR',
      errorCode: 'BARCODE_NOT_RESOLVED',
      symbology: 'QR_CODE',
      inputSource: 'camera',
      httpStatus: 404,
      requestId: 'req-abc-123',
      summary: 'Decoded QR not registered',
    });
    const logs = getScannerDiagnostics();
    expect(logs).toHaveLength(1);
    expect(logs[0]).toMatchObject({
      state: 'SCAN_ERROR',
      errorCode: 'BARCODE_NOT_RESOLVED',
      deviceModel: 'IndustrialHandheld',
      appVersion: '1.0.0',
      requestId: 'req-abc-123',
    });
  });

  it('degrades gracefully when StitchFlowBarcode native module is missing', async () => {
    expect(isNativeBarcodeDecoderAvailable()).toBe(false);
    const caps = await getNativeBarcodeCapabilities();
    expect(caps.available).toBe(false);
    const outcome = await decodeCapturedCameraFrame('file:///tmp/frame.jpg');
    expect(outcome.decoded).toBe(false);
    expect(outcome.errorCode).toBe('DECODER_UNAVAILABLE');
  });

  it('decodes real generated specialized 1D PNG fixtures via Tier 3 pixel decoder', () => {
    const fixtureDir = path.resolve(__dirname, '../../test-fixtures/barcodes');
    const specializedCases = [
      { file: 'TC-22_code11.png', symbology: 'CODE_11', expected: '12', twoTrack: false, allowPharmacode: false },
      { file: 'TC-23_msi.png', symbology: 'MSI', expected: '12', twoTrack: false, allowPharmacode: false },
      { file: 'TC-24_pharmacode.png', symbology: 'PHARMACODE_1T', expected: '12', twoTrack: false, allowPharmacode: true },
      { file: 'TC-25_pharmacode2.png', symbology: 'PHARMACODE_2T', expected: '32', twoTrack: true, allowPharmacode: false },
      { file: 'TC-26_industrial2of5.png', symbology: 'INDUSTRIAL_2_OF_5', expected: '12', twoTrack: false, allowPharmacode: false },
    ];

    const failures: string[] = [];
    for (const tc of specializedCases) {
      const pngPath = path.join(fixtureDir, tc.file);
      const png = PNG.sync.read(fs.readFileSync(pngPath));
      const gray = rgbaToGrayscale(new Uint8Array(png.data), png.width, png.height);
      const result = tc.twoTrack
        ? decodePharmacode2TrackFromGrayscale(gray, png.width, png.height)
        : decodeSpecializedFromGrayscale(gray, png.width, png.height, { allowPharmacode: tc.allowPharmacode });
      if (!result || !result.decoded || result.symbology !== tc.symbology || result.value !== tc.expected) {
        failures.push(`${tc.file}: got ${JSON.stringify(result)}`);
      }
    }
    expect(failures).toEqual([]);
  });

  it('validates backend BarcodeInput DTO and prioritizes exact-case matching within strict Multi-MD scope', async () => {
    const okDto = plainToInstance(BarcodeInput, {
      barcode: '0101234567890128\x1d21SER01',
      symbology: 'GS1_128',
      inputSource: 'camera',
      clientRequestId: 'scan-1-100',
    });
    expect(await validate(okDto)).toHaveLength(0);

    const badDto = plainToInstance(BarcodeInput, {
      barcode: 'BND\x00BAD',
      inputSource: 'camera',
    });
    expect((await validate(badDto)).length).toBeGreaterThan(0);

    const candidates = extractLookupCandidates(']Q3LotCase-001');
    expect(candidates.cleaned).toBe('LotCase-001');
    expect(candidates.candidates[0]).toBe('LotCase-001');

    const query = jest.fn()
      .mockResolvedValueOnce({ rows: [] })
      .mockResolvedValueOnce({ rows: [] })
      .mockResolvedValueOnce({ rows: [] })
      .mockResolvedValueOnce({ rows: [] });
    const service = new JobWorkflowService(
      { isDatabaseConfigured: () => true, query } as unknown as DatabaseService,
      { record: jest.fn() } as unknown as AuditService,
    );

    await expect(
      service.resolveUniversalBarcode(supervisorUser, { barcode: 'LotCase-001', inputSource: 'camera' }),
    ).rejects.toThrow(NotFoundException);

    expect(query).toHaveBeenCalledTimes(4);
    // Verify exact candidates parameter ($4) and uppercase candidates ($5) passed alongside scope params
    expect(query.mock.calls[0][1][3]).toEqual(['LotCase-001']);
    expect(query.mock.calls[0][1][4]).toEqual(['LOTCASE-001']);
    expect(query.mock.calls[0][0]).toContain('ORDER BY CASE WHEN b.barcode = ANY($4::text[]) THEN 0 ELSE 1 END');
  });
});
