import { Platform, Share } from 'react-native';
import * as FileSystem from 'expo-file-system/legacy';
import * as Sharing from 'expo-sharing';
import { UserRole } from '../core/types';
import { QC_INSPECTIONS, TODAY_SHIFT } from '../fixtures/mockData';
import { getApiBaseUrl, getStoredSession, refreshStoredAccessToken } from '../services/api/apiClient';
import { useAuthStore } from '../store/authStore';
import { useDemoStore } from '../store/demoStore';
import { useLanguageStore } from '../store/languageStore';
import i18n from '../i18n';

export interface RoleExportPayload {
  role: string;
  employeeId: string;
  userName: string;
  title: string;
  sheetName: string;
  generatedAt: string;
  headers: string[];
  rows: Array<Array<string | number>>;
  summaryText: string;
  excelXml: string;
  csv: string;
}

const getBaseUrl = () => getApiBaseUrl();

function escapeXml(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}

export function buildDemoExcelXml(
  sheetName: string,
  headers: string[],
  rows: Array<Array<string | number>>,
): string {
  const safeSheet = escapeXml(sheetName.slice(0, 31) || 'Report');
  const renderRow = (cells: Array<string | number>) =>
    `<Row>${cells
      .map((cell) => {
        const isNum = typeof cell === 'number' && Number.isFinite(cell);
        return `<Cell><Data ss:Type="${isNum ? 'Number' : 'String'}">${escapeXml(String(cell))}</Data></Cell>`;
      })
      .join('')}</Row>`;

  return [
    '<?xml version="1.0" encoding="UTF-8"?>',
    '<?mso-application progid="Excel.Sheet"?>',
    '<Workbook xmlns="urn:schemas-microsoft-com:office:spreadsheet" xmlns:ss="urn:schemas-microsoft-com:office:spreadsheet">',
    `<Worksheet ss:Name="${safeSheet}"><Table>`,
    renderRow(headers),
    ...rows.map(renderRow),
    '</Table></Worksheet></Workbook>',
  ].join('\n');
}

function buildDemoRoleExport(role: UserRole, userName: string, employeeId: string): RoleExportPayload {
  const { bundles, cartons, jobs } = useDemoStore.getState();
  const generatedAt = new Date().toISOString();
  let title = 'StitchFlow - Role Data Export';
  let sheetName = 'Role Report';
  let headers: string[] = [];
  let rows: Array<Array<string | number>> = [];

  if (role === 'operator') {
    title = 'StitchFlow - Operator Production Output';
    sheetName = 'Operator Output';
    headers = ['Bundle Code', 'Job Code', 'Style', 'Size', 'Color', 'Completed Qty', 'Target Qty', 'Status'];
    rows = bundles.map((b) => [b.bundleCode, b.jobCode, b.styleName, b.size, b.color, b.completedQty, b.quantity, b.status]);
  } else if (role === 'supervisor') {
    title = 'StitchFlow - Supervisor Line Bundles & WIP';
    sheetName = 'Line Bundles WIP';
    headers = ['Bundle Code', 'Job Code', 'Line', 'Size', 'Color', 'Qty', 'Completed', 'Rework', 'Status'];
    rows = bundles.map((b) => [b.bundleCode, b.jobCode, b.lineName, b.size, b.color, b.quantity, b.completedQty, b.reworkQty, b.status]);
  } else if (role === 'qc-inspector') {
    title = 'StitchFlow - QC Inspection & Release Ledger';
    sheetName = 'QC Ledger';
    headers = ['Bundle Code', 'Job Code', 'Inspected', 'Passed', 'Rework', 'Rejected', 'Released', 'Status'];
    rows = QC_INSPECTIONS.map((q) => [
      q.bundleCode, q.jobCode, q.inspectedQty, q.passedQty, q.reworkQty, q.rejectedQty, q.releasedQty, q.status,
    ]);
  } else if (role === 'store-dispatch') {
    title = 'StitchFlow - Store & Dispatch Cartons';
    sheetName = 'Dispatch Cartons';
    headers = ['Carton Code', 'Job Code', 'Style', 'Size', 'Color', 'Quantity', 'Status'];
    rows = cartons.map((c) => [c.cartonCode, c.jobCode, c.styleName, c.size, c.color, c.quantity, c.status]);
  } else if (role === 'packing-staff') {
    title = 'StitchFlow - Packing Cartons & Handover';
    sheetName = 'Packing Cartons';
    headers = ['Carton Code', 'Job Code', 'Style', 'Size', 'Color', 'Quantity', 'Packed By', 'Status'];
    rows = cartons.map((c) => [c.cartonCode, c.jobCode, c.styleName, c.size, c.color, c.quantity, c.packedBy, c.status]);
  } else {
    title = role === 'md'
      ? 'StitchFlow - Managing Director Executive Report'
      : 'StitchFlow - Factory Manager Operations Report';
    sheetName = role === 'md' ? 'MD Executive' : 'Factory Jobs';
    headers = ['Job Code', 'Style', 'Buyer', 'Order Qty', 'Cut', 'Stitched', 'Packed', 'Rework', 'Rejected', 'Status'];
    rows = jobs.map((j) => [
      j.jobCode, j.styleName, j.buyerName, j.orderQuantity, j.cuttingQty, j.sewingOutQty,
      j.packingQty, j.reworkQty, j.rejectedQty, j.status,
    ]);
  }

  const excelXml = buildDemoExcelXml(sheetName, headers, rows);
  const csv = [headers.join(','), ...rows.map((r) => r.map((v) => `"${String(v).replace(/"/g, '""')}"`).join(','))].join('\r\n');
  const summaryLines = [
    title,
    `Role      : ${role.toUpperCase()}`,
    `Employee  : ${userName} (${employeeId})`,
    `Shift     : ${TODAY_SHIFT.shiftType} (${TODAY_SHIFT.date})`,
    `Generated : ${generatedAt}`,
    `Records   : ${rows.length}`,
    '',
    ...rows.map((r, idx) => `${idx + 1}. ${headers.map((h, i) => `${h}: ${r[i] ?? '-'}`).join(' | ')}`),
  ];

  return {
    role,
    employeeId,
    userName,
    title,
    sheetName,
    generatedAt,
    headers,
    rows,
    summaryText: summaryLines.join('\n'),
    excelXml,
    csv,
  };
}

export function triggerWebDownload(filename: string, content: BlobPart, mimeType: string) {
  if (typeof document === 'undefined' || typeof URL === 'undefined') return;
  const blob = new Blob([content], { type: mimeType });
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = filename;
  document.body.appendChild(link);
  link.click();
  document.body.removeChild(link);
  URL.revokeObjectURL(url);
}

function escapePdfText(text: string): string {
  return text
    .replace(/[—–]/g, '-')
    .replace(/₹/g, 'INR ')
    .replace(/€/g, 'EUR ')
    .replace(/£/g, 'GBP ')
    .replace(/[^\x20-\x7E]/g, ' ')
    .replace(/\\/g, '\\\\')
    .replace(/\(/g, '\\(')
    .replace(/\)/g, '\\)');
}

function buildDemoPdfContent(title: string, lines: string[]): string {
  const linesPerPage = 46;
  const pages: string[][] = [];
  for (let i = 0; i < Math.max(1, lines.length); i += linesPerPage) {
    const chunk = lines.slice(i, i + linesPerPage);
    const heading = pages.length === 0 ? title : `${title} (cont. ${pages.length + 1})`;
    pages.push([heading, '', ...chunk]);
  }

  const fontObjId = 3;
  const pageObjIds: number[] = [];
  const dynamicObjs: string[] = [];
  let nextId = 4;

  for (const pageLines of pages) {
    const pageId = nextId++;
    const contentId = nextId++;
    pageObjIds.push(pageId);

    const contentOps: string[] = ['BT', '/F1 11 Tf', '40 760 Td', '14 TL'];
    for (let i = 0; i < pageLines.length; i += 1) {
      const text = escapePdfText(pageLines[i]);
      if (i === 0) {
        contentOps.push(`/F1 13 Tf (${text}) Tj /F1 10 Tf T*`);
      } else {
        contentOps.push(`(${text}) Tj T*`);
      }
    }
    contentOps.push('ET');
    const stream = contentOps.join('\n');

    dynamicObjs.push(
      `${pageId} 0 obj\n<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F1 ${fontObjId} 0 R >> >> /Contents ${contentId} 0 R >>\nendobj\n`,
    );
    dynamicObjs.push(
      `${contentId} 0 obj\n<< /Length ${stream.length} >>\nstream\n${stream}\nendstream\nendobj\n`,
    );
  }

  const objects: string[] = [
    '1 0 obj\n<< /Type /Catalog /Pages 2 0 R >>\nendobj\n',
    `2 0 obj\n<< /Type /Pages /Kids [${pageObjIds.map((id) => `${id} 0 R`).join(' ')}] /Count ${pageObjIds.length} >>\nendobj\n`,
    '3 0 obj\n<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>\nendobj\n',
    ...dynamicObjs,
  ];

  let body = '%PDF-1.4\n';
  const offsets: number[] = [0];
  for (const obj of objects) {
    offsets.push(body.length);
    body += obj;
  }
  const xrefOffset = body.length;
  let xref = `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n`;
  for (let i = 1; i <= objects.length; i += 1) {
    xref += `${String(offsets[i]).padStart(10, '0')} 00000 n \n`;
  }
  const trailer = `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${xrefOffset}\n%%EOF\n`;
  return body + xref + trailer;
}

export async function shareFileOnDevice(
  fileUri: string,
  mimeType: string,
  dialogTitle: string,
  uti: string,
) {
  const canShare = await Sharing.isAvailableAsync();
  if (canShare) {
    await Sharing.shareAsync(fileUri, { mimeType, dialogTitle, UTI: uti });
    return;
  }
  await Share.share({ title: dialogTitle, url: fileUri });
}

export async function downloadAndShareDocument(
  endpoint: string,
  filename: string,
  mimeType: string,
  uti: string,
  dialogTitle: string,
): Promise<void> {
  const session = await getStoredSession();
  let token = session?.accessToken;

  if (Platform.OS === 'web') {
    let res = await fetch(`${getBaseUrl()}${endpoint}`, {
      headers: token ? { Authorization: `Bearer ${token}` } : {},
    });
    if (res.status === 401 && session?.refreshToken) {
      const nextToken = await refreshStoredAccessToken();
      if (nextToken) {
        token = nextToken;
        res = await fetch(`${getBaseUrl()}${endpoint}`, {
          headers: { Authorization: `Bearer ${token}` },
        });
      }
    }
    if (!res.ok) throw new Error(`Export failed (${res.status})`);
    const blob = await res.blob();
    triggerWebDownload(filename, blob, mimeType);
    return;
  }

  const baseDir = FileSystem.cacheDirectory ?? FileSystem.documentDirectory;
  if (!baseDir) throw new Error('Device storage directory unavailable');
  const fileUri = `${baseDir}${filename}`;
  let result = await FileSystem.downloadAsync(`${getBaseUrl()}${endpoint}`, fileUri, {
    headers: token ? { Authorization: `Bearer ${token}` } : {},
  });
  if (result.status === 401 && session?.refreshToken) {
    const nextToken = await refreshStoredAccessToken();
    if (nextToken) {
      token = nextToken;
      result = await FileSystem.downloadAsync(`${getBaseUrl()}${endpoint}`, fileUri, {
        headers: { Authorization: `Bearer ${token}` },
      });
    }
  }
  if (result.status < 200 || result.status >= 300) {
    throw new Error(`Export failed (${result.status})`);
  }
  await shareFileOnDevice(result.uri, mimeType, dialogTitle, uti);
}

/**
 * Exports the current user's role-scoped data as a real PDF or Excel file.
 */
export async function exportRoleReport(
  format: 'pdf' | 'excel',
  factoryId?: string,
): Promise<RoleExportPayload> {
  const { user, isDemoMode } = useAuthStore.getState();
  const role: UserRole = user?.role ?? 'operator';
  const userName = user?.name ?? 'Employee';
  const employeeId = user?.employeeId ?? 'EMP';
  const ext = format === 'pdf' ? 'pdf' : 'xls';
  const mimeType = format === 'pdf' ? 'application/pdf' : 'application/vnd.ms-excel';
  const uti = format === 'pdf' ? 'com.adobe.pdf' : 'com.microsoft.excel.xls';

  if (isDemoMode) {
    const payload = buildDemoRoleExport(role, userName, employeeId);
    const filename = `stitchflow-${role}-demo.${ext}`;
    const fileContent =
      format === 'excel'
        ? payload.excelXml
        : buildDemoPdfContent(payload.title, payload.summaryText.split('\n').slice(1));

    if (Platform.OS === 'web') {
      triggerWebDownload(filename, fileContent, mimeType);
      return payload;
    }

    const baseDir = FileSystem.cacheDirectory ?? FileSystem.documentDirectory;
    if (!baseDir) throw new Error('Device storage directory unavailable');
    const fileUri = `${baseDir}${filename}`;
    await FileSystem.writeAsStringAsync(fileUri, fileContent, {
      encoding: FileSystem.EncodingType.UTF8,
    });
    await shareFileOnDevice(fileUri, mimeType, `${payload.title} (${format.toUpperCase()})`, uti);
    return payload;
  }

  const locale = useLanguageStore.getState().language ?? 'en';
  const params = new URLSearchParams();
  if (factoryId) params.set('factoryId', factoryId);
  params.set('locale', locale);
  const suffix = `?${params.toString()}`;
  const liveExt = format === 'pdf' ? 'pdf' : 'xlsx';
  const liveMime =
    format === 'pdf'
      ? 'application/pdf'
      : 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';
  const liveUti =
    format === 'pdf' ? 'com.adobe.pdf' : 'org.openxmlformats.spreadsheetml.sheet';
  const endpoint = format === 'pdf' ? `/reports/role-export.pdf${suffix}` : `/reports/role-export.xlsx${suffix}`;
  const filename = `stitchflow-${role}-report.${liveExt}`;
  const title = i18n.t('reports:exportReportTitle', { defaultValue: `StitchFlow ${role.toUpperCase()} Report` });
  await downloadAndShareDocument(endpoint, filename, liveMime, liveUti, title);
  return {
    role,
    employeeId,
    userName,
    title,
    sheetName: role.toUpperCase(),
    generatedAt: new Date().toISOString(),
    headers: [],
    rows: [],
    summaryText: title,
    excelXml: '',
    csv: '',
  };
}
