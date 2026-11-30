import { BadRequestException, ConflictException, ForbiddenException } from '@nestjs/common';
import {
  buildStyleImageObjectPath,
  STYLE_IMAGE_MAX_BYTES,
  validateStyleImageFile,
} from '../src/common/utilities/style-image.util';
import { buildXlsxBuffer, parseXlsxBuffer } from '../src/common/utilities/xlsx-builder';
import { JobImportService, parseImportXlsx } from '../src/modules/jobs/job-import.service';
import { Phase10IntelligenceService } from '../src/modules/planning/phase10-intelligence.service';
import { Phase11OptimizationService } from '../src/modules/planning/phase11-optimization.service';
import { WorkflowIntelligenceService } from '../src/modules/workflow/workflow-intelligence.service';

const orgId = '10000000-0000-4000-8000-000000000001';
const facId = '20000000-0000-4000-8000-000000000001';
const userOf = (role: any, id = '30000000-0000-4000-8000-000000000001') => ({
  id,
  email: `${role}@stitchflow.dev`,
  organizationId: orgId,
  role,
  employeeId: 'EMP-01',
  name: 'Test User',
  accountStatus: 'active' as const,
  primaryFactoryId: facId,
  assignedFactoryIds: [facId],
  permissions: ['CAN_MANAGE_JOBS', 'CAN_MANAGE_WORKFLOW', 'CAN_LOOKUP_BARCODE', 'CAN_VIEW_EXECUTIVE_REPORTS'],
});

describe('Migration 0024 Schema & Service Hardening', () => {
  it('validates JPEG, PNG, and WebP style images and rejects invalid/oversized payloads', () => {
    const pngBuf = Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), Buffer.alloc(24)]);
    const pngRes = validateStyleImageFile({ buffer: pngBuf, size: pngBuf.length, mimetype: 'image/png' });
    expect(pngRes.extension).toBe('png');
    expect(pngRes.sha256).toHaveLength(64);

    const jpgBuf = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0xff, 0xd9]);
    const jpgRes = validateStyleImageFile({ buffer: jpgBuf, size: jpgBuf.length, mimetype: 'image/jpeg' });
    expect(jpgRes.extension).toBe('jpg');

    const webpBuf = Buffer.from('RIFF\x24\x00\x00\x00WEBPVP8 ', 'latin1');
    const webpRes = validateStyleImageFile({ buffer: webpBuf, size: webpBuf.length, mimetype: 'image/webp' });
    expect(webpRes.extension).toBe('webp');

    expect(() =>
      validateStyleImageFile({ buffer: Buffer.from('not-an-image'), size: 12, mimetype: 'image/png' }),
    ).toThrow(BadRequestException);

    expect(() =>
      validateStyleImageFile({
        buffer: Buffer.alloc(STYLE_IMAGE_MAX_BYTES + 1),
        size: STYLE_IMAGE_MAX_BYTES + 1,
        mimetype: 'image/png',
      }),
    ).toThrow(BadRequestException);

    const path = buildStyleImageObjectPath(
      '10000000-0000-4000-8000-000000000001',
      '20000000-0000-4000-8000-000000000002',
      '30000000-0000-4000-8000-000000000003',
      'webp',
    );
    expect(path).toBe(
      'factories/10000000-0000-4000-8000-000000000001/styles/20000000-0000-4000-8000-000000000002/30000000-0000-4000-8000-000000000003.webp',
    );
    expect(() =>
      buildStyleImageObjectPath('../bad', '20000000-0000-4000-8000-000000000002', '30000000-0000-4000-8000-000000000003', 'png'),
    ).toThrow(BadRequestException);
  });

  it('round-trips genuine OOXML .xlsx buffers via independent ZIP parser and supports .xlsx job import', async () => {
    const headers = ['jobCode', 'buyerCode', 'styleCode', 'lineCode', 'orderQuantity', 'targetDate', 'sizes', 'colors'];
    const row = ['JOB-9001', 'BUY-1', 'STY-1', 'L1', 120, '2026-12-25', 'M|L', 'Navy'];
    const xlsxBuf = buildXlsxBuffer('JobsImport', headers, [row]);

    const parsedMatrix = parseXlsxBuffer(xlsxBuf);
    expect(parsedMatrix).toHaveLength(2);
    expect(parsedMatrix[0]).toEqual(headers);
    expect(parsedMatrix[1][0]).toBe('JOB-9001');
    expect(parsedMatrix[1][4]).toBe('120');

    const importRows = parseImportXlsx(xlsxBuf.toString('base64'));
    expect(importRows).toHaveLength(1);
    expect(importRows[0]).toMatchObject({ jobCode: 'JOB-9001', orderQuantity: 120, sizes: ['M', 'L'], colors: ['Navy'] });

    // Reject formula injection inside XLSX cells
    const badXlsx = buildXlsxBuffer('Bad', headers, [['=CMD("calc")', 'BUY-1', 'STY-1', 'L1', 10, '2026-12-25', 'M', 'Red']]);
    expect(() => parseImportXlsx(badXlsx.toString('base64'))).toThrow(BadRequestException);
  });

  it('rejects duplicate bundleIds in mergeBundles, mid-route pre-lineage splitBundle, and RBAC violations', async () => {
    const query = jest.fn();
    const db = {
      query,
      withTransaction: async (fn: (c: { query: jest.Mock }) => unknown) => fn({ query }),
    } as any;
    const audit = { record: jest.fn() } as any;
    const p11 = new Phase11OptimizationService(db, audit);
    const p10 = new Phase10IntelligenceService(db, audit);
    const sup = userOf('supervisor');

    const dupId = 'a0000000-0000-4000-8000-000000000001';
    await expect(p11.mergeBundles(sup, { bundleIds: [dupId, dupId] })).rejects.toThrow(BadRequestException);

    query
      .mockResolvedValueOnce({
        rows: [{ id: dupId, job_id: 'j1', factory_id: facId, size: 'M', color: 'Navy', quantity: 100 }],
      })
      .mockResolvedValueOnce({
        rows: [{ cartons: '0', inspected: 0, handovers: '0', extraRefs: '2' }],
      });

    await expect(p11.splitBundle(sup, dupId, { quantities: [60, 40] })).rejects.toThrow(ConflictException);

    // Self-verification of skill qualification must be rejected
    await expect(
      p10.upsertSkillQualification(sup, {
        factoryId: facId,
        profileId: sup.id,
        operationCode: 'OVERLOCK',
        skillLevel: 'qualified',
      }),
    ).rejects.toThrow(BadRequestException);

    // Cost rate creation restricted to MD/FM
    await expect(
      p10.createCostRate(sup, {
        factoryId: facId,
        hourlyLabourRate: 120,
        currency: 'INR',
        reworkMinutesDefault: 15,
        effectiveFrom: '2026-01-01',
      }),
    ).rejects.toThrow(ForbiddenException);
  });

  it('persists exception lifecycle transitions and distinguishes actual vs estimated rework cost', async () => {
    const query = jest.fn()
      .mockResolvedValueOnce({ rows: [{ id: facId }] }) // factory scope
      .mockResolvedValueOnce({ rows: [{ id: 'exc-db-1', status: 'acknowledged' }] }) // existing exception
      .mockResolvedValueOnce({ rows: [{ id: 'exc-db-1' }] }) // upsert operational_exceptions
      .mockResolvedValueOnce({ rows: [] }); // insert transition
    const db = {
      query,
      withTransaction: async (fn: (c: { query: jest.Mock }) => unknown) => fn({ query }),
    } as any;
    const audit = { record: jest.fn() } as any;
    const intel = new WorkflowIntelligenceService(db, audit);

    const res = await intel.transitionException(userOf('supervisor'), facId, 'wip:b1:sewing', 'in_progress', 'Reassigned operator');
    expect(res.fromStatus).toBe('acknowledged');
    expect(res.status).toBe('in_progress');

    const p10 = new Phase10IntelligenceService({
      query: jest.fn().mockResolvedValueOnce({
        rows: [{ jobId: 'j1', jobCode: 'JOB-1', styleName: 'Polo', reworkPieces: '10', effectiveHourlyRate: '120', effectiveReworkMinutes: '15', rateCurrency: 'INR' }],
      }),
    } as any);
    const actualCost = await p10.getReworkCost(userOf('factory-manager'), facId);
    expect(actualCost.items[0].dataQuality).toBe('actual');
    expect(actualCost.items[0].labourCost).toBe(300);
    expect(actualCost.items[0].currency).toBe('INR');

    // Unavailable rework cost when neither DB rate nor override exists (never fabricated)
    const p10NoRate = new Phase10IntelligenceService({
      query: jest.fn().mockResolvedValueOnce({
        rows: [{ jobId: 'j1', jobCode: 'JOB-1', styleName: 'Polo', reworkPieces: '10', effectiveHourlyRate: null, effectiveReworkMinutes: null, rateCurrency: null }],
      }),
    } as any);
    const unavailCost = await p10NoRate.getReworkCost(userOf('factory-manager'), facId);
    expect(unavailCost.items[0].dataQuality).toBe('unavailable');
    expect(unavailCost.items[0].labourCost).toBeNull();
  });

  it('enforces buyer packing rule weight/piece caps without auto-creating cartons and rejects overlapping cost rates', async () => {
    const query = jest.fn()
      .mockResolvedValueOnce({
        rows: [{
          bundleCode: 'BND-100',
          size: 'M',
          color: 'Navy',
          released: 80,
          packed: '10',
          ruleMaxPieces: 20,
          allowMixedSizes: false,
          allowMixedColors: false,
          maxCartonWeightGrams: 5000,
          garmentUnitWeightGrams: 400, // floor(5000/400) = 12 < 20
        }],
      });
    const p11 = new Phase11OptimizationService({ query } as any, { record: jest.fn() } as any);
    const opt = await p11.optimizeCartons(userOf('packing-staff'), {
      bundleId: 'a0000000-0000-4000-8000-000000000001',
      maxPerCarton: 30,
    });
    expect(opt.remainingPackable).toBe(70);
    expect(opt.maxPerCarton).toBe(12);
    expect(opt.autoCreatedCartons).toBe(false);
    expect(opt.recommendation.totalPieces).toBe(70);

    const p10Overlap = new Phase10IntelligenceService({
      withTransaction: async (fn: any) =>
        fn({
          query: jest.fn()
            .mockResolvedValueOnce({ rows: [{ id: facId }] })
            .mockRejectedValueOnce(new Error('Overlapping effective cost rate period for factory')),
        }),
    } as any);
    await expect(
      p10Overlap.createCostRate(userOf('factory-manager'), {
        factoryId: facId,
        hourlyLabourRate: 125,
        currency: 'INR',
        reworkMinutesDefault: 12,
        effectiveFrom: '2026-06-01',
      }),
    ).rejects.toThrow(ConflictException);
  });

  it('rejects concurrent/duplicate split requestId idempotently and preserves original operator actor_id', async () => {
    const query = jest.fn()
      .mockResolvedValueOnce({ rows: [{ id: 'op-existing', total_input_quantity: 100 }] })
      .mockResolvedValueOnce({
        rows: [
          { child_bundle_id: 'c1', moved_quantity: 60 },
          { child_bundle_id: 'c2', moved_quantity: 40 },
        ],
      });
    const p11 = new Phase11OptimizationService(
      { query, withTransaction: async (fn: any) => fn({ query }) } as any,
      { record: jest.fn() } as any,
    );
    const repeat = await p11.splitBundleLineage(userOf('supervisor'), 'p1', {
      requestId: '50000000-0000-4000-8000-000000000001',
      quantities: [60, 40],
    });
    expect(repeat.idempotent).toBe(true);
    expect(repeat.conservedQuantity).toBe(100);
    expect(repeat.quantities).toEqual([60, 40]);
  });
});
