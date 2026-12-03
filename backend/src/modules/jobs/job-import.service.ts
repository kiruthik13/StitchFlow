import {
  BadRequestException,
  Body,
  ConflictException,
  Controller,
  ForbiddenException,
  Get,
  Injectable,
  Post,
  Query,
} from '@nestjs/common';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import { IsArray, IsOptional, IsString, IsUUID, MaxLength, ValidateNested, ArrayMaxSize } from 'class-validator';
import { Type } from 'class-transformer';
import { CurrentUser, RequirePermissions } from '../../common/decorators/auth.decorators';
import { AuthenticatedUser } from '../../common/types/auth-user.type';
import { parseXlsxBuffer } from '../../common/utilities/xlsx-builder';
import { DatabaseService } from '../../database/database.service';
import { AuditService } from '../audit/audit.service';
import { factoryScope, jobScopeParams } from './jobs.service';

export interface ParsedImportRow {
  rowNumber: number;
  jobCode: string;
  buyerCode: string;
  styleCode: string;
  lineCode: string;
  orderQuantity: number;
  targetDate: string;
  sizes: string[];
  colors: string[];
}

export interface ValidatedImportRow {
  rowNumber: number;
  valid: boolean;
  errors: string[];
  data: ParsedImportRow;
}

const FORMULA_PREFIX_RE = /^[=+\-@\t\r]/;
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

export function sanitizeCsvCell(raw: string): string {
  const trimmed = raw.trim();
  if (FORMULA_PREFIX_RE.test(trimmed)) {
    throw new BadRequestException(`Unsafe formula prefix detected in cell "${trimmed.slice(0, 12)}"`);
  }
  return trimmed;
}

function splitCsvLine(line: string): string[] {
  const fields: string[] = [];
  let current = '';
  let inQuotes = false;
  for (let i = 0; i < line.length; i += 1) {
    const ch = line[i];
    if (ch === '"') {
      if (inQuotes && line[i + 1] === '"') {
        current += '"';
        i += 1;
      } else {
        inQuotes = !inQuotes;
      }
    } else if (ch === ',' && !inQuotes) {
      fields.push(current);
      current = '';
    } else {
      current += ch;
    }
  }
  fields.push(current);
  return fields;
}

function isValidCalendarDateIso(dateStr: string): boolean {
  if (!DATE_RE.test(dateStr)) return false;
  const [y, m, d] = dateStr.split('-').map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d));
  return dt.getUTCFullYear() === y && dt.getUTCMonth() === m - 1 && dt.getUTCDate() === d;
}

export function parseImportCsv(csvText: string): ParsedImportRow[] {
  const lines = csvText
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter((l) => l.length > 0);
  if (lines.length < 2) {
    throw new BadRequestException('Import file must contain a header row and at least one data row');
  }
  if (lines.length - 1 > 200) {
    throw new BadRequestException('Import exceeds maximum limit of 200 rows per batch');
  }

  const headers = splitCsvLine(lines[0]).map((h) => h.trim().toLowerCase());
  const required = ['jobcode', 'buyercode', 'stylecode', 'linecode', 'orderquantity', 'targetdate', 'sizes', 'colors'];
  for (const col of required) {
    if (!headers.includes(col)) {
      throw new BadRequestException(`Missing required column: ${col}`);
    }
  }
  const idx = Object.fromEntries(required.map((c) => [c, headers.indexOf(c)]));

  return lines.slice(1).map((line, i) => {
    const cols = splitCsvLine(line).map((c) => sanitizeCsvCell(c));
    return {
      rowNumber: i + 2,
      jobCode: (cols[idx.jobcode] ?? '').toUpperCase(),
      buyerCode: (cols[idx.buyercode] ?? '').toUpperCase(),
      styleCode: (cols[idx.stylecode] ?? '').toUpperCase(),
      lineCode: (cols[idx.linecode] ?? '').toUpperCase(),
      orderQuantity: Number(cols[idx.orderquantity] ?? 0),
      targetDate: cols[idx.targetdate] ?? '',
      sizes: Array.from(new Set((cols[idx.sizes] ?? '').split('|').map((s) => s.trim()).filter(Boolean))),
      colors: Array.from(new Set((cols[idx.colors] ?? '').split('|').map((c) => c.trim()).filter(Boolean))),
    };
  });
}

export class ImportCsvInput {
  @IsUUID() factoryId!: string;
  @IsString() @MaxLength(200000) csvText!: string;
}

export class ImportXlsxInput {
  @IsUUID() factoryId!: string;
  @IsString() @MaxLength(1400000) xlsxBase64!: string;
}

function mapTabularRows(headersRaw: string[], dataRows: string[][]): ParsedImportRow[] {
  if (dataRows.length === 0) {
    throw new BadRequestException('Import file must contain a header row and at least one data row');
  }
  if (dataRows.length > 200) {
    throw new BadRequestException('Import exceeds maximum limit of 200 rows per batch');
  }
  const headers = headersRaw.map((h) => h.trim().toLowerCase());
  const required = ['jobcode', 'buyercode', 'stylecode', 'linecode', 'orderquantity', 'targetdate', 'sizes', 'colors'];
  for (const col of required) {
    if (!headers.includes(col)) {
      throw new BadRequestException(`Missing required column: ${col}`);
    }
  }
  const idx = Object.fromEntries(required.map((c) => [c, headers.indexOf(c)]));
  return dataRows.map((rawCols, i) => {
    const cols = rawCols.map((c) => sanitizeCsvCell(String(c ?? '')));
    return {
      rowNumber: i + 2,
      jobCode: (cols[idx.jobcode] ?? '').toUpperCase(),
      buyerCode: (cols[idx.buyercode] ?? '').toUpperCase(),
      styleCode: (cols[idx.stylecode] ?? '').toUpperCase(),
      lineCode: (cols[idx.linecode] ?? '').toUpperCase(),
      orderQuantity: Number(cols[idx.orderquantity] ?? 0),
      targetDate: cols[idx.targetdate] ?? '',
      sizes: Array.from(new Set((cols[idx.sizes] ?? '').split('|').map((s) => s.trim()).filter(Boolean))),
      colors: Array.from(new Set((cols[idx.colors] ?? '').split('|').map((c) => c.trim()).filter(Boolean))),
    };
  });
}

export function parseImportXlsx(xlsxBase64: string): ParsedImportRow[] {
  const buf = Buffer.from(xlsxBase64.replace(/^data:[^;]+;base64,/, '').trim(), 'base64');
  let sheetRows: string[][];
  try {
    sheetRows = parseXlsxBuffer(buf);
  } catch (err) {
    throw new BadRequestException(err instanceof Error ? err.message : 'Invalid XLSX workbook');
  }
  if (sheetRows.length < 2) {
    throw new BadRequestException('XLSX workbook must contain a header row and at least one data row');
  }
  return mapTabularRows(sheetRows[0], sheetRows.slice(1));
}

@Injectable()
export class JobImportService {
  constructor(private readonly db: DatabaseService, private readonly audit: AuditService) {}

  getTemplate() {
    return {
      filename: 'stitchflow-jobs-import-template.csv',
      headers: ['jobCode', 'buyerCode', 'styleCode', 'lineCode', 'orderQuantity', 'targetDate', 'sizes', 'colors'],
      csv: 'jobCode,buyerCode,styleCode,lineCode,orderQuantity,targetDate,sizes,colors\nJOB-2001,BUY-01,STY-01,LINE-1,100,2026-12-15,S|M|L,Navy|White',
    };
  }

  async preview(user: AuthenticatedUser, input: ImportCsvInput) {
    if (!['md', 'factory-manager'].includes(user.role)) {
      throw new ForbiddenException('Only MD or Factory Manager can import work orders');
    }
    const parsed = parseImportCsv(input.csvText);
    return this.validateParsedRows(user, input.factoryId, parsed);
  }

  async previewXlsx(user: AuthenticatedUser, input: ImportXlsxInput) {
    if (!['md', 'factory-manager'].includes(user.role)) {
      throw new ForbiddenException('Only MD or Factory Manager can import work orders');
    }
    const parsed = parseImportXlsx(input.xlsxBase64);
    return this.validateParsedRows(user, input.factoryId, parsed);
  }

  private async validateParsedRows(user: AuthenticatedUser, factoryId: string, parsed: ParsedImportRow[]) {
    const { rows: [scopeOk] } = await this.db.query<{ id: string }>(
      `SELECT f.id FROM public.factories f WHERE ${factoryScope} AND f.id = $4`,
      [...jobScopeParams(user), factoryId],
    );
    if (!scopeOk) throw new ForbiddenException('Factory is outside your authorized scope');

    const [buyers, styles, lines, existingJobs] = await Promise.all([
      this.db.query<{ id: string; code: string }>('SELECT id, UPPER(code) AS code FROM public.buyers WHERE factory_id = $1 AND is_active = true', [factoryId]),
      this.db.query<{ id: string; code: string }>('SELECT id, UPPER(code) AS code FROM public.garment_styles WHERE factory_id = $1 AND is_active = true', [factoryId]),
      this.db.query<{ id: string; code: string }>('SELECT id, UPPER(code) AS code FROM public.production_lines WHERE factory_id = $1 AND is_active = true', [factoryId]),
      this.db.query<{ code: string }>('SELECT UPPER(job_code) AS code FROM public.jobs WHERE factory_id = $1', [factoryId]),
    ]);

    const buyerSet = new Set(buyers.rows.map((r) => r.code));
    const styleSet = new Set(styles.rows.map((r) => r.code));
    const lineSet = new Set(lines.rows.map((r) => r.code));
    const existingSet = new Set(existingJobs.rows.map((r) => r.code));
    const seenInFile = new Set<string>();

    const todayIso = new Date().toISOString().slice(0, 10);
    const results: ValidatedImportRow[] = parsed.map((row) => {
      const errors: string[] = [];
      if (!row.jobCode || row.jobCode.length < 3 || row.jobCode.length > 48) errors.push('Invalid jobCode (3..48 chars required)');
      if (seenInFile.has(row.jobCode)) errors.push('Duplicate jobCode in import file');
      if (existingSet.has(row.jobCode)) errors.push('jobCode already exists in database');
      seenInFile.add(row.jobCode);
      if (!buyerSet.has(row.buyerCode)) errors.push(`Unknown buyerCode: ${row.buyerCode}`);
      if (!styleSet.has(row.styleCode)) errors.push(`Unknown styleCode: ${row.styleCode}`);
      if (!lineSet.has(row.lineCode)) errors.push(`Unknown lineCode: ${row.lineCode} in factory`);
      if (!Number.isInteger(row.orderQuantity) || row.orderQuantity <= 0 || row.orderQuantity > 100000000) {
        errors.push('orderQuantity must be an integer between 1 and 100000000');
      }
      if (!isValidCalendarDateIso(row.targetDate)) errors.push('targetDate must be a valid calendar date (YYYY-MM-DD)');
      else if (row.targetDate < todayIso) errors.push('targetDate cannot precede start date (today)');
      if (row.sizes.length === 0 || row.sizes.length > 40) errors.push('Provide between 1 and 40 unique sizes');
      if (row.colors.length === 0 || row.colors.length > 40) errors.push('Provide between 1 and 40 unique colors');
      return { rowNumber: row.rowNumber, valid: errors.length === 0, errors, data: row };
    });

    return {
      totalRows: results.length,
      validCount: results.filter((r) => r.valid).length,
      invalidCount: results.filter((r) => !r.valid).length,
      rows: results,
    };
  }

  async commit(user: AuthenticatedUser, input: ImportCsvInput) {
    const preview = await this.preview(user, input);
    return this.commitValidated(user, input.factoryId, preview, 'csv');
  }

  async commitXlsx(user: AuthenticatedUser, input: ImportXlsxInput) {
    const preview = await this.previewXlsx(user, input);
    return this.commitValidated(user, input.factoryId, preview, 'xlsx');
  }

  private async commitValidated(
    user: AuthenticatedUser,
    factoryId: string,
    preview: { invalidCount: number; rows: ValidatedImportRow[] },
    sourceFormat: 'csv' | 'xlsx',
  ) {
    if (preview.invalidCount > 0) {
      throw new BadRequestException(`Cannot commit import with ${preview.invalidCount} invalid row(s)`);
    }
    return this.db.withTransaction(async (client) => {
      const { rowCount: scopedFactoryCount } = await client.query(
        `SELECT 1 FROM public.factories f WHERE ${factoryScope} AND f.id = $4 FOR SHARE OF f`,
        [...jobScopeParams(user), factoryId],
      );
      if (!scopedFactoryCount) {
        throw new ForbiddenException('Factory is outside your authorized scope');
      }
      const createdIds: string[] = [];
      for (const item of preview.rows) {
        const d = item.data;
        const { rows: [inserted] } = await client.query<{ id: string }>(
          `INSERT INTO public.jobs (factory_id, buyer_id, style_id, line_id, job_code, order_quantity, status, start_date, target_date, colors, sizes)
           SELECT $1, b.id, s.id, l.id, $2, $3, 'draft', CURRENT_DATE, $4::date, $5::text[], $6::text[]
           FROM public.production_lines l, public.buyers b, public.garment_styles s
           WHERE l.factory_id = $1 AND UPPER(l.code) = $7 AND l.is_active = true
             AND b.factory_id = $1 AND UPPER(b.code) = $8 AND b.is_active = true
             AND s.factory_id = $1 AND UPPER(s.code) = $9 AND s.is_active = true
           ON CONFLICT (factory_id, job_code) DO NOTHING
           RETURNING id`,
          [
            factoryId,
            d.jobCode,
            d.orderQuantity,
            d.targetDate,
            d.colors,
            d.sizes,
            d.lineCode,
            d.buyerCode,
            d.styleCode,
          ],
        );
        if (!inserted) {
          throw new ConflictException(`Job ${d.jobCode} could not be imported (duplicate or missing master)`);
        }
        createdIds.push(inserted.id);
      }

      await this.audit.record(
        {
          organizationId: user.organizationId,
          factoryId,
          actorId: user.id,
          actorEmployeeId: user.employeeId,
          actorName: user.name,
          actorRole: user.role,
          action: 'JOB_BULK_IMPORTED',
          entityType: 'job',
          entityId: createdIds[0] ?? null,
          newValues: { importedCount: createdIds.length, jobIds: createdIds, sourceFormat },
        },
        client,
      );

      return { importedCount: createdIds.length, jobIds: createdIds, sourceFormat };
    });
  }
}

@ApiTags('Jobs')
@ApiBearerAuth()
@Controller('jobs/import')
export class JobImportController {
  constructor(private readonly importer: JobImportService) {}

  @Get('template')
  @RequirePermissions('CAN_MANAGE_JOBS')
  template() {
    return this.importer.getTemplate();
  }

  @Post('preview')
  @RequirePermissions('CAN_MANAGE_JOBS')
  preview(@CurrentUser() user: AuthenticatedUser, @Body() body: ImportCsvInput) {
    return this.importer.preview(user, body);
  }

  @Post('commit')
  @RequirePermissions('CAN_MANAGE_JOBS')
  commit(@CurrentUser() user: AuthenticatedUser, @Body() body: ImportCsvInput) {
    return this.importer.commit(user, body);
  }

  @Post('preview-xlsx')
  @RequirePermissions('CAN_MANAGE_JOBS')
  previewXlsx(@CurrentUser() user: AuthenticatedUser, @Body() body: ImportXlsxInput) {
    return this.importer.previewXlsx(user, body);
  }

  @Post('commit-xlsx')
  @RequirePermissions('CAN_MANAGE_JOBS')
  commitXlsx(@CurrentUser() user: AuthenticatedUser, @Body() body: ImportXlsxInput) {
    return this.importer.commitXlsx(user, body);
  }
}
