function normalizePdfAscii(text: string): string {
  return text
    .replace(/[—–]/g, '-')
    .replace(/₹/g, 'INR ')
    .replace(/€/g, 'EUR ')
    .replace(/£/g, 'GBP ')
    .replace(/[^\x20-\x7E]/g, ' ');
}

function escapePdfText(text: string): string {
  return normalizePdfAscii(text)
    .replace(/\\/g, '\\\\')
    .replace(/\(/g, '\\(')
    .replace(/\)/g, '\\)');
}

function stripIllegalXmlControlChars(value: string): string {
  return value.replace(/[\x00-\x08\x0B\x0C\x0E-\x1F\x7F]/g, '');
}

function sanitizeSheetName(name: string): string {
  const cleaned = stripIllegalXmlControlChars(name).replace(/[\\/?*[\]:]/g, ' ').trim();
  return (cleaned || 'Report').slice(0, 31);
}

function wrapPdfLine(line: string, maxChars = 94): string[] {
  const normalized = normalizePdfAscii(line);
  if (normalized.length <= maxChars) return [normalized];
  const out: string[] = [];
  let remaining = normalized;
  while (remaining.length > maxChars) {
    let cut = remaining.lastIndexOf(' ', maxChars);
    if (cut <= 20) cut = maxChars;
    out.push(remaining.slice(0, cut));
    remaining = remaining.slice(cut).trimStart();
  }
  if (remaining.length > 0) out.push(remaining);
  return out;
}

function escapeXml(value: string): string {
  return stripIllegalXmlControlChars(value)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}

/**
 * Builds a valid multi-page PDF 1.4 binary buffer with Helvetica typography and wrapping.
 */
export function buildPdfBuffer(title: string, lines: string[]): Buffer {
  const wrappedBody = lines.flatMap((l) => wrapPdfLine(String(l ?? '')));
  const linesPerPage = 46;
  const pages: string[][] = [];
  for (let i = 0; i < Math.max(1, wrappedBody.length); i += linesPerPage) {
    const chunk = wrappedBody.slice(i, i + linesPerPage);
    const heading = pages.length === 0 ? title : `${title} (cont. ${pages.length + 1})`;
    pages.push([heading, '', ...chunk]);
  }

  // Object allocation: 1=Catalog, 2=Pages, 3=Font, then per-page [pageObj, contentObj]
  const fontObjId = 3;
  const pageObjIds: number[] = [];
  const dynamicObjs: Array<{ id: number; body: string }> = [];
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

    dynamicObjs.push({
      id: pageId,
      body: `${pageId} 0 obj\n<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F1 ${fontObjId} 0 R >> >> /Contents ${contentId} 0 R >>\nendobj\n`,
    });
    dynamicObjs.push({
      id: contentId,
      body: `${contentId} 0 obj\n<< /Length ${Buffer.byteLength(stream, 'utf8')} >>\nstream\n${stream}\nendstream\nendobj\n`,
    });
  }

  const objects: string[] = [
    '1 0 obj\n<< /Type /Catalog /Pages 2 0 R >>\nendobj\n',
    `2 0 obj\n<< /Type /Pages /Kids [${pageObjIds.map((id) => `${id} 0 R`).join(' ')}] /Count ${pageObjIds.length} >>\nendobj\n`,
    '3 0 obj\n<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>\nendobj\n',
    ...dynamicObjs.sort((a, b) => a.id - b.id).map((o) => o.body),
  ];

  let body = '%PDF-1.4\n';
  const offsets: number[] = [0];
  for (const obj of objects) {
    offsets.push(Buffer.byteLength(body, 'utf8'));
    body += obj;
  }

  const xrefOffset = Buffer.byteLength(body, 'utf8');
  let xref = `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n`;
  for (let i = 1; i <= objects.length; i += 1) {
    xref += `${String(offsets[i]).padStart(10, '0')} 00000 n \n`;
  }

  const trailer = `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${xrefOffset}\n%%EOF\n`;
  return Buffer.from(body + xref + trailer, 'utf8');
}

/**
 * Builds an Excel-compatible SpreadsheetML 2003 XML workbook.
 */
export function buildExcelXml(
  sheetName: string,
  headers: string[],
  rows: Array<Array<string | number>>,
): string {
  const safeSheet = escapeXml(sanitizeSheetName(sheetName));
  const renderRow = (cells: Array<string | number>) =>
    `<Row>${cells
      .map((cell) => {
        const isNum = typeof cell === 'number' && Number.isFinite(cell);
        const rawStr = cell === null || cell === undefined ? '' : String(cell);
        const safeStr = !isNum && /^(?:\s*[=+\-@]|[\t\r\n])/.test(rawStr) ? `'${rawStr}` : rawStr;
        return `<Cell><Data ss:Type="${isNum ? 'Number' : 'String'}">${escapeXml(safeStr)}</Data></Cell>`;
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
