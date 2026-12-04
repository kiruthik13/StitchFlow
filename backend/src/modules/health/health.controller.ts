import { Controller, Get } from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import { Public } from '../../common/decorators/auth.decorators';
import { DatabaseService } from '../../database/database.service';
import { RedisService } from '../redis/redis.service';

@ApiTags('Health')
@Controller('health')
export class HealthController {
  constructor(
    private readonly db: DatabaseService,
    private readonly redis: RedisService,
  ) {}

  @Public()
  @Get()
  async check() {
    const [dbHealth, schema] = await Promise.all([
      this.db.checkHealth(),
      typeof this.db.getSchemaCompatibility === 'function'
        ? this.db.getSchemaCompatibility()
        : Promise.resolve({
            appliedCount: 0,
            latestMigration: null,
            approvalFirstReady: false,
            multiMdReady: false,
            mathematicalIntegrityReady: false,
          }),
    ]);
    const compatibilityStatus =
      dbHealth.status !== 'up'
        ? 'database_unavailable'
        : schema.approvalFirstReady
          ? 'compatible'
          : 'schema_migration_required';
    return {
      status: dbHealth.status === 'down' ? 'degraded' : 'ok',
      service: 'stitchflow-backend',
      timestamp: new Date().toISOString(),
      dependencies: {
        database: dbHealth.status,
        redis: this.redis.isAvailable() ? 'up' : 'degraded-fallback',
      },
      compatibility: {
        status: compatibilityStatus,
        requiredMinimumMigration: '202612030028_approval_first_registration_and_recovery.sql',
        appliedMigrations: schema.appliedCount,
        latestMigration: schema.latestMigration,
        features: {
          approvalFirstRegistration: schema.approvalFirstReady,
          multiMdPortfolioIsolation: schema.multiMdReady,
          mathematicalIntegrityHardening: schema.mathematicalIntegrityReady,
        },
      },
    };
  }
}
