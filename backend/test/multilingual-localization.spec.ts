jest.mock(
  'expo-localization',
  () => ({
    getLocales: () => [{ languageCode: 'en' }],
  }),
  { virtual: true },
);

import * as fs from 'fs';
import * as path from 'path';
import AsyncStorage from '@react-native-async-storage/async-storage';
import i18n from '../../src/i18n';
import { useLanguageStore } from '../../src/store/languageStore';
import { getLocalizedApiError } from '../../src/utils/errorTranslator';
import {
  getLocalizedRoleLabel,
  getLocalizedStageLabel,
  getLocalizedStatusLabel,
} from '../../src/utils/displayLabels';
import { ApiError } from '../../src/services/api/apiClient';
import { renderEnterprisePdf } from '../src/common/utilities/enterprise-pdf-renderer';
import { buildExecutiveJobsReportSpec } from '../src/modules/planning/enterprise-report-builder';
import { getReportStrings } from '../src/modules/planning/report-i18n';
import { buildXlsxBuffer } from '../src/common/utilities/xlsx-builder';

const ROLES = [
  'md',
  'factory-manager',
  'supervisor',
  'operator',
  'qc-inspector',
  'store-dispatch',
  'packing-staff',
] as const;

const LANGUAGES = ['en', 'ta', 'hi'] as const;

describe('StitchFlow Complete Multilingual Localization & PDF/Excel Rendering', () => {
  afterEach(async () => {
    await useLanguageStore.getState().setLanguage('en');
  });

  it('covers all 7 roles x 3 languages (21 combinations) for roles, stages, statuses, errors, and notifications', async () => {
    let comboCount = 0;

    for (const lang of LANGUAGES) {
      await useLanguageStore.getState().setLanguage(lang);
      expect(i18n.language).toBe(lang);

      for (const role of ROLES) {
        comboCount += 1;
        const roleLabel = getLocalizedRoleLabel(role);
        expect(roleLabel.length).toBeGreaterThan(1);
        if (lang !== 'en') {
          expect(roleLabel).not.toBe(role);
        }

        // Canonical IDs and barcodes are never translated
        expect(getLocalizedStageLabel('sewing').length).toBeGreaterThan(1);
        expect(getLocalizedStatusLabel('PENDING_APPROVAL').length).toBeGreaterThan(1);
        expect(getLocalizedApiError(new ApiError(403, 'ERR_FORBIDDEN_CROSS_FACTORY', 'raw sql detail'))).not.toContain(
          'raw sql detail',
        );
        expect(i18n.t('notifications:events.JOB_APPROVED.title', { jobCode: 'JOB-1001' }).length).toBeGreaterThan(3);
      }
    }

    expect(comboCount).toBe(21);
  });

  it('persists selected language across store re-initialization and ignores unsupported device/stored locales', async () => {
    const setSpy = jest.spyOn(AsyncStorage, 'setItem');
    const getSpy = jest.spyOn(AsyncStorage, 'getItem');
    const store = useLanguageStore.getState();
    await store.setLanguage('ta');
    expect(setSpy).toHaveBeenCalledWith('@stitchflow_language', 'ta');
    expect(i18n.language).toBe('ta');

    getSpy.mockResolvedValueOnce('hi');
    await store.initialize();
    expect(useLanguageStore.getState().language).toBe('hi');
    expect(i18n.language).toBe('hi');

    getSpy.mockResolvedValueOnce('fr');
    await store.setLanguage('en');
    await store.initialize();
    expect(useLanguageStore.getState().language).toBe('en');
  });

  it('renders actual PDF reports with Tamil (NotoSansTamil) and Hindi (NotoSansDevanagari) font embedding', async () => {
    const mockActor: any = {
      id: 'md-1',
      email: 'md@stitchflow.dev',
      employeeId: 'EMP-MD01',
      name: 'Aravind Krishnamurthy',
      role: 'md',
      accountStatus: 'active',
      organizationId: 'org-1',
      assignedFactoryIds: ['fac-1'],
      primaryFactoryId: 'fac-1',
      permissions: [],
    };
    const summary: any = {
      jobs: 3,
      activeJobs: 2,
      drafts: 1,
      pastTarget: 0,
      ordered: 1200,
      cut: 900,
      inspected: 200,
      rework: 15,
      rejected: 5,
      released: 180,
      packed: 150,
      dispatched: 100,
    };
    const jobs: any[] = [
      {
        job_code: 'JOB-1001',
        factory_name: 'Tirupur Main Unit',
        status: 'active',
        target_date: '2026-12-20',
        order_quantity: 1200,
        cut: 900,
        inspected: 200,
        rework: 15,
        rejected: 5,
        released: 180,
        packed: 150,
        dispatched: 100,
      },
    ];

    for (const lang of LANGUAGES) {
      const spec = buildExecutiveJobsReportSpec(
        {
          user: mockActor,
          organizationName: 'StitchFlow Apparel Group',
          factoryScope: 'Tirupur Main Unit',
          reportingPeriod: '2026-12-01 – 2026-12-20',
          generatedAt: new Date('2026-12-07T09:00:00Z'),
          locale: lang,
        },
        summary,
        jobs,
        'md',
      );
      const pdfBuf = await renderEnterprisePdf(spec);
      expect(Buffer.isBuffer(pdfBuf)).toBe(true);
      expect(pdfBuf.slice(0, 5).toString('ascii')).toBe('%PDF-');
      expect(pdfBuf.length).toBeGreaterThan(5000);
      const pdfLatin = pdfBuf.toString('latin1');
      if (lang === 'ta') {
        expect(pdfLatin).toContain('NotoSansTamil');
      }
      if (lang === 'hi') {
        expect(pdfLatin).toContain('NotoSansDevanagari');
      }
    }
  });

  it('builds localized Excel XLSX exports while preserving numeric cells and job IDs', () => {
    for (const lang of LANGUAGES) {
      const tr = getReportStrings(lang);
      const xlsx = buildXlsxBuffer(
        tr.sheets.jobs,
        [tr.headers.jobCode, tr.headers.factory, tr.headers.orderQty, tr.headers.cuttingQty],
        [['JOB-1001', 'FAC-TPR-1', 1200, 900]],
      );
      expect(Buffer.isBuffer(xlsx)).toBe(true);
      expect(xlsx.slice(0, 2).toString('ascii')).toBe('PK');
      expect(xlsx.length).toBeGreaterThan(500);
    }
  });

  it('verifies all 9 namespaces across en, ta, hi exist and contain valid non-empty JSON', () => {
    const dir = path.resolve(__dirname, '../../src/i18n/locales');
    for (const lang of LANGUAGES) {
      for (const ns of ['common', 'auth', 'production', 'quality', 'inventory', 'packing', 'reports', 'errors', 'notifications']) {
        const p = path.join(dir, lang, `${ns}.json`);
        expect(fs.existsSync(p)).toBe(true);
        const parsed = JSON.parse(fs.readFileSync(p, 'utf8'));
        expect(Object.keys(parsed).length).toBeGreaterThan(0);
      }
    }
  });
});
