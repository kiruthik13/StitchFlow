import { BadRequestException, ConflictException, ForbiddenException } from '@nestjs/common';
import { buildXlsxBuffer } from '../src/common/utilities/xlsx-builder';
import { JobImportService, parseImportCsv, sanitizeCsvCell } from '../src/modules/jobs/job-import.service';
import { CutStockService } from '../src/modules/inventory/cut-stock.service';
import { WorkflowIntelligenceService } from '../src/modules/workflow/workflow-intelligence.service';
import { DatabaseService } from '../src/database/database.service';
import { AuditService } from '../src/modules/audit/audit.service';
import { AuthenticatedUser } from '../src/common/types/auth-user.type';

const orgId = '11111111-1111-1111-1111-111111111111';
const facId = '22222222-2222-2222-2222-222222222201';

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
  permissions: ['CAN_MANAGE_JOBS', 'CAN_LOOKUP_BARCODE', 'CAN_MANAGE_INVENTORY'],
});

describe('Remediation Coverage: XLSX, Bulk Import, Location Deactivation & Exceptions', () => {
  it('generates genuine OOXML .xlsx ZIP workbook with PK header and worksheet XML', () => {
    const buf = buildXlsxBuffer('MD Executive', ['Job', 'Qty'], [['JOB-1001', 100]]);
    // ZIP local file header magic: PK\x03\x04
    expect(buf.subarray(0, 4).equals(Buffer.from([0x50, 0x4b, 0x03, 0x04]))).toBe(true);
    const str = buf.toString('latin1');
    expect(str).toContain('[Content_Types].xml');
    expect(str).toContain('xl/workbook.xml');
    expect(str).toContain('xl/worksheets/sheet1.xml');
  });

  it('rejects CSV formula injection and validates bulk job import rows and RBAC', async () => {
    expect(() => sanitizeCsvCell('=CMD("calc")')).toThrow(BadRequestException);
    expect(() => sanitizeCsvCell('+1+1')).toThrow(BadRequestException);

    const parsed = parseImportCsv(
      'jobCode,buyerCode,styleCode,lineCode,orderQuantity,targetDate,sizes,colors\nJOB-2001,BUY-1,STY-1,L1,100,2026-12-20,S|M,Navy',
    );
    expect(parsed).toHaveLength(1);
    expect(parsed[0]).toMatchObject({ jobCode: 'JOB-2001', orderQuantity: 100, sizes: ['S', 'M'], colors: ['Navy'] });

    const db = {
      query: jest.fn()
        .mockResolvedValueOnce({ rows: [{ id: facId }] }) // factory scope
        .mockResolvedValueOnce({ rows: [{ id: 'b1', code: 'BUY-1' }] })
        .mockResolvedValueOnce({ rows: [{ id: 's1', code: 'STY-1' }] })
        .mockResolvedValueOnce({ rows: [{ id: 'l1', code: 'L1' }] })
        .mockResolvedValueOnce({ rows: [{ code: 'JOB-2001' }] }), // duplicate existing job
    } as unknown as DatabaseService;
    const importer = new JobImportService(db, { record: jest.fn() } as unknown as AuditService);

    await expect(
      importer.preview(userOf('operator'), { factoryId: facId, csvText: 'jobCode,buyerCode,styleCode,lineCode,orderQuantity,targetDate,sizes,colors\nJ1,B,S,L,10,2026-12-20,M,Red' }),
    ).rejects.toThrow(ForbiddenException);

    const prev = await importer.preview(userOf('factory-manager'), {
      factoryId: facId,
      csvText: 'jobCode,buyerCode,styleCode,lineCode,orderQuantity,targetDate,sizes,colors\nJOB-2001,BUY-1,STY-1,L1,100,2026-12-20,S|M,Navy',
    });
    expect(prev.invalidCount).toBe(1);
    expect(prev.rows[0].errors).toContain('jobCode already exists in database');
  });

  it('blocks storage location deactivation when stock balance or pending handovers exist', async () => {
    const client = {
      query: jest.fn()
        .mockResolvedValueOnce({ rows: [{ id: 'loc-1' }] })
        .mockResolvedValueOnce({ rows: [{ pending: '0', balance: '50' }] }),
    };
    const db = { withTransaction: jest.fn((fn) => fn(client)) } as unknown as DatabaseService;
    const cutStock = new CutStockService(db, { record: jest.fn().mockResolvedValue(undefined) } as unknown as AuditService);

    await expect(cutStock.setLocationActive(userOf('factory-manager'), 'loc-1', facId, false)).rejects.toThrow(ConflictException);

    // When balance=0 and pending=0 -> deactivates cleanly
    client.query
      .mockResolvedValueOnce({ rows: [{ id: 'loc-1' }] })
      .mockResolvedValueOnce({ rows: [{ pending: '0', balance: '0' }] })
      .mockResolvedValueOnce({ rows: [{ id: 'loc-1', factoryId: facId, code: 'LOC-1', name: 'Bay 1', isActive: false }] });
    const updated = await cutStock.setLocationActive(userOf('factory-manager'), 'loc-1', facId, false);
    expect(updated.isActive).toBe(false);
  });

  it('supports exception lifecycle transitions (escalate/resolve) and shift handover windows', async () => {
    const audit = { record: jest.fn().mockResolvedValue(undefined) } as unknown as AuditService;
    const db = {
      withTransaction: jest.fn((fn) => fn({})),
      query: jest.fn()
        .mockResolvedValue({ rows: [] }),
    } as unknown as DatabaseService;
    const intel = new WorkflowIntelligenceService(db, audit);

    await expect(intel.transitionException(userOf('operator'), facId, 'exc-1', 'escalated')).rejects.toThrow(ForbiddenException);
    const res = await intel.transitionException(userOf('supervisor'), facId, 'exc-1', 'resolved', 'Fixed');
    expect(res.status).toBe('resolved');

    const overnight = await intel.getShiftHandover(userOf('supervisor'), facId, 'overnight');
    expect(overnight.shift).toBe('overnight');
    expect(overnight.shiftWindow).toContain('Overnight');
  });
});
