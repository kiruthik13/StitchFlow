import * as fs from 'fs';
import * as path from 'path';
import PDFDocument = require('pdfkit');

export const SF_PALETTE = {
  royalBlue: '#4469B1',
  navy: '#1E356B',
  softGrey: '#BCBCBC',
  silver: '#A9A9A9',
  signalRed: '#EC3327',
  amber: '#FBB315',
  green: '#1CA64A',
  ink: '#111827',
  muted: '#4B5563',
  surface: '#F8FAFC',
  zebra: '#F4F6FA',
  border: '#E2E8F0',
  white: '#FFFFFF',
  greenBg: '#EAF7EF',
  amberBg: '#FEF7E0',
  redBg: '#FDECEC',
  greyBg: '#F1F5F9',
} as const;

export interface PdfReportMetadata {
  title: string;
  subtitle?: string;
  roleLabel: string;
  organizationName: string;
  factoryScope: string;
  employeeName: string;
  employeeId: string;
  reportingPeriod: string;
  generatedAt: Date | string;
  timezone?: string;
  totalRecords: number;
  orientation?: 'landscape' | 'portrait';
  locale?: 'en' | 'ta' | 'hi';
}

export interface PdfKpiCard {
  label: string;
  value: string;
  sublabel?: string;
  tone?: 'brand' | 'green' | 'amber' | 'red' | 'neutral';
}

export interface PdfBarItem {
  label: string;
  value: number;
  unit?: string;
  color?: string;
  formattedValue?: string;
}

export interface PdfSegmentItem {
  label: string;
  value: number;
  color: string;
  unit?: string;
}

export interface PdfTableColumn {
  key: string;
  header: string;
  widthRatio: number;
  align?: 'left' | 'right' | 'center';
  isStatus?: boolean;
  bold?: boolean;
}

export interface PdfTableRow {
  [key: string]: string | number | null | undefined;
}

export interface PdfTableOptions {
  totalsRow?: PdfTableRow;
  emptyMessage?: string;
}

export interface EnterprisePdfSection {
  type: 'kpis' | 'heading' | 'barChart' | 'dualCharts' | 'stackedBar' | 'table' | 'empty';
}

export interface EnterprisePdfReportSpec {
  meta: PdfReportMetadata;
  kpis?: PdfKpiCard[];
  charts?: Array<
    | { kind: 'bar'; title: string; subtitle?: string; items: PdfBarItem[] }
    | { kind: 'stacked'; title: string; subtitle?: string; segments: PdfSegmentItem[] }
  >;
  table?: {
    sectionTitle: string;
    sectionSubtitle?: string;
    columns: PdfTableColumn[];
    rows: PdfTableRow[];
    totalsRow?: PdfTableRow;
    emptyMessage?: string;
  };
  extraSections?: Array<{
    sectionTitle: string;
    sectionSubtitle?: string;
    columns: PdfTableColumn[];
    rows: PdfTableRow[];
    totalsRow?: PdfTableRow;
    emptyMessage?: string;
  }>;
}

type FontFamilyKey = 'sans' | 'sans-bold' | 'tamil' | 'tamil-bold' | 'deva' | 'deva-bold';

interface RegisteredFonts {
  sans: string;
  sansBold: string;
  tamil: string;
  tamilBold: string;
  deva: string;
  devaBold: string;
}

const DEFAULT_TIMEZONE = process.env.DEFAULT_TIMEZONE || 'Asia/Kolkata';

export function formatNumber(value: number | null | undefined, decimals = 0): string {
  const num = Number(value ?? 0);
  if (!Number.isFinite(num)) return '0';
  return new Intl.NumberFormat('en-US', {
    minimumFractionDigits: decimals,
    maximumFractionDigits: decimals,
  }).format(num);
}

export function formatQty(value: number | null | undefined, unit = 'pcs'): string {
  return `${formatNumber(value, 0)} ${unit}`.trim();
}

export function formatReportTimestamp(input: Date | string | null | undefined, timezone = DEFAULT_TIMEZONE): string {
  if (!input) return 'Not Recorded';
  const raw = typeof input === 'string' ? input.trim() : input;
  if (!raw || raw === '-' || (typeof raw === 'string' && raw.toLowerCase() === 'pending')) {
    return raw === 'pending' || raw === 'Pending' ? 'Pending' : '-';
  }
  const date = raw instanceof Date ? raw : new Date(raw);
  if (Number.isNaN(date.getTime())) {
    return String(input);
  }
  try {
    return new Intl.DateTimeFormat('en-GB', {
      timeZone: timezone,
      day: '2-digit',
      month: 'short',
      year: 'numeric',
      hour: '2-digit',
      minute: '2-digit',
      hour12: true,
      timeZoneName: 'short',
    }).format(date);
  } catch {
    return new Intl.DateTimeFormat('en-GB', {
      day: '2-digit',
      month: 'short',
      year: 'numeric',
      hour: '2-digit',
      minute: '2-digit',
      hour12: true,
    }).format(date);
  }
}

export function formatReportDate(input: string | null | undefined): string {
  if (!input) return '-';
  const trimmed = String(input).trim();
  if (/^\d{4}-\d{2}-\d{2}$/.test(trimmed)) {
    const [y, m, d] = trimmed.split('-').map(Number);
    const dt = new Date(Date.UTC(y, m - 1, d));
    return new Intl.DateTimeFormat('en-GB', {
      timeZone: 'UTC',
      day: '2-digit',
      month: 'short',
      year: 'numeric',
    }).format(dt);
  }
  return formatReportTimestamp(trimmed);
}

function tryResolveFont(pkgPath: string): string | null {
  try {
    const resolved = require.resolve(pkgPath);
    return fs.existsSync(resolved) ? resolved : null;
  } catch {
    return null;
  }
}

function registerDocumentFonts(doc: PDFKit.PDFDocument): RegisteredFonts {
  const sansPath = tryResolveFont('@expo-google-fonts/noto-sans/400Regular/NotoSans_400Regular.ttf');
  const sansBoldPath = tryResolveFont('@expo-google-fonts/noto-sans/700Bold/NotoSans_700Bold.ttf');
  const tamilPath = tryResolveFont('@expo-google-fonts/noto-sans-tamil/400Regular/NotoSansTamil_400Regular.ttf');
  const tamilBoldPath = tryResolveFont('@expo-google-fonts/noto-sans-tamil/700Bold/NotoSansTamil_700Bold.ttf');
  const devaPath = tryResolveFont('@expo-google-fonts/noto-sans-devanagari/400Regular/NotoSansDevanagari_400Regular.ttf');
  const devaBoldPath = tryResolveFont('@expo-google-fonts/noto-sans-devanagari/700Bold/NotoSansDevanagari_700Bold.ttf');

  const fonts: RegisteredFonts = {
    sans: 'Helvetica',
    sansBold: 'Helvetica-Bold',
    tamil: 'Helvetica',
    tamilBold: 'Helvetica-Bold',
    deva: 'Helvetica',
    devaBold: 'Helvetica-Bold',
  };

  if (sansPath) {
    doc.registerFont('sf-sans', sansPath);
    fonts.sans = 'sf-sans';
  }
  if (sansBoldPath) {
    doc.registerFont('sf-sans-bold', sansBoldPath);
    fonts.sansBold = 'sf-sans-bold';
  }
  if (tamilPath) {
    doc.registerFont('sf-tamil', tamilPath);
    fonts.tamil = 'sf-tamil';
  } else {
    fonts.tamil = fonts.sans;
  }
  if (tamilBoldPath) {
    doc.registerFont('sf-tamil-bold', tamilBoldPath);
    fonts.tamilBold = 'sf-tamil-bold';
  } else {
    fonts.tamilBold = fonts.sansBold;
  }
  if (devaPath) {
    doc.registerFont('sf-deva', devaPath);
    fonts.deva = 'sf-deva';
  } else {
    fonts.deva = fonts.sans;
  }
  if (devaBoldPath) {
    doc.registerFont('sf-deva-bold', devaBoldPath);
    fonts.devaBold = 'sf-deva-bold';
  } else {
    fonts.devaBold = fonts.sansBold;
  }

  return fonts;
}

function resolveLogoPath(): string | null {
  const candidates = [
    path.resolve(__dirname, '../../../assets/stitchflow-symbol.png'),
    path.resolve(process.cwd(), 'assets/stitchflow-symbol.png'),
    path.resolve(process.cwd(), 'backend/assets/stitchflow-symbol.png'),
    path.resolve(process.cwd(), '../assets/branding/stitchflow-symbol.png'),
  ];
  for (const candidate of candidates) {
    if (fs.existsSync(candidate)) return candidate;
  }
  return null;
}

function detectFontKey(text: string, bold: boolean): FontFamilyKey {
  if (/[\u0B80-\u0BFF]/.test(text)) return bold ? 'tamil-bold' : 'tamil';
  if (/[\u0900-\u097F]/.test(text)) return bold ? 'deva-bold' : 'deva';
  return bold ? 'sans-bold' : 'sans';
}

function fontNameForKey(fonts: RegisteredFonts, key: FontFamilyKey): string {
  switch (key) {
    case 'sans-bold':
      return fonts.sansBold;
    case 'tamil':
      return fonts.tamil;
    case 'tamil-bold':
      return fonts.tamilBold;
    case 'deva':
      return fonts.deva;
    case 'deva-bold':
      return fonts.devaBold;
    default:
      return fonts.sans;
  }
}

function splitScriptRuns(text: string): Array<{ text: string; script: 'latin' | 'tamil' | 'deva' }> {
  const runs: Array<{ text: string; script: 'latin' | 'tamil' | 'deva' }> = [];
  let current = '';
  let currentScript: 'latin' | 'tamil' | 'deva' | null = null;

  for (const ch of text) {
    const code = ch.codePointAt(0) ?? 0;
    const script: 'latin' | 'tamil' | 'deva' =
      code >= 0x0b80 && code <= 0x0bff
        ? 'tamil'
        : code >= 0x0900 && code <= 0x097f
        ? 'deva'
        : 'latin';
    if (currentScript === null || currentScript === script) {
      current += ch;
      currentScript = script;
    } else {
      runs.push({ text: current, script: currentScript });
      current = ch;
      currentScript = script;
    }
  }
  if (current && currentScript) {
    runs.push({ text: current, script: currentScript });
  }
  return runs;
}

function drawStyledText(
  doc: PDFKit.PDFDocument,
  fonts: RegisteredFonts,
  rawText: string,
  x: number,
  y: number,
  options: PDFKit.Mixins.TextOptions & { bold?: boolean; fontSize?: number; color?: string } = {},
) {
  const text = String(rawText ?? '');
  const bold = Boolean(options.bold);
  const fontSize = options.fontSize ?? 9;
  const color = options.color ?? SF_PALETTE.ink;

  const textOpts: PDFKit.Mixins.TextOptions = {
    width: options.width,
    align: options.align,
    lineGap: options.lineGap ?? 1.5,
    ellipsis: options.ellipsis,
    lineBreak: options.lineBreak,
  };

  doc.fontSize(fontSize).fillColor(color);
  const runs = splitScriptRuns(text);
  if (runs.length <= 1) {
    const fontKey = detectFontKey(text, bold);
    doc.font(fontNameForKey(fonts, fontKey));
    doc.text(text, x, y, textOpts);
    return;
  }

  for (let i = 0; i < runs.length; i += 1) {
    const run = runs[i];
    const fontKey: FontFamilyKey =
      run.script === 'tamil'
        ? bold
          ? 'tamil-bold'
          : 'tamil'
        : run.script === 'deva'
        ? bold
          ? 'deva-bold'
          : 'deva'
        : bold
        ? 'sans-bold'
        : 'sans';
    doc.font(fontNameForKey(fonts, fontKey));
    const isFirst = i === 0;
    const isLast = i === runs.length - 1;
    if (isFirst) {
      doc.text(run.text, x, y, { ...textOpts, continued: !isLast });
    } else {
      doc.text(run.text, { ...textOpts, continued: !isLast });
    }
  }
}

function measureStyledHeight(
  doc: PDFKit.PDFDocument,
  fonts: RegisteredFonts,
  rawText: string,
  width: number,
  fontSize = 8.5,
  bold = false,
): number {
  const text = String(rawText ?? '');
  if (!text) return fontSize + 2;
  const fontKey = detectFontKey(text, bold);
  doc.font(fontNameForKey(fonts, fontKey)).fontSize(fontSize);
  return doc.heightOfString(text, { width: Math.max(10, width), lineGap: 1.5 });
}

export function getStatusVisual(statusRaw: string): {
  label: string;
  fg: string;
  bg: string;
} {
  const normalized = String(statusRaw ?? '').trim().toLowerCase();
  if (normalized === 'active' || normalized === 'completed' || normalized === 'passed' || normalized === 'released' || normalized === 'dispatched' || normalized === 'received') {
    return {
      label: formatStatusText(statusRaw),
      fg: SF_PALETTE.green,
      bg: SF_PALETTE.greenBg,
    };
  }
  if (normalized === 'rejected' || normalized === 'critical' || normalized === 'cancelled' || normalized === 'delayed' || normalized === 'overdue') {
    return {
      label: formatStatusText(statusRaw),
      fg: SF_PALETTE.signalRed,
      bg: SF_PALETTE.redBg,
    };
  }
  if (normalized === 'pending' || normalized === 'on-hold' || normalized === 'on hold' || normalized === 'rework' || normalized === 'awaiting') {
    return {
      label: formatStatusText(statusRaw),
      fg: '#9A6700',
      bg: SF_PALETTE.amberBg,
    };
  }
  return {
    label: formatStatusText(statusRaw || 'Draft'),
    fg: SF_PALETTE.muted,
    bg: SF_PALETTE.greyBg,
  };
}

function formatStatusText(raw: string): string {
  const trimmed = String(raw ?? '').trim();
  if (!trimmed) return '-';
  return trimmed
    .replace(/[-_]/g, ' ')
    .replace(/\b\w/g, (ch) => ch.toUpperCase());
}

export async function renderEnterprisePdf(spec: EnterprisePdfReportSpec): Promise<Buffer> {
  const orientation = spec.meta.orientation ?? 'landscape';
  const marginX = 34;
  const headerFirstTop = 28;
  const continuationTop = 50;
  const footerReserved = 42;

  const doc = new PDFDocument({
    size: 'A4',
    layout: orientation,
    margins: { top: headerFirstTop, bottom: 20, left: marginX, right: marginX },
    bufferPages: true,
    info: {
      Title: spec.meta.title,
      Author: 'StitchFlow Production Intelligence',
      Subject: `${spec.meta.roleLabel} — ${spec.meta.organizationName}`,
      Creator: 'StitchFlow Enterprise Reporting Engine',
    },
  });

  const chunks: Buffer[] = [];
  const pdfBufferPromise = new Promise<Buffer>((resolve, reject) => {
    doc.on('data', (chunk: Buffer) => chunks.push(chunk));
    doc.on('end', () => resolve(Buffer.concat(chunks)));
    doc.on('error', reject);
  });

  const fonts = registerDocumentFonts(doc);
  const logoPath = resolveLogoPath();
  const pageWidth = doc.page.width;
  const pageHeight = doc.page.height;
  const contentWidth = pageWidth - marginX * 2;
  const maxContentY = pageHeight - footerReserved;

  let y = headerFirstTop;

  const ensureSpace = (neededHeight: number): boolean => {
    if (y + neededHeight <= maxContentY) return false;
    doc.addPage();
    y = continuationTop;
    return true;
  };

  // --- 1. Page 1 Corporate Brand Header ---
  if (logoPath) {
    try {
      doc.image(logoPath, marginX, y, { width: 28, height: 28 });
    } catch {
      // Non-fatal if image fails to decode
    }
  }
  const brandX = logoPath ? marginX + 36 : marginX;
  drawStyledText(doc, fonts, 'StitchFlow', brandX, y + 1, {
    bold: true,
    fontSize: 15,
    color: SF_PALETTE.navy,
  });
  drawStyledText(doc, fonts, 'PRODUCTION INTELLIGENCE', brandX, y + 18, {
    bold: true,
    fontSize: 7.5,
    color: SF_PALETTE.royalBlue,
  });

  // Right side: Report Title + Subtitle (dynamic height so portrait wrapped titles never overlap subtitle)
  const titleWidth = contentWidth * 0.62;
  const titleX = pageWidth - marginX - titleWidth;
  const titleFontSize = orientation === 'portrait' ? 12 : 13.5;
  const titleHeight = measureStyledHeight(doc, fonts, spec.meta.title, titleWidth, titleFontSize, true);
  drawStyledText(doc, fonts, spec.meta.title, titleX, y, {
    bold: true,
    fontSize: titleFontSize,
    color: SF_PALETTE.ink,
    align: 'right',
    width: titleWidth,
  });
  let subtitleHeight = 0;
  if (spec.meta.subtitle) {
    subtitleHeight = measureStyledHeight(doc, fonts, spec.meta.subtitle, titleWidth, 8.2, false);
    drawStyledText(doc, fonts, spec.meta.subtitle, titleX, y + titleHeight + 2, {
      fontSize: 8.2,
      color: SF_PALETTE.muted,
      align: 'right',
      width: titleWidth,
    });
  }

  y += Math.max(35, Math.ceil(titleHeight + subtitleHeight + 8));
  doc.save().moveTo(marginX, y).lineTo(pageWidth - marginX, y).lineWidth(1.5).strokeColor(SF_PALETTE.royalBlue).stroke().restore();
  y += 8;

  // --- 2. Report Metadata Card (dynamic row heights so long names never overlap) ---
  const loc = spec.meta.locale ?? 'en';
  const metaLabels =
    loc === 'ta'
      ? { org: 'நிறுவனம்', fac: 'தொழிற்சாலை / தொகுப்பு', prep: 'தயாரிக்கப்பட்டது', period: 'அறிக்கை காலம்', gen: 'உருவாக்கப்பட்டது', tot: 'மொத்த பதிவுகள்' }
      : loc === 'hi'
        ? { org: 'संगठन', fac: 'फ़ैक्टरी / पोर्टफोलियो', prep: 'तैयार किया गया', period: 'रिपोर्टिंग अवधि', gen: 'निर्मित', tot: 'कुल रिकॉर्ड' }
        : { org: 'ORGANIZATION', fac: 'FACTORY / PORTFOLIO', prep: 'PREPARED FOR', period: 'REPORTING PERIOD', gen: 'GENERATED', tot: 'TOTAL RECORDS' };
  const formattedGenerated = formatReportTimestamp(spec.meta.generatedAt, spec.meta.timezone);
  const metaRows: Array<[string, string, string, string]> = [
    [metaLabels.org, spec.meta.organizationName, metaLabels.fac, spec.meta.factoryScope],
    [
      metaLabels.prep,
      `${spec.meta.employeeName} (${spec.meta.employeeId}) • ${spec.meta.roleLabel}`,
      metaLabels.period,
      spec.meta.reportingPeriod,
    ],
    [metaLabels.gen, formattedGenerated, metaLabels.tot, formatNumber(spec.meta.totalRecords)],
  ];

  const col1LabelX = marginX + 10;
  const col1ValX = marginX + (orientation === 'portrait' ? 80 : 95);
  const col2LabelX = marginX + contentWidth * 0.52;
  const col2ValX = col2LabelX + (orientation === 'portrait' ? 96 : 112);
  const valWidth1 = col2LabelX - col1ValX - 10;
  const valWidth2 = pageWidth - marginX - 10 - col2ValX;

  const rowHeights = metaRows.map((row, idx) => {
    const h1 = measureStyledHeight(doc, fonts, row[1], valWidth1, 8.0, idx === 0);
    const h2 = measureStyledHeight(doc, fonts, row[3], valWidth2, 8.0, idx === 2);
    return Math.max(15, Math.ceil(Math.max(h1, h2) + 4));
  });
  const metaBoxHeight = 14 + rowHeights.reduce((a, b) => a + b, 0);
  doc.save().roundedRect(marginX, y, contentWidth, metaBoxHeight, 4).fillAndStroke(SF_PALETTE.surface, SF_PALETTE.border).restore();

  let metaY = y + 8;
  metaRows.forEach((row, idx) => {
    drawStyledText(doc, fonts, row[0], col1LabelX, metaY + 0.5, { bold: true, fontSize: 6.8, color: SF_PALETTE.silver, width: col1ValX - col1LabelX - 4 });
    drawStyledText(doc, fonts, row[1], col1ValX, metaY, { bold: idx === 0, fontSize: 8.0, color: SF_PALETTE.ink, width: valWidth1 });
    drawStyledText(doc, fonts, row[2], col2LabelX, metaY + 0.5, { bold: true, fontSize: 6.8, color: SF_PALETTE.silver, width: col2ValX - col2LabelX - 4 });
    drawStyledText(doc, fonts, row[3], col2ValX, metaY, { bold: idx === 2, fontSize: 8.0, color: SF_PALETTE.ink, width: valWidth2 });
    metaY += rowHeights[idx];
  });

  y += metaBoxHeight + 12;

  // --- 3. Executive KPI Cards ---
  if (spec.kpis && spec.kpis.length > 0) {
    const maxPerRow = orientation === 'landscape' ? 5 : spec.kpis.length <= 4 ? spec.kpis.length : 3;
    const gap = 8;
    for (let start = 0; start < spec.kpis.length; start += maxPerRow) {
      const slice = spec.kpis.slice(start, start + maxPerRow);
      const cols = Math.min(maxPerRow, slice.length);
      const cardW = (contentWidth - gap * (maxPerRow - 1)) / maxPerRow;
      const cardH = 44;
      ensureSpace(cardH + 8);

      slice.forEach((kpi, idx) => {
        const cx = marginX + idx * (cardW + gap);
        const accent =
          kpi.tone === 'green'
            ? SF_PALETTE.green
            : kpi.tone === 'amber'
            ? SF_PALETTE.amber
            : kpi.tone === 'red'
            ? SF_PALETTE.signalRed
            : kpi.tone === 'neutral'
            ? SF_PALETTE.softGrey
            : SF_PALETTE.royalBlue;

        doc.save().roundedRect(cx, y, cardW, cardH, 3).fillAndStroke(SF_PALETTE.white, SF_PALETTE.border).restore();
        doc.save().rect(cx, y, cardW, 2.5).fill(accent).restore();

        drawStyledText(doc, fonts, kpi.label.toUpperCase(), cx + 8, y + 6, {
          bold: true,
          fontSize: 6.8,
          color: SF_PALETTE.muted,
          width: cardW - 16,
          ellipsis: true,
        });
        drawStyledText(doc, fonts, kpi.value, cx + 8, y + 17, {
          bold: true,
          fontSize: 12,
          color: SF_PALETTE.ink,
          width: cardW - 16,
          ellipsis: true,
        });
        if (kpi.sublabel) {
          drawStyledText(doc, fonts, kpi.sublabel, cx + 8, y + 32, {
            fontSize: 6.8,
            color: SF_PALETTE.silver,
            width: cardW - 16,
            ellipsis: true,
          });
        }
      });

      y += cardH + (start + cols < spec.kpis.length ? 8 : 12);
    }
  }

  // --- 4. Data Visualizations ---
  if (spec.charts && spec.charts.length > 0) {
    const drawChartCard = (
      chart: NonNullable<EnterprisePdfReportSpec['charts']>[number],
      cardX: number,
      cardY: number,
      cardW: number,
    ): number => {
      if (chart.kind === 'bar') {
        const items = chart.items.slice(0, 6);
        const cardH = 38 + Math.max(1, items.length) * 18;
        doc.save().roundedRect(cardX, cardY, cardW, cardH, 4).fillAndStroke(SF_PALETTE.white, SF_PALETTE.border).restore();
        drawStyledText(doc, fonts, chart.title, cardX + 10, cardY + 8, { bold: true, fontSize: 9.2, color: SF_PALETTE.navy, width: cardW - 20 });
        if (chart.subtitle) {
          drawStyledText(doc, fonts, chart.subtitle, cardX + 10, cardY + 20, { fontSize: 7.2, color: SF_PALETTE.muted, width: cardW - 20 });
        }
        const maxVal = Math.max(1, ...items.map((i) => i.value));
        const labelW = Math.min(115, cardW * 0.32);
        const valW = Math.min(72, cardW * 0.22);
        const barAreaX = cardX + 10 + labelW + 6;
        const barAreaW = Math.max(40, cardW - 20 - labelW - valW - 12);

        items.forEach((item, idx) => {
          const ry = cardY + 34 + idx * 18;
          drawStyledText(doc, fonts, item.label, cardX + 10, ry + 1, {
            fontSize: 7.8,
            color: SF_PALETTE.ink,
            width: labelW,
            ellipsis: true,
          });
          doc.save().roundedRect(barAreaX, ry + 2, barAreaW, 8, 2).fill(SF_PALETTE.greyBg).restore();
          const fillW = item.value > 0 ? Math.max(3, (item.value / maxVal) * barAreaW) : 0;
          if (fillW > 0) {
            doc.save().roundedRect(barAreaX, ry + 2, fillW, 8, 2).fill(item.color ?? SF_PALETTE.royalBlue).restore();
          }
          const valText = item.formattedValue ?? formatQty(item.value, item.unit ?? 'pcs');
          drawStyledText(doc, fonts, valText, barAreaX + barAreaW + 6, ry + 1, {
            bold: true,
            fontSize: 7.6,
            color: SF_PALETTE.ink,
            align: 'right',
            width: valW,
          });
        });
        return cardH;
      }

      // Stacked bar
      const total = chart.segments.reduce((sum, s) => sum + Math.max(0, s.value), 0);
      const cardH = 74;
      doc.save().roundedRect(cardX, cardY, cardW, cardH, 4).fillAndStroke(SF_PALETTE.white, SF_PALETTE.border).restore();
      drawStyledText(doc, fonts, chart.title, cardX + 10, cardY + 8, { bold: true, fontSize: 9.2, color: SF_PALETTE.navy, width: cardW - 20 });
      if (chart.subtitle) {
        drawStyledText(doc, fonts, chart.subtitle, cardX + 10, cardY + 20, { fontSize: 7.2, color: SF_PALETTE.muted, width: cardW - 20 });
      }
      const barX = cardX + 10;
      const barY = cardY + 34;
      const barW = cardW - 20;
      doc.save().roundedRect(barX, barY, barW, 12, 2).fill(SF_PALETTE.greyBg).restore();
      if (total > 0) {
        let curX = barX;
        chart.segments.forEach((seg) => {
          if (seg.value <= 0) return;
          const segW = (seg.value / total) * barW;
          doc.save().rect(curX, barY, segW, 12).fill(seg.color).restore();
          curX += segW;
        });
      }
      // Legend
      let legX = barX;
      const legY = barY + 18;
      chart.segments.forEach((seg) => {
        const pct = total > 0 ? ((seg.value / total) * 100).toFixed(1) : '0.0';
        const label = `${seg.label}: ${formatNumber(seg.value)} (${pct}%)`;
        const segSlotW = Math.min(130, barW / Math.max(1, chart.segments.length));
        doc.save().rect(legX, legY + 2, 7, 7).fill(seg.color).restore();
        drawStyledText(doc, fonts, label, legX + 10, legY, {
          fontSize: 7.2,
          color: SF_PALETTE.muted,
          width: segSlotW - 12,
          ellipsis: true,
        });
        legX += segSlotW;
      });
      return cardH;
    };

    if (orientation === 'landscape' && spec.charts.length >= 2) {
      for (let i = 0; i < spec.charts.length; i += 2) {
        const left = spec.charts[i];
        const right = spec.charts[i + 1];
        const estHeight = 155;
        ensureSpace(estHeight);
        if (right) {
          const halfW = (contentWidth - 10) / 2;
          const h1 = drawChartCard(left, marginX, y, halfW);
          const h2 = drawChartCard(right, marginX + halfW + 10, y, halfW);
          y += Math.max(h1, h2) + 12;
        } else {
          const h1 = drawChartCard(left, marginX, y, contentWidth);
          y += h1 + 12;
        }
      }
    } else {
      for (const chart of spec.charts) {
        ensureSpace(155);
        const h = drawChartCard(chart, marginX, y, contentWidth);
        y += h + 10;
      }
    }
  }

  // --- 5. Section + Table Helper ---
  const renderTableSection = (section: NonNullable<EnterprisePdfReportSpec['table']>) => {
    const headingHeight = section.sectionSubtitle ? 30 : 22;
    const headerRowHeight = 24;
    ensureSpace(headingHeight + headerRowHeight + 36);

    // Section Heading
    doc.save().rect(marginX, y + 1, 3, 13).fill(SF_PALETTE.royalBlue).restore();
    drawStyledText(doc, fonts, section.sectionTitle, marginX + 8, y, {
      bold: true,
      fontSize: 10.5,
      color: SF_PALETTE.navy,
      width: contentWidth - 10,
    });
    if (section.sectionSubtitle) {
      drawStyledText(doc, fonts, section.sectionSubtitle, marginX + 8, y + 13, {
        fontSize: 7.8,
        color: SF_PALETTE.muted,
        width: contentWidth - 10,
      });
    }
    y += headingHeight;

    if (section.rows.length === 0) {
      const emptyH = 44;
      ensureSpace(emptyH + 6);
      doc.save().roundedRect(marginX, y, contentWidth, emptyH, 4).fillAndStroke(SF_PALETTE.surface, SF_PALETTE.border).restore();
      drawStyledText(
        doc,
        fonts,
        section.emptyMessage ?? 'No records found for the selected factory or reporting filters.',
        marginX + 14,
        y + 15,
        { fontSize: 9, color: SF_PALETTE.muted, width: contentWidth - 28, align: 'center' },
      );
      y += emptyH + 12;
      return;
    }

    const totalRatio = section.columns.reduce((sum, c) => sum + c.widthRatio, 0) || 1;
    const colWidths = section.columns.map((c) => (c.widthRatio / totalRatio) * contentWidth);

    const drawTableHeader = () => {
      doc.save().rect(marginX, y, contentWidth, headerRowHeight).fill(SF_PALETTE.royalBlue).restore();
      let cx = marginX;
      section.columns.forEach((col, idx) => {
        const cw = colWidths[idx];
        drawStyledText(doc, fonts, col.header, cx + 5, y + 7, {
          bold: true,
          fontSize: 7.6,
          color: SF_PALETTE.white,
          align: col.align ?? 'left',
          width: cw - 10,
          ellipsis: true,
        });
        cx += cw;
      });
      y += headerRowHeight;
    };

    const drawDataRow = (row: PdfTableRow, rowIdx: number, isTotal = false) => {
      const fontSize = isTotal ? 8.0 : 7.8;
      let maxCellH = 12;
      section.columns.forEach((col, idx) => {
        const raw = row[col.key];
        const text = raw === null || raw === undefined || raw === '' ? '-' : String(raw);
        const h = measureStyledHeight(doc, fonts, text, colWidths[idx] - 10, fontSize, isTotal || Boolean(col.bold));
        if (h > maxCellH) maxCellH = h;
      });
      const rowH = Math.max(20, Math.ceil(maxCellH + 9));

      if (y + rowH > maxContentY) {
        doc.addPage();
        y = continuationTop;
        drawTableHeader();
      }

      if (isTotal) {
        doc.save().rect(marginX, y, contentWidth, rowH).fill('#EDF2FA').restore();
        doc.save().moveTo(marginX, y).lineTo(marginX + contentWidth, y).lineWidth(1.2).strokeColor(SF_PALETTE.royalBlue).stroke().restore();
      } else if (rowIdx % 2 === 1) {
        doc.save().rect(marginX, y, contentWidth, rowH).fill(SF_PALETTE.zebra).restore();
      } else {
        doc.save().rect(marginX, y, contentWidth, rowH).fill(SF_PALETTE.white).restore();
      }

      let cx = marginX;
      section.columns.forEach((col, idx) => {
        const cw = colWidths[idx];
        const raw = row[col.key];
        const text = raw === null || raw === undefined || raw === '' ? '-' : String(raw);

        if (col.isStatus && !isTotal) {
          const vis = getStatusVisual(text);
          const pillW = Math.min(cw - 8, Math.max(44, vis.label.length * 4.8 + 12));
          const pillX = col.align === 'right' ? cx + cw - pillW - 4 : cx + 4;
          const pillY = y + 4.5;
          doc.save().roundedRect(pillX, pillY, pillW, 12.5, 2.5).fill(vis.bg).restore();
          drawStyledText(doc, fonts, vis.label, pillX + 3, pillY + 2, {
            bold: true,
            fontSize: 6.9,
            color: vis.fg,
            align: 'center',
            width: pillW - 6,
            ellipsis: true,
          });
        } else {
          drawStyledText(doc, fonts, text, cx + 5, y + 5, {
            bold: isTotal || Boolean(col.bold),
            fontSize,
            color: isTotal ? SF_PALETTE.navy : SF_PALETTE.ink,
            align: col.align ?? 'left',
            width: cw - 10,
          });
        }
        cx += cw;
      });

      doc.save().moveTo(marginX, y + rowH).lineTo(marginX + contentWidth, y + rowH).lineWidth(0.5).strokeColor(SF_PALETTE.border).stroke().restore();
      y += rowH;
    };

    drawTableHeader();
    section.rows.forEach((row, idx) => drawDataRow(row, idx, false));
    if (section.totalsRow) {
      drawDataRow(section.totalsRow, section.rows.length, true);
    }
    y += 12;
  };

  if (spec.table) {
    renderTableSection(spec.table);
  }
  if (spec.extraSections) {
    for (const sec of spec.extraSections) {
      renderTableSection(sec);
    }
  }

  // --- 6. Stamp Compact Continuation Header & Page X of Y Footer on Every Page ---
  const range = doc.bufferedPageRange();
  const totalPages = range.count;
  for (let i = 0; i < totalPages; i += 1) {
    doc.switchToPage(range.start + i);
    // Prevent PDFKit auto-pagination when stamping headers/footers near page edges
    doc.page.margins.top = 0;
    doc.page.margins.bottom = 0;

    if (i > 0) {
      drawStyledText(doc, fonts, 'StitchFlow Production Intelligence', marginX, 16, {
        bold: true,
        fontSize: 8.2,
        color: SF_PALETTE.navy,
        width: contentWidth * 0.45,
        lineBreak: false,
      });
      const rawContRight = `${spec.meta.title}  •  ${spec.meta.employeeName} (${spec.meta.employeeId})`;
      const contRight = rawContRight.length > 76 ? `${rawContRight.slice(0, 73)}...` : rawContRight;
      drawStyledText(
        doc,
        fonts,
        contRight,
        marginX + contentWidth * 0.35,
        16,
        {
          fontSize: 8,
          color: SF_PALETTE.muted,
          align: 'right',
          width: contentWidth * 0.65,
          ellipsis: true,
          lineBreak: false,
        },
      );
      doc.save().moveTo(marginX, 32).lineTo(pageWidth - marginX, 32).lineWidth(0.8).strokeColor(SF_PALETTE.softGrey).stroke().restore();
    }

    const footerLineY = pageHeight - 30;
    doc.save().moveTo(marginX, footerLineY).lineTo(pageWidth - marginX, footerLineY).lineWidth(0.6).strokeColor(SF_PALETTE.softGrey).stroke().restore();

    const footerConf =
      loc === 'ta'
        ? 'ரகசியம் — STITCHFLOW நிறுவன அறிக்கை'
        : loc === 'hi'
          ? 'गोपनीय — STITCHFLOW एंटरप्राइज़ रिपोर्ट'
          : 'CONFIDENTIAL — STITCHFLOW ENTERPRISE REPORT';
    const footerGen =
      loc === 'ta'
        ? `உருவாக்கப்பட்டது: ${formattedGenerated}`
        : loc === 'hi'
          ? `निर्मित: ${formattedGenerated}`
          : `Generated: ${formattedGenerated}`;
    const footerPage =
      loc === 'ta'
        ? `பக்கம் ${i + 1} / ${totalPages}`
        : loc === 'hi'
          ? `पृष्ठ ${i + 1} / ${totalPages}`
          : `Page ${i + 1} of ${totalPages}`;

    drawStyledText(doc, fonts, footerConf, marginX, footerLineY + 6, {
      bold: true,
      fontSize: 7,
      color: SF_PALETTE.silver,
      width: contentWidth * 0.42,
      lineBreak: false,
    });
    drawStyledText(doc, fonts, footerGen, marginX + contentWidth * 0.35, footerLineY + 6, {
      fontSize: 7,
      color: SF_PALETTE.muted,
      align: 'center',
      width: contentWidth * 0.35,
      lineBreak: false,
    });
    drawStyledText(doc, fonts, footerPage, marginX + contentWidth * 0.72, footerLineY + 6, {
      bold: true,
      fontSize: 7.5,
      color: SF_PALETTE.navy,
      align: 'right',
      width: contentWidth * 0.28,
      lineBreak: false,
    });
  }

  doc.end();
  return pdfBufferPromise;
}
