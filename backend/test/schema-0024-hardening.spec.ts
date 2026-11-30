import { BadRequestException, ConflictException } from '@nestjs/common';
import {
  buildStyleImageObjectPath,
  STYLE_IMAGE_MAX_BYTES,
  validateStyleImageFile,
} from '../src/common/utilities/style-image.util';
import { Phase11OptimizationService } from '../src/modules/planning/phase11-optimization.service';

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
    expect(() => buildStyleImageObjectPath('../bad', '20000000-0000-4000-8000-000000000002', '30000000-0000-4000-8000-000000000003', 'png')).toThrow(
      BadRequestException,
    );
  });

  it('rejects duplicate bundleIds in mergeBundles and mid-route splitBundle', async () => {
    const query = jest.fn();
    const db = {
      query,
      withTransaction: async (fn: (c: { query: jest.Mock }) => unknown) => fn({ query }),
    } as any;
    const audit = { record: jest.fn() } as any;
    const p11 = new Phase11OptimizationService(db, audit);
    const user = {
      id: '30000000-0000-4000-8000-000000000001',
      organizationId: '10000000-0000-4000-8000-000000000001',
      role: 'supervisor',
      employeeId: 'EMP-01',
      name: 'Sup',
      primaryFactoryId: '20000000-0000-4000-8000-000000000001',
      assignedFactoryIds: ['20000000-0000-4000-8000-000000000001'],
    } as any;

    const dupId = 'a0000000-0000-4000-8000-000000000001';
    await expect(p11.mergeBundles(user, { bundleIds: [dupId, dupId] })).rejects.toThrow(BadRequestException);

    query
      .mockResolvedValueOnce({
        rows: [{ id: dupId, job_id: 'j1', factory_id: user.primaryFactoryId, size: 'M', color: 'Navy', quantity: 100 }],
      })
      .mockResolvedValueOnce({
        rows: [{ cartons: '0', inspected: 0, handovers: '0', extraRefs: '2' }],
      });

    await expect(p11.splitBundle(user, dupId, { quantities: [60, 40] })).rejects.toThrow(ConflictException);
  });
});
