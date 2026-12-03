import 'reflect-metadata';
import { NestFactory } from '@nestjs/core';
import { AppModule } from '../app.module';
import { MdGovernanceService } from '../modules/users/md-governance.service';

/**
 * Trusted out-of-band CLI for Managing Director lifecycle & exclusive portfolio ownership:
 *   MD_ACTION=enroll ORG_ID=... EMP_ID=EMP-MD02 NAME="..." EMAIL=... PASSWORD=... FACTORY_IDS=uuid1,uuid2
 *   MD_ACTION=activate MD_ID=...
 *   MD_ACTION=assign-factories MD_ID=... FACTORY_IDS=uuid1,uuid2
 *   MD_ACTION=suspend|reactivate MD_ID=... [REASON="..."]
 *   MD_ACTION=transfer FROM_MD_ID=... TO_MD_ID=... FACTORY_IDS=uuid1 [REASON="..."]
 */
async function main() {
  const action = process.env.MD_ACTION;
  if (!action) {
    throw new Error('MD_ACTION is required (enroll | activate | assign-factories | suspend | reactivate | transfer)');
  }

  const app = await NestFactory.createApplicationContext(AppModule, { logger: ['error', 'warn'] });
  try {
    const svc = app.get(MdGovernanceService);
    const parseIds = (raw?: string) => (raw ?? '').split(',').map((s) => s.trim()).filter(Boolean);

    if (action === 'enroll') {
      const res = await svc.enrollMd({
        organizationId: process.env.ORG_ID || '',
        employeeId: process.env.EMP_ID || '',
        name: process.env.NAME || '',
        email: process.env.EMAIL || '',
        password: process.env.PASSWORD || '',
        factoryIds: parseIds(process.env.FACTORY_IDS),
        primaryFactoryId: process.env.PRIMARY_FACTORY_ID || undefined,
      }, 'CLI_PLATFORM_GOVERNANCE');
      console.log(JSON.stringify(res, null, 2));
    } else if (action === 'activate') {
      console.log(JSON.stringify(await svc.activateMd(process.env.MD_ID || ''), null, 2));
    } else if (action === 'assign-factories') {
      console.log(JSON.stringify(await svc.addFactoriesToMd(process.env.MD_ID || '', {
        factoryIds: parseIds(process.env.FACTORY_IDS),
        primaryFactoryId: process.env.PRIMARY_FACTORY_ID || undefined,
      }), null, 2));
    } else if (action === 'suspend' || action === 'reactivate') {
      console.log(JSON.stringify(await svc.setMdStatus(
        process.env.MD_ID || '',
        action === 'suspend' ? 'suspended' : 'active',
        process.env.REASON,
      ), null, 2));
    } else if (action === 'transfer') {
      console.log(JSON.stringify(await svc.transferFactoryOwnership({
        fromMdId: process.env.FROM_MD_ID || '',
        toMdId: process.env.TO_MD_ID || '',
        factoryIds: parseIds(process.env.FACTORY_IDS),
        reason: process.env.REASON,
      }), null, 2));
    } else {
      throw new Error(`Unsupported MD_ACTION: ${action}`);
    }
  } finally {
    await app.close();
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
