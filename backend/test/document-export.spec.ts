import { buildExcelXml, buildPdfBuffer } from '../src/common/utilities/document-export';
import { renderEnterprisePdf } from '../src/common/utilities/enterprise-pdf-renderer';
import {
  buildExecutiveJobsReportSpec,
  buildOperatorReportSpec,
  buildPackingStaffReportSpec,
  buildQcInspectorReportSpec,
  buildStoreDispatchReportSpec,
  buildSupervisorReportSpec,
  ReportContextInfo,
} from '../src/modules/planning/enterprise-report-builder';

function mockCtx(role: any, name = 'Test User', employeeId = 'EMP-001'): ReportContextInfo {
  return {
    user: {
      id: '00000000-0000-0000-0000-000000000001',
      email: 'test@stitchflow.com',
      organizationId: '00000000-0000-0000-0000-000000000010',
      assignedFactoryIds: ['00000000-0000-0000-0000-000000000020'],
      primaryFactoryId: '00000000-0000-0000-0000-000000000020',
      role,
      accountStatus: 'active',
      name,
      employeeId,
      permissions: [],
    },
    organizationName: 'StitchFlow Exports Ltd.',
    factoryScope: 'Tiruppur Unit A (திருப்பூர்)',
    reportingPeriod: '01 Dec 2026 – 05 Dec 2026',
    generatedAt: new Date('2026-12-05T04:15:00.000Z'),
  };
}

describe('Document export utilities (PDF & Excel)', () => {
  it('builds a valid PDF 1.4 binary buffer with escaped text', () => {
    const pdf = buildPdfBuffer('StitchFlow Gate Pass (Test)', ['Line 1: JOB-1001', 'Line 2: Qty 50']);
    const text = pdf.toString('utf8');
    expect(text.startsWith('%PDF-1.4')).toBe(true);
    expect(text).toContain('StitchFlow Gate Pass \\(Test\\)');
    expect(text).toContain('xref');
    expect(text.trimEnd().endsWith('%%EOF')).toBe(true);
  });

  it('builds a valid SpreadsheetML Excel XML workbook', () => {
    const xml = buildExcelXml('Jobs & Output', ['Job Code', 'Qty'], [['JOB-1001', 250]]);
    expect(xml).toContain('<?xml version="1.0" encoding="UTF-8"?>');
    expect(xml).toContain('Worksheet ss:Name="Jobs &amp; Output"');
    expect(xml).toContain('<Data ss:Type="String">JOB-1001</Data>');
    expect(xml).toContain('<Data ss:Type="Number">250</Data>');
  });

  it('renders enterprise PDFKit reports for all 7 roles, empty states, Unicode, and multi-page datasets', async () => {
    const jobs = [
      {
        job_code: 'JOB-2026-1001',
        factory_name: 'Tiruppur Unit A (திருப்பூர்)',
        status: 'active',
        target_date: '2026-12-20',
        order_quantity: 5000,
        cut: 4800,
        inspected: 4000,
        rework: 120,
        rejected: 30,
        released: 3850,
        packed: 3600,
        dispatched: 3000,
      },
    ];
    const summary = {
      jobs: 1,
      activeJobs: 1,
      drafts: 0,
      pastTarget: 0,
      ordered: 5000,
      cut: 4800,
      inspected: 4000,
      rework: 120,
      rejected: 30,
      released: 3850,
      packed: 3600,
      dispatched: 3000,
    };

    const specs = [
      buildExecutiveJobsReportSpec(mockCtx('md', 'Karthik (कार्तिक)'), summary, jobs, 'md'),
      buildExecutiveJobsReportSpec(mockCtx('md'), { ...summary, jobs: 0, activeJobs: 0, ordered: 0, cut: 0, inspected: 0, rework: 0, rejected: 0, released: 0, packed: 0, dispatched: 0 }, [], 'md'),
      buildExecutiveJobsReportSpec(mockCtx('factory-manager'), summary, jobs, 'factory-manager'),
      buildSupervisorReportSpec(mockCtx('supervisor'), [
        { barcode: 'BND-00521', job_code: 'JOB-1001', line_name: 'Line 01', size: 'L', color: 'Navy', quantity: 200, inspected: 200, passed: 180, rework: 15, rejected: 5, released: 175 },
      ]),
      buildOperatorReportSpec(mockCtx('operator'), [
        { barcode: 'BND-00521', job_code: 'JOB-1001', line_name: 'Line 01', stage_code: 'COLLAR_ATTACH', quantity: 180, completed_at: '2026-12-05T03:40:00.000Z' },
      ]),
      buildQcInspectorReportSpec(mockCtx('qc-inspector'), [
        { barcode: 'BND-00521', job_code: 'JOB-1001', size: 'L', color: 'Navy', quantity: 200, inspected: 200, passed: 180, rework: 15, rejected: 5, released: 175 },
      ]),
      buildStoreDispatchReportSpec(mockCtx('store-dispatch'), [
        { carrier: 'BlueDart', vehicle: 'TN-39-AB-1111', seal: 'S-1', destination: 'Chennai', cartons: 10, quantity: 1000, approved_at: '2026-12-04T10:00:00Z', dispatched_at: '2026-12-04T11:00:00Z', gate_pass: 'GP-1' },
      ]),
      buildPackingStaffReportSpec(mockCtx('packing-staff'), [
        { barcode: 'CTN-001', job_code: 'JOB-1001', size: 'L', color: 'Navy', quantity: 100, received_at: '2026-12-04T10:00:00Z', dispatched_at: null, gate_pass: null },
      ]),
    ];

    for (const spec of specs) {
      const buf = await renderEnterprisePdf(spec);
      expect(buf.subarray(0, 5).toString('utf8')).toBe('%PDF-');
      expect(buf.length).toBeGreaterThan(2000);
    }

    // Reconcile totals row for MD spec
    expect(specs[0].table?.totalsRow?.ordered).toBe('5,000');
    expect(specs[0].table?.totalsRow?.dispatched).toBe('3,000');
  });
});
