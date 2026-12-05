import { Platform, Share } from 'react-native';
import * as FileSystem from 'expo-file-system/legacy';
import { buildDemoExcelXml, shareFileOnDevice, triggerWebDownload } from './exportService';
import { useAuthStore } from '../store/authStore';

export interface ProcessShareRow {
  label: string;
  value: string | number;
}

export interface ProcessShareRecord {
  title: string;
  subtitle?: string;
  category: string;
  referenceId?: string;
  status?: string;
  rows: ProcessShareRow[];
  notes?: string;
  generatedAt?: string;
}

export type ProcessShareFormat = 'pdf' | 'excel' | 'text';

function formatReadableTimestamp(input?: string): string {
  const date = input ? new Date(input) : new Date();
  if (Number.isNaN(date.getTime())) return String(input ?? '');
  try {
    return new Intl.DateTimeFormat('en-GB', {
      day: '2-digit',
      month: 'short',
      year: 'numeric',
      hour: '2-digit',
      minute: '2-digit',
      hour12: true,
    }).format(date);
  } catch {
    return date.toLocaleString();
  }
}

function normalizePdfAscii(text: string): string {
  return String(text ?? '')
    .replace(/[—–]/g, '-')
    .replace(/·/g, '|')
    .replace(/₹/g, 'INR ')
    .replace(/[^\x20-\x7E]/g, ' ');
}

function escapePdfText(text: string): string {
  return normalizePdfAscii(text)
    .replace(/\\/g, '\\\\')
    .replace(/\(/g, '\\(')
    .replace(/\)/g, '\\)');
}

function wrapText(text: string, maxChars: number): string[] {
  const normalized = normalizePdfAscii(text).trim();
  if (!normalized) return ['-'];
  if (normalized.length <= maxChars) return [normalized];
  const lines: string[] = [];
  let rest = normalized;
  while (rest.length > maxChars) {
    let cut = rest.lastIndexOf(' ', maxChars);
    if (cut < 12) cut = maxChars;
    lines.push(rest.slice(0, cut).trim());
    rest = rest.slice(cut).trimStart();
  }
  if (rest) lines.push(rest);
  return lines;
}

/**
 * Builds a clean corporate vector-styled PDF 1.4 receipt/record document
 * using StitchFlow's brand colors (#4469B1 Royal Blue, #BCBCBC Soft Grey, #1CA64A Green).
 */
function buildStyledProcessPdf(record: ProcessShareRecord, preparedBy: string): string {
  const pageW = 595.28;
  const pageH = 841.89;
  const marginX = 40;
  const contentW = pageW - marginX * 2;
  const formattedTime = formatReadableTimestamp(record.generatedAt);

  const ops: string[] = [];

  // Royal Blue top header banner (#4469B1 => 0.267 0.412 0.694)
  ops.push('0.267 0.412 0.694 rg');
  ops.push(`${marginX} ${pageH - 94} ${contentW} 54 re f`);

  // Header text in white
  ops.push('BT 1 1 1 rg /F2 14 Tf');
  ops.push(`${marginX + 16} ${pageH - 60} Td (${escapePdfText('StitchFlow Production Intelligence')}) Tj`);
  ops.push('0 -16 Td /F1 9.5 Tf');
  ops.push(`(${escapePdfText(record.category.toUpperCase())}) Tj ET`);

  // Document Title & Subtitle
  let y = pageH - 122;
  ops.push(`BT 0.067 0.094 0.153 rg /F2 15 Tf ${marginX} ${y} Td (${escapePdfText(record.title)}) Tj ET`);
  y -= 18;
  if (record.subtitle) {
    ops.push(`BT 0.294 0.333 0.388 rg /F1 10 Tf ${marginX} ${y} Td (${escapePdfText(record.subtitle)}) Tj ET`);
    y -= 16;
  }

  // Accent divider
  ops.push('0.267 0.412 0.694 RG 1.2 w');
  ops.push(`${marginX} ${y} m ${pageW - marginX} ${y} l S`);
  y -= 20;

  // Metadata summary box (#F8FAFC fill, #CBD5E1 border)
  const metaH = 54;
  ops.push('0.973 0.980 0.988 rg 0.796 0.835 0.882 RG 0.8 w');
  ops.push(`${marginX} ${y - metaH} ${contentW} ${metaH} re B`);

  ops.push(`BT 0.42 0.45 0.50 rg /F2 8 Tf ${marginX + 12} ${y - 16} Td (REFERENCE) Tj`);
  ops.push(`190 0 Td (GENERATED) Tj ET`);
  ops.push(`BT 0.067 0.094 0.153 rg /F1 9.5 Tf ${marginX + 12} ${y - 29} Td (${escapePdfText(record.referenceId || '-')}) Tj`);
  ops.push(`190 0 Td (${escapePdfText(formattedTime)}) Tj ET`);

  ops.push(`BT 0.42 0.45 0.50 rg /F2 8 Tf ${marginX + 12} ${y - 44} Td (PREPARED BY: ) rg`);
  ops.push(`0.067 0.094 0.153 rg /F1 8.5 Tf (${escapePdfText(preparedBy)}) Tj`);
  if (record.status) {
    ops.push(` 0.110 0.651 0.290 rg /F2 8.5 Tf (   |   STATUS: ${escapePdfText(record.status.toUpperCase())}) Tj`);
  }
  ops.push('ET');
  y -= metaH + 20;

  // Table header (#4469B1)
  const colSplit = marginX + 175;
  ops.push('0.267 0.412 0.694 rg');
  ops.push(`${marginX} ${y - 24} ${contentW} 24 re f`);
  ops.push(`BT 1 1 1 rg /F2 9 Tf ${marginX + 12} ${y - 16} Td (FIELD) Tj`);
  ops.push(`${colSplit - marginX} 0 Td (VALUE) Tj ET`);
  y -= 24;

  // Detail rows
  record.rows.forEach((row, idx) => {
    const valLines = wrapText(String(row.value ?? '-'), 52);
    const rowH = Math.max(22, valLines.length * 13 + 10);
    if (y - rowH < 70) return; // keep safely above footer

    if (idx % 2 === 1) {
      ops.push('0.957 0.965 0.980 rg');
      ops.push(`${marginX} ${y - rowH} ${contentW} ${rowH} re f`);
    }
    ops.push('0.886 0.910 0.941 RG 0.6 w');
    ops.push(`${marginX} ${y - rowH} m ${pageW - marginX} ${y - rowH} l S`);

    ops.push(`BT 0.294 0.333 0.388 rg /F2 9 Tf ${marginX + 12} ${y - 15} Td (${escapePdfText(row.label)}) Tj ET`);
    valLines.forEach((line, lIdx) => {
      ops.push(`BT 0.067 0.094 0.153 rg /F1 9.5 Tf ${colSplit} ${y - 15 - lIdx * 13} Td (${escapePdfText(line)}) Tj ET`);
    });
    y -= rowH;
  });

  if (record.notes && y > 110) {
    y -= 16;
    ops.push(`BT 0.42 0.45 0.50 rg /F2 8.5 Tf ${marginX} ${y} Td (NOTES) Tj ET`);
    y -= 14;
    wrapText(record.notes, 84).slice(0, 4).forEach((line) => {
      ops.push(`BT 0.294 0.333 0.388 rg /F1 9 Tf ${marginX} ${y} Td (${escapePdfText(line)}) Tj ET`);
      y -= 13;
    });
  }

  // Footer
  ops.push('0.737 0.737 0.737 RG 0.6 w');
  ops.push(`${marginX} 44 m ${pageW - marginX} 44 l S`);
  ops.push(`BT 0.663 0.663 0.663 rg /F2 7.5 Tf ${marginX} 28 Td (CONFIDENTIAL - STITCHFLOW ENTERPRISE RECORD) Tj`);
  ops.push(`340 0 Td (Page 1 of 1) Tj ET`);

  const stream = ops.join('\n');
  const objects = [
    '1 0 obj\n<< /Type /Catalog /Pages 2 0 R >>\nendobj\n',
    '2 0 obj\n<< /Type /Pages /Kids [5 0 R] /Count 1 >>\nendobj\n',
    '3 0 obj\n<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>\nendobj\n',
    '4 0 obj\n<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica-Bold >>\nendobj\n',
    `5 0 obj\n<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${pageW} ${pageH}] /Resources << /Font << /F1 3 0 R /F2 4 0 R >> >> /Contents 6 0 R >>\nendobj\n`,
    `6 0 obj\n<< /Length ${stream.length} >>\nstream\n${stream}\nendstream\nendobj\n`,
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
  return `${body}${xref}trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${xrefOffset}\n%%EOF\n`;
}

export function buildProcessShareText(record: ProcessShareRecord, preparedBy: string): string {
  const lines = [
    `*StitchFlow — ${record.title}*`,
    record.subtitle ? record.subtitle : null,
    record.referenceId ? `Reference: ${record.referenceId}` : null,
    record.status ? `Status: ${record.status}` : null,
    ...record.rows.map((r) => `${r.label}: ${r.value}`),
    record.notes ? `Notes: ${record.notes}` : null,
    `Prepared By: ${preparedBy}`,
    `Time: ${formatReadableTimestamp(record.generatedAt)}`,
  ].filter(Boolean);
  return lines.join('\n');
}

export async function shareProcessRecord(
  record: ProcessShareRecord,
  format: ProcessShareFormat,
): Promise<void> {
  const user = useAuthStore.getState().user;
  const preparedBy = user ? `${user.name} (${user.employeeId})` : 'StitchFlow Operator';
  const slug = (record.referenceId || record.category || 'record')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-|-$/g, '')
    .slice(0, 40) || 'record';

  if (format === 'text') {
    const message = buildProcessShareText(record, preparedBy);
    await Share.share({
      title: `StitchFlow — ${record.title}`,
      message,
    });
    return;
  }

  if (format === 'excel') {
    const xml = buildDemoExcelXml(
      record.category.slice(0, 31) || 'Process Record',
      ['Field', 'Value'],
      [
        ['Title', record.title],
        ...(record.referenceId ? [['Reference', record.referenceId]] : []),
        ...(record.status ? [['Status', record.status]] : []),
        ...record.rows.map((r) => [r.label, r.value]),
        ...(record.notes ? [['Notes', record.notes]] : []),
        ['Prepared By', preparedBy],
        ['Generated At', formatReadableTimestamp(record.generatedAt)],
      ],
    );
    const filename = `stitchflow-${slug}.xls`;
    const mimeType = 'application/vnd.ms-excel';
    if (Platform.OS === 'web') {
      triggerWebDownload(filename, xml, mimeType);
      return;
    }
    const baseDir = FileSystem.cacheDirectory ?? FileSystem.documentDirectory;
    if (!baseDir) throw new Error('Device storage directory unavailable');
    const fileUri = `${baseDir}${filename}`;
    await FileSystem.writeAsStringAsync(fileUri, xml, { encoding: FileSystem.EncodingType.UTF8 });
    await shareFileOnDevice(fileUri, mimeType, `${record.title} (Excel)`, 'com.microsoft.excel.xls');
    return;
  }

  // PDF format
  const pdfContent = buildStyledProcessPdf(record, preparedBy);
  const filename = `stitchflow-${slug}.pdf`;
  const mimeType = 'application/pdf';
  if (Platform.OS === 'web') {
    triggerWebDownload(filename, pdfContent, mimeType);
    return;
  }
  const baseDir = FileSystem.cacheDirectory ?? FileSystem.documentDirectory;
  if (!baseDir) throw new Error('Device storage directory unavailable');
  const fileUri = `${baseDir}${filename}`;
  await FileSystem.writeAsStringAsync(fileUri, pdfContent, { encoding: FileSystem.EncodingType.UTF8 });
  await shareFileOnDevice(fileUri, mimeType, `${record.title} (PDF)`, 'com.adobe.pdf');
}
