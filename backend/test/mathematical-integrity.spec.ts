import { BadRequestException, ConflictException } from '@nestjs/common';
import {
  computeSamTargetPcsPerHour,
  computeSafePercent,
  computeWeightedEfficiency,
  convertToBaseUnit,
  roundDecimal,
  sumCurrencyAmounts,
  toMicroBaseUnits,
} from '../src/common/utilities/production-math';
import { buildExcelXml, buildPdfBuffer } from '../src/common/utilities/document-export';
import { buildZip, parseXlsxBuffer } from '../src/common/utilities/xlsx-builder';
import { AuthenticatedUser } from '../src/common/types/auth-user.type';
import { extractLookupCandidates, parseGs1Payload } from '../src/modules/jobs/barcode-processor';
import { parseImportCsv } from '../src/modules/jobs/job-import.service';
import { RawMaterialsService } from '../src/modules/inventory/raw-materials';
import { PlanningIntelligenceService, predictDeliveryDate } from '../src/modules/planning/intelligence';
import { Phase10IntelligenceService } from '../src/modules/planning/phase10-intelligence.service';
import { Phase11OptimizationService } from '../src/modules/planning/phase11-optimization.service';
import { InlineQcService } from '../src/modules/workflow/inline-qc';
import { WorkflowService } from '../src/modules/workflow/workflow.service';
import { AuditService } from '../src/modules/audit/audit.service';
import { DatabaseService } from '../src/database/database.service';
import {
  calculateDHU,
  calculateEfficiency,
  validateQCReconciliation,
  validateReinspectionBalance,
} from '../../src/utils/qcCalculations';
import { formatDateOnly } from '../../src/utils/formatters';
import {
  computeOperatorBundleStats,
  computeSafeRate,
  computeWeightedLineEfficiency,
  formatCurrencyAmount,
  validateFabricLotAllocation,
} from '../../src/features/operations/dashboardCalculations';

const orgId = '11111111-1111-4111-8111-111111111111';
const facId = '22222222-2222-4222-8222-222222222201';
const bundleId = '44444444-4444-4444-8444-444444444401';

const userOf = (role: AuthenticatedUser['role']): AuthenticatedUser => ({
  id: `user-${role}`,
  email: `${role}@stitchflow.dev`,
  employeeId: `EMP-${role.toUpperCase()}`,
  name: role,
  role,
  accountStatus: 'active',
  organizationId: orgId,
  assignedFactoryIds: [facId],
  primaryFactoryId: facId,
  permissions: ['CAN_LOOKUP_BARCODE', 'CAN_VIEW_EXECUTIVE_REPORTS', 'CAN_MANAGE_WORKFLOW', 'CAN_MANAGE_INVENTORY', 'CAN_PERFORM_QC'],
});

describe('StitchFlow Mathematical Integrity & Business Logic Audit', () => {
  it('enforces dimension-safe unit conversions and rejects mixed physical unit math', () => {
    expect(convertToBaseUnit(2.5, 'meter', 'millimeter')).toBe(2500);
    expect(convertToBaseUnit(10, 'yard', 'millimeter')).toBe(9144);
    expect(convertToBaseUnit(3.25, 'kilogram', 'gram')).toBe(3250);
    expect(convertToBaseUnit(45, 'piece', 'piece')).toBe(45);

    expect(() => convertToBaseUnit(5, 'kilogram', 'millimeter')).toThrow();
    expect(() => convertToBaseUnit(5, 'meter', 'piece')).toThrow();
    expect(() => convertToBaseUnit(-1, 'meter', 'millimeter')).toThrow();
  });

  it('computes weighted efficiency without treating 0 working minutes as 1 or clamping >100%', () => {
    expect(computeWeightedEfficiency([])).toBeNull();
    expect(
      computeWeightedEfficiency([
        { presentOperators: 10, shiftMinutes: 0, efficiencyPercent: 95 },
        { presentOperators: 0, shiftMinutes: 480, efficiencyPercent: 50 },
      ]),
    ).toBeNull();
    expect(
      computeWeightedEfficiency([
        { presentOperators: 20, shiftMinutes: 480, efficiencyPercent: 110 },
        { presentOperators: 5, shiftMinutes: 480, efficiencyPercent: 85 },
      ]),
    ).toBe(105);

    expect(
      computeWeightedLineEfficiency([
        { presentOperators: 10, shiftMinutes: 0, efficiencyPercent: 50 },
        { presentOperators: 10, shiftMinutes: 480, efficiencyPercent: 90 },
      ]),
    ).toBe(90);
    expect(
      computeWeightedLineEfficiency([
        { presentOperators: 10, shiftMinutes: Number.NaN, efficiencyPercent: 80 },
      ]),
    ).toBeNull();
    expect(computeSamTargetPcsPerHour(0.1)).toBe(600);
    expect(computeSamTargetPcsPerHour(0)).toBeNull();
    expect(computeSafePercent(1, 0)).toBeNull();
    expect(roundDecimal(10.005, 2)).toBe(10.01);
    expect(sumCurrencyAmounts([0.1, 0.2, 19.99], 2)).toBe(20.29);
    expect(toMicroBaseUnits(10, 'yard', 'millimeter')).toBe(9144000000n);

    // Invalid / negative / non-finite values must never silently coerce to zero
    expect(() => roundDecimal(Number.NaN, 2)).toThrow(RangeError);
    expect(() => roundDecimal(Number.POSITIVE_INFINITY, 2)).toThrow(RangeError);
    expect(() => computeSafePercent(-1, 100)).toThrow(RangeError);
    expect(() => computeSamTargetPcsPerHour(-5, 100)).toThrow(RangeError);
    expect(() => computeWeightedEfficiency([{ presentOperators: -1, shiftMinutes: 480, efficiencyPercent: 80 }])).toThrow(RangeError);
    expect(() => sumCurrencyAmounts([10, -0.01])).toThrow(RangeError);
    expect(computeSafeRate(Number.NaN, 100)).toEqual({ pct: null, barPct: 0, display: '—' });
    expect(computeSafeRate(-5, 100)).toEqual({ pct: null, barPct: 0, display: '—' });
  });

  it('enforces integer non-negative QC conservation, reinspection hold/cycle balances, uncapped efficiency, and currency formatting', () => {
    expect(validateQCReconciliation(100, 110, -10, 0).isValid).toBe(false);
    expect(validateQCReconciliation(100, 80.5, 19.5, 0).isValid).toBe(false);
    expect(validateQCReconciliation(100, 80, 10, 5, 5, 85).isValid).toBe(false);
    expect(validateQCReconciliation(100, 80, 10, 5, 5, 80).isValid).toBe(true);

    // Reinspection cycles: partial rework + hold -> passed, further rework, held, rejected + controlled release
    expect(
      validateReinspectionBalance({
        fromRework: 6,
        fromHold: 4,
        passed: 5,
        rejected: 1,
        rework: 3,
        held: 1,
        readyRework: 10,
        readyHold: 5,
        previouslyPassed: 80,
        alreadyReleased: 75,
        releaseQty: 10, // (80-75) + 5 = 10 max allowed
      }).isValid,
    ).toBe(true);
    expect(
      validateReinspectionBalance({
        fromRework: 6,
        fromHold: 4,
        passed: 5,
        rejected: 1,
        rework: 3,
        held: 1,
        readyRework: 10,
        readyHold: 5,
        previouslyPassed: 80,
        alreadyReleased: 75,
        releaseQty: 11, // exceeds 10
      }).isValid,
    ).toBe(false);
    expect(
      validateReinspectionBalance({
        fromRework: 6,
        fromHold: 0,
        passed: 4,
        rejected: 1,
        rework: 0,
        held: 0, // sum 5 != 6
        readyRework: 10,
        readyHold: 5,
      }).isValid,
    ).toBe(false);

    expect(calculateEfficiency(120, 100)).toBe(120);
    expect(calculateEfficiency(10, 0)).toBeNull();
    expect(() => calculateEfficiency(-5, 100)).toThrow(RangeError);
    expect(() => calculateDHU(Number.NaN, 100)).toThrow(RangeError);
    expect(calculateDHU(25, 0)).toBeNull();
    expect(calculateDHU(25, 100)).toBe(25);

    // Must not fabricate INR symbol when currency is null/unknown
    expect(formatCurrencyAmount(1500, null)).not.toContain('₹');
    expect(formatCurrencyAmount(1500, undefined)).not.toContain('₹');
    expect(formatCurrencyAmount(Number.NaN, 'INR')).toBe('—');
    expect(formatDateOnly('2026-11-30')).toContain('2026');
  });

  it('distinguishes first-pass accepted vs rework-recovered pieces and multi-defect DHU in getDefectHeatmap', async () => {
    const query = jest.fn().mockResolvedValueOnce({
      rows: [
        {
          lineName: 'Line 1',
          styleName: 'Polo',
          inspectedUnits: '100',
          passedUnits: '95', // includes 15 recovered on reinspection!
          reworkUnits: '0',
          rejectedUnits: '5',
          heldUnits: '0',
          firstPassAcceptedUnits: '80', // true first-pass accepted
          uniqueDefectiveUnits: '20', // 20 unique garments had >=1 defect on initial inspection
          defectOccurrences: '35', // 35 total defects (multi-defect pieces + failed measurements)
        },
      ],
    });
    const p10 = new Phase10IntelligenceService({ query } as unknown as DatabaseService);
    const res = await p10.getDefectHeatmap(userOf('supervisor'), facId);
    expect(res.cells[0]).toMatchObject({
      inspectedUnits: 100,
      firstPassYieldPercent: 80, // NOT 95!
      defectivePiecePercent: 20, // 20% unique defective garments
      dhu: 35, // 35 DHU > 20% defective
      defectOccurrences: 35,
    });
  });

  it('blocks multi-defect mismatch where defectOccurrences < defective pieces in WorkflowService', async () => {
    const wf = new WorkflowService({} as unknown as DatabaseService, {} as unknown as AuditService);
    expect(() =>
      wf.inspect(userOf('qc-inspector'), {
        bundleId,
        requestId: '50000000-0000-4000-8000-000000000001',
        passed: 80,
        rework: 15,
        rejected: 5,
        held: 0,
        defectOccurrences: 12,
      }),
    ).toThrow(ConflictException);
  });

  it('prevents fabricated fallbacks in deliveryPredictions and getLineBalancing when plans are missing', async () => {
    const query = jest.fn()
      .mockResolvedValueOnce({ rows: [] }) // holidays
      .mockResolvedValueOnce({
        rows: [
          {
            id: 'j1',
            jobCode: 'JOB-UNCONFIGURED',
            orderQuantity: 500,
            targetDate: '2026-12-20',
            releasedQty: 100,
            reworkQty: 0,
            hasWorkforcePlan: false,
            hasSamPlan: false,
            presentOperators: null,
            shiftMinutes: null,
            efficiencyPercent: null,
            totalSam: null,
          },
        ],
      });
    const planning = new PlanningIntelligenceService(
      { query } as unknown as DatabaseService,
      { record: jest.fn() } as unknown as AuditService,
    );
    const predictions = await planning.deliveryPredictions(userOf('factory-manager'), { factoryId: facId });
    expect(predictions[0]).toMatchObject({
      jobCode: 'JOB-UNCONFIGURED',
      dailyCapacity: null,
      workingDaysNeeded: null,
      predictedDate: null,
      riskLevel: 'unavailable',
      dataQuality: 'unavailable',
    });

    const p10 = new Phase10IntelligenceService({
      query: jest.fn().mockResolvedValueOnce({
        rows: [
          {
            lineId: 'l1',
            lineName: 'Line 1',
            hasWorkforcePlan: false,
            presentOperators: null,
            shiftMinutes: null,
            efficiencyPercent: null,
            samPerGarment: null,
            pendingPieces: '120',
            reworkPieces: '0',
            stoppedMachines: '0',
          },
        ],
      }),
    } as unknown as DatabaseService);
    const bal = await p10.getLineBalancing(userOf('factory-manager'), facId);
    expect(bal.lines[0].loadPercent).toBeNull();
    expect(bal.lines[0].status).toBe('unavailable');
    expect(bal.lines[0].dataQuality).toBe('unavailable');

    // Holiday & Sunday calendar skips verified cleanly
    const deliv = predictDeliveryDate({
      remainingQty: 100,
      reworkQty: 20,
      dailyCapacity: 60,
      startDate: '2026-12-05', // Saturday -> Sun Dec 6 skipped -> Mon Dec 7 finishes
      targetDate: '2026-12-07',
      holidays: [],
    });
    expect(deliv.workingDaysNeeded).toBe(2);
    expect(deliv.predictedDate).toBe('2026-12-07');
    expect(deliv.daysDelta).toBe(0);
  });

  it('converts fabric units cleanly and blocks over-allocation or mismatched dimensions in allocateFabricLot', async () => {
    const query = jest.fn()
      .mockResolvedValueOnce({ rows: [{ id: facId }] }) // factory scope
      .mockResolvedValueOnce({ rows: [] }) // no existing request
      .mockResolvedValueOnce({ rows: [{ quantity: '5000', baseUnit: 'millimeter', movement: 'issue' }] }) // 5000 mm issued
      .mockResolvedValueOnce({ rows: [{ id: bundleId }] }) // active bundle
      .mockResolvedValueOnce({ rows: [{ allocatedQuantity: '3', measurementUnit: 'meter' }] }); // already 3000 mm allocated
    const p11 = new Phase11OptimizationService(
      { withTransaction: async (fn: any) => fn({ query }) } as unknown as DatabaseService,
      { record: jest.fn() } as unknown as AuditService,
    );
    await expect(
      p11.allocateFabricLot(userOf('store-dispatch'), {
        factoryId: facId,
        bundleId,
        materialMovementId: '60000000-0000-4000-8000-000000000001',
        fabricLotCode: 'LOT-01',
        allocatedQuantity: 2.5, // 2500 mm + 3000 mm = 5500 mm > 5000 mm
        measurementUnit: 'meter',
        requestId: '70000000-0000-4000-8000-000000000001',
      }),
    ).rejects.toThrow(ConflictException);
  });

  it('keeps GET inline-audits strictly read-only without deleting historical audits and requires lossReason on write-off', async () => {
    const query = jest.fn().mockResolvedValueOnce({ rows: [] });
    const inline = new InlineQcService({ query } as unknown as DatabaseService, { record: jest.fn() } as unknown as AuditService);
    await inline.listAudits(userOf('supervisor'), { factoryId: facId });
    expect(query).toHaveBeenCalledTimes(1);
    expect(String(query.mock.calls[0][0]).toUpperCase()).not.toContain('DELETE FROM PUBLIC.INLINE_QC_AUDITS');

    const txQuery = jest.fn()
      .mockResolvedValueOnce({
        rowCount: 1,
        rows: [{ id: 'tr-1', material_id: 'm1', source_location_id: 'loc1', quantity: 100, sender_id: 'user-store-dispatch', received_at: null }],
      })
      .mockResolvedValueOnce({ rowCount: 1, rows: [{ id: 'm1' }] })
      .mockResolvedValueOnce({ rowCount: 1, rows: [{ factory_id: facId }] })
      .mockResolvedValueOnce({
        rowCount: 1,
        rows: [{ id: 'tr-1', material_id: 'm1', source_location_id: 'loc1', quantity: 100, sender_id: 'user-store-dispatch', received_at: null }],
      })
      .mockResolvedValueOnce({
        rowCount: 1,
        rows: [{ transfer_id: 'tr-1', reported_by: 'other-user', returned_at: null }],
      });
    const rawSvc = new RawMaterialsService(
      { withTransaction: async (fn: any) => fn({ query: txQuery }) } as unknown as DatabaseService,
      { record: jest.fn() } as unknown as AuditService,
    );
    await expect(rawSvc.returnTransfer(userOf('store-dispatch'), 'tr-1', 80)).rejects.toThrow(ConflictException);
  });

  it('paginates PDF exports past 48 lines, parses GS1/XLSX self-closing cells, and rejects invalid calendar dates in CSV import', () => {
    const lines = Array.from({ length: 120 }, (_, i) => `Carton ${i + 1}: 25 pcs — ₹500`);
    const pdf = buildPdfBuffer('StitchFlow Multi-Page Report', lines).toString('utf8');
    expect(pdf).toContain('/Count 3');
    expect(pdf).toContain('Carton 120: 25 pcs - INR 500');

    const xml = buildExcelXml('Jobs:Q1/2026', ['Col'], [['=1+1'], [null as unknown as string]]);
    expect(xml).toContain('Worksheet ss:Name="Jobs Q1 2026"');
    expect(xml).toContain('<Data ss:Type="String">&apos;=1+1</Data>');

    // Self-closing <c r="B2"/> cell in XLSX must not swallow next cell C2
    const wb = `<?xml version="1.0"?><workbook xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><sheets><sheet name="S" sheetId="1" r:id="r1"/></sheets></workbook>`;
    const wbRels = `<?xml version="1.0"?><Relationships><Relationship Id="r1" Target="worksheets/sheet1.xml"/></Relationships>`;
    const sheet = `<?xml version="1.0"?><worksheet><sheetData><row r="1"><c r="A1" t="inlineStr"><is><t>H1</t></is></c><c r="B1" t="inlineStr"><is><t>H2</t></is></c><c r="C1" t="inlineStr"><is><t>H3</t></is></c></row><row r="2"><c r="A2" t="inlineStr"><is><t>ValA</t></is></c><c r="B2" s="1"/><c r="C2" t="inlineStr"><is><t>ValC</t></is></c></row></sheetData></worksheet>`;
    const xlsxBuf = buildZip([
      { name: 'xl/workbook.xml', data: Buffer.from(wb, 'utf8') },
      { name: 'xl/_rels/workbook.xml.rels', data: Buffer.from(wbRels, 'utf8') },
      { name: 'xl/worksheets/sheet1.xml', data: Buffer.from(sheet, 'utf8') },
    ]);
    const parsedRows = parseXlsxBuffer(xlsxBuf);
    expect(parsedRows[1]).toEqual(['ValA', '', 'ValC']);

    const gs1 = parseGs1Payload('  ]C11526123121BND-00521\x1d0112345678901234');
    expect(gs1?.ais['15']).toBe('261231');
    expect(gs1?.serialNumber).toBe('BND-00521');
    expect(gs1?.gtin).toBe('12345678901234');
    expect(extractLookupCandidates(']C10112345678901234').candidates).toContain('12345678901234');

    const csvParsed = parseImportCsv(
      'jobCode,buyerCode,styleCode,lineCode,orderQuantity,targetDate,sizes,colors\n"JOB-3001","BUY-1","STY-1","L1",100,2026-02-31,M|M,Navy',
    );
    expect(csvParsed[0].sizes).toEqual(['M']);

    expect(() =>
      parseImportCsv('jobCode,buyerCode,styleCode,lineCode,orderQuantity,targetDate,sizes,colors\nJOB-1,B,S,L,10,2026-12-30,M,Red')
    ).not.toThrow();

    const opStats = computeOperatorBundleStats([
      {
        id: 'b1',
        bundleCode: 'BND-1',
        jobId: 'j1',
        jobCode: 'J-1',
        styleName: 'Polo',
        size: 'M',
        color: 'Navy',
        quantity: 100,
        status: 'sewing',
        lineId: 'l1',
        lineName: 'Line 1',
        cuttingDate: '2026-12-01',
        currentStage: 'Sewing',
        completedQty: 80,
        personalCompletedQty: 30,
        reworkQty: 0,
        rejectedQty: 0,
      },
    ]);
    expect(opStats.completedQty).toBe(80);
    expect(opStats.personalCompletedQty).toBe(30);
    expect(opStats.completedQty + opStats.reworkQty + opStats.remainingQty).toBe(opStats.totalQty);
  });

  it('rejects impossible calendar dates during JobImportService validation', async () => {
    const db = {
      query: jest.fn()
        .mockResolvedValueOnce({ rows: [{ id: facId }] })
        .mockResolvedValueOnce({ rows: [{ id: 'b1', code: 'BUY-1' }] })
        .mockResolvedValueOnce({ rows: [{ id: 's1', code: 'STY-1' }] })
        .mockResolvedValueOnce({ rows: [{ id: 'l1', code: 'L1' }] })
        .mockResolvedValueOnce({ rows: [] }),
    } as unknown as DatabaseService;
    const importer = new (await import('../src/modules/jobs/job-import.service')).JobImportService(
      db,
      { record: jest.fn() } as unknown as AuditService,
    );
    const preview = await importer.preview(userOf('factory-manager'), {
      factoryId: facId,
      csvText: 'jobCode,buyerCode,styleCode,lineCode,orderQuantity,targetDate,sizes,colors\nJOB-9001,BUY-1,STY-1,L1,100000001,2026-02-31,M,Red',
    });
    expect(preview.invalidCount).toBe(1);
    expect(preview.rows[0].errors.join(' | ')).toContain('100000000');
    expect(preview.rows[0].errors.join(' | ')).toContain('valid calendar date');
  });

  it('maintains 6-decimal rational parity across backend and frontend fabric conversions', () => {
    expect(convertToBaseUnit(1.123, 'yard', 'millimeter')).toBe(1026.8712);
    expect(convertToBaseUnit(0.001, 'yard', 'millimeter')).toBe(0.9144);
    expect(toMicroBaseUnits(1.123, 'yard', 'millimeter')).toBe(1026871200n);

    // Exact boundary: 2 allocations totaling 10 yards = 9144 mm matches 9144 mm issued
    const exactOk = validateFabricLotAllocation({
      issuedQty: 9144,
      baseUnit: 'millimeter',
      existingAllocations: [{ quantity: 4.5, unit: 'yard' }],
      requestedQty: 5.5,
      requestedUnit: 'yard',
    });
    expect(exactOk.valid).toBe(true);
    expect(exactOk.remainingBaseQtyAfter).toBe(0);

    // Over-allocation by 0.001 yard fails consistently on frontend
    const overAllocated = validateFabricLotAllocation({
      issuedQty: 9144,
      baseUnit: 'millimeter',
      existingAllocations: [{ quantity: 4.5, unit: 'yard' }],
      requestedQty: 5.501,
      requestedUnit: 'yard',
    });
    expect(overAllocated.valid).toBe(false);

    // Excess >3 decimal source precision is explicitly rejected rather than rounded
    const excessDecimals = validateFabricLotAllocation({
      issuedQty: 9144,
      baseUnit: 'millimeter',
      existingAllocations: [],
      requestedQty: 1.1234,
      requestedUnit: 'yard',
    });
    expect(excessDecimals.valid).toBe(false);
    expect(excessDecimals.reason).toContain('3 decimal places');
  });

  it('stores original fractional quantity & unit on allocateFabricLot without 3-decimal truncation loss', async () => {
    const query = jest.fn()
      .mockResolvedValueOnce({ rows: [{ id: facId }] }) // factory scope
      .mockResolvedValueOnce({ rows: [] }) // no prior requestId
      .mockResolvedValueOnce({ rows: [{ quantity: '1026.8712', baseUnit: 'millimeter', movement: 'issue' }] })
      .mockResolvedValueOnce({ rows: [{ id: bundleId }] })
      .mockResolvedValueOnce({ rows: [] }) // existing allocations
      .mockResolvedValueOnce({
        rows: [{
          id: 'lot-1',
          factoryId: facId,
          bundleId,
          materialMovementId: '60000000-0000-4000-8000-000000000001',
          fabricLotCode: 'LOT-YD-1',
          rollCode: null,
          allocatedQuantity: 1.123,
          measurementUnit: 'yard',
          recordedAt: '2026-12-02T00:00:00Z',
        }],
      });
    const auditRecord = jest.fn();
    const p11 = new Phase11OptimizationService(
      { withTransaction: async (fn: any) => fn({ query }) } as unknown as DatabaseService,
      { record: auditRecord } as unknown as AuditService,
    );

    const saved = await p11.allocateFabricLot(userOf('store-dispatch'), {
      factoryId: facId,
      bundleId,
      materialMovementId: '60000000-0000-4000-8000-000000000001',
      fabricLotCode: 'LOT-YD-1',
      allocatedQuantity: 1.123,
      measurementUnit: 'yard',
      requestId: '70000000-0000-4000-8000-000000000009',
    });

    expect(saved.allocatedQuantity).toBe(1.123);
    expect(saved.measurementUnit).toBe('yard');
    expect((saved as { convertedBaseQuantity?: number }).convertedBaseQuantity).toBe(1026.8712);
    const insertArgs = query.mock.calls[5][1];
    expect(insertArgs[6]).toBe(1.123);
    expect(insertArgs[7]).toBe('yard');

    // Service-level 4dp source rejection matching numeric(14,3)
    const badPrecisionQuery = jest.fn()
      .mockResolvedValueOnce({ rows: [{ id: facId }] })
      .mockResolvedValueOnce({ rows: [] })
      .mockResolvedValueOnce({ rows: [{ quantity: '5000', baseUnit: 'millimeter', movement: 'issue' }] });
    const p11Bad = new Phase11OptimizationService(
      { withTransaction: async (fn: any) => fn({ query: badPrecisionQuery }) } as unknown as DatabaseService,
      { record: jest.fn() } as unknown as AuditService,
    );
    await expect(p11Bad.allocateFabricLot(userOf('store-dispatch'), {
      factoryId: facId,
      bundleId,
      materialMovementId: '60000000-0000-4000-8000-000000000001',
      fabricLotCode: 'LOT-YD-BAD',
      allocatedQuantity: 1.1234,
      measurementUnit: 'yard',
      requestId: '70000000-0000-4000-8000-000000000010',
    })).rejects.toThrow(BadRequestException);
  });

  it('enforces inline QC idempotency, conflict rejection, defect_occurrences validation, rollback compatibility, and dual lookup', async () => {
    const qcUser = userOf('qc-inspector');
    const reqId = '88888888-8888-4888-8888-888888888801';
    const postMigCaps = [{ hasRequestIdCol: true, hasDefectOccurrencesCol: true, hasRequestIdUniqueIdx: true }];
    const preMigCaps = [{ hasRequestIdCol: false, hasDefectOccurrencesCol: false, hasRequestIdUniqueIdx: false }];
    const rollbackCaps = [{ hasRequestIdCol: true, hasDefectOccurrencesCol: true, hasRequestIdUniqueIdx: false }];
    const existingRow = {
      id: 'inq-99',
      factoryId: facId,
      lineId: null,
      bundleId: null,
      stationName: 'Collar Runstitch',
      operatorName: 'Kavitha S.',
      sampleQty: 10,
      defectQty: 2,
      defectOccurrences: 5,
      requestId: reqId,
      defectNotes: 'Skip stitch',
      status: 'alert',
      createdAt: '2026-12-02T10:00:00Z',
    };

    const inlineSvc = (queryFn: jest.Mock, auditRecord = jest.fn()) => new InlineQcService(
      { withTransaction: async (fn: any) => fn({ query: queryFn }) } as unknown as DatabaseService,
      { record: auditRecord } as unknown as AuditService,
    );

    // 1. Validation: defectOccurrences < defectQty & defectOccurrences > 0 with 0 defective pieces
    await expect(inlineSvc(jest.fn()).recordAudit(qcUser, {
      requestId: reqId,
      factoryId: facId,
      stationName: 'Collar Runstitch',
      operatorName: 'Kavitha S.',
      sampleQty: 10,
      defectQty: 3,
      defectOccurrences: 2,
    })).rejects.toThrow(BadRequestException);

    await expect(inlineSvc(jest.fn()).recordAudit(qcUser, {
      requestId: reqId,
      factoryId: facId,
      stationName: 'Collar Runstitch',
      operatorName: 'Kavitha S.',
      sampleQty: 10,
      defectQty: 0,
      defectOccurrences: 1,
    })).rejects.toThrow(BadRequestException);

    // 2. Post-migration identical retry returns existing row without extra audit log
    const retryQuery = jest.fn()
      .mockResolvedValueOnce({ rowCount: 1, rows: [{ '?column?': 1 }] }) // factory scope
      .mockResolvedValueOnce({ rows: postMigCaps }) // schema capabilities
      .mockResolvedValueOnce({ rows: [] }) // pg_advisory_xact_lock
      .mockResolvedValueOnce({ rows: [existingRow] }); // lookup by request_id
    const retryAudit = jest.fn();
    const retried = await inlineSvc(retryQuery, retryAudit).recordAudit(qcUser, {
      requestId: reqId,
      factoryId: facId,
      stationName: 'Collar Runstitch',
      operatorName: 'Kavitha S.',
      sampleQty: 10,
      defectQty: 2,
      defectOccurrences: 5,
      defectNotes: 'Skip stitch',
    });
    expect(retried.id).toBe('inq-99');
    expect(retryAudit).not.toHaveBeenCalled();

    // 3. Dual lookup across migration boundary: request_id col lookup misses -> audit_logs text JOIN finds pre-migration row
    const dualQuery = jest.fn()
      .mockResolvedValueOnce({ rowCount: 1, rows: [{ '?column?': 1 }] })
      .mockResolvedValueOnce({ rows: postMigCaps })
      .mockResolvedValueOnce({ rows: [] })
      .mockResolvedValueOnce({ rows: [] }) // inline_qc_audits.request_id miss
      .mockResolvedValueOnce({
        rows: [{
          auditId: 'inq-99',
          factoryId: facId,
          lineId: null,
          bundleId: null,
          stationName: 'Collar Runstitch',
          operatorName: 'Kavitha S.',
          sampleQty: 10,
          defectQty: 2,
          defectOccurrences: null,
          defectNotes: 'Skip stitch',
          status: 'alert',
          createdAt: '2026-12-02T10:00:00Z',
          loggedValues: { requestId: reqId, defectOccurrences: 5 },
        }],
      });
    const dualRetried = await inlineSvc(dualQuery).recordAudit(qcUser, {
      requestId: reqId,
      factoryId: facId,
      stationName: 'Collar Runstitch',
      operatorName: 'Kavitha S.',
      sampleQty: 10,
      defectQty: 2,
      defectOccurrences: 5,
      defectNotes: 'Skip stitch',
    });
    expect(dualRetried.id).toBe('inq-99');
    expect((dualRetried as { defectOccurrences?: number }).defectOccurrences).toBe(5);
    expect(String(dualQuery.mock.calls[4][0])).toContain('a.id::text = l.entity_id');

    // 4. Post-migration conflicting payload on same requestId throws 409 ConflictException
    const conflictQuery = jest.fn()
      .mockResolvedValueOnce({ rowCount: 1, rows: [{ '?column?': 1 }] })
      .mockResolvedValueOnce({ rows: postMigCaps })
      .mockResolvedValueOnce({ rows: [] })
      .mockResolvedValueOnce({ rows: [existingRow] });
    await expect(inlineSvc(conflictQuery).recordAudit(qcUser, {
      requestId: reqId,
      factoryId: facId,
      stationName: 'Collar Runstitch',
      operatorName: 'Kavitha S.',
      sampleQty: 10,
      defectQty: 2,
      defectOccurrences: 6, // conflicts with existing defectOccurrences=5
      defectNotes: 'Skip stitch',
    })).rejects.toThrow(ConflictException);

    // 5. Pre-migration fallback: works cleanly without request_id/defect_occurrences columns
    const preMigQuery = jest.fn()
      .mockResolvedValueOnce({ rowCount: 1, rows: [{ '?column?': 1 }] }) // factory scope
      .mockResolvedValueOnce({ rows: preMigCaps }) // no new columns yet
      .mockResolvedValueOnce({ rows: [] }) // pg_advisory_xact_lock
      .mockResolvedValueOnce({ rows: [] }) // audit_logs lookup empty
      .mockResolvedValueOnce({ rows: [{ ...existingRow, requestId: undefined, defectOccurrences: undefined }] });
    const preAudit = jest.fn();
    const preSaved = await inlineSvc(preMigQuery, preAudit).recordAudit(qcUser, {
      requestId: reqId,
      factoryId: facId,
      stationName: 'Collar Runstitch',
      operatorName: 'Kavitha S.',
      sampleQty: 10,
      defectQty: 2,
      defectOccurrences: 5,
      defectNotes: 'Skip stitch',
    });
    expect(preSaved.id).toBe('inq-99');
    expect((preSaved as { defectOccurrences?: number }).defectOccurrences).toBe(5);
    expect(preAudit).toHaveBeenCalledTimes(1);

    // 6. Post-rollback compatibility: columns exist, unique index dropped -> INSERT omits ON CONFLICT (no 42P10)
    const rollbackQuery = jest.fn()
      .mockResolvedValueOnce({ rowCount: 1, rows: [{ '?column?': 1 }] }) // factory scope
      .mockResolvedValueOnce({ rows: rollbackCaps }) // index dropped
      .mockResolvedValueOnce({ rows: [] }) // pg_advisory_xact_lock
      .mockResolvedValueOnce({ rows: [] }) // inline_qc_audits lookup empty
      .mockResolvedValueOnce({ rows: [] }) // audit_logs lookup empty
      .mockResolvedValueOnce({ rows: [existingRow] });
    const rollbackAudit = jest.fn();
    const rbSaved = await inlineSvc(rollbackQuery, rollbackAudit).recordAudit(qcUser, {
      requestId: reqId,
      factoryId: facId,
      stationName: 'Collar Runstitch',
      operatorName: 'Kavitha S.',
      sampleQty: 10,
      defectQty: 2,
      defectOccurrences: 5,
      defectNotes: 'Skip stitch',
    });
    expect(rbSaved.id).toBe('inq-99');
    expect(String(rollbackQuery.mock.calls[5][0]).toUpperCase()).not.toContain('ON CONFLICT');
    expect(rollbackAudit).toHaveBeenCalledTimes(1);
  });
});
