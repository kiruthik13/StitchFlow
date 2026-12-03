import {
  CanActivate,
  ExecutionContext,
  ForbiddenException,
  Injectable,
  ServiceUnavailableException,
} from '@nestjs/common';
import { timingSafeEqual } from 'crypto';

/**
 * Protects out-of-band Platform Governance endpoints (MD enrollment, initial portfolio
 * provisioning, MD suspension, and controlled ownership transfers) without introducing an
 * extra application user role. Requires explicit server-configured PLATFORM_ADMIN_KEY (>= 32 chars)
 * sent via X-Platform-Admin-Key, and explicitly rejects ordinary end-user Bearer tokens.
 */
@Injectable()
export class PlatformAdminGuard implements CanActivate {
  canActivate(context: ExecutionContext): boolean {
    const configuredKey = (process.env.PLATFORM_ADMIN_KEY || '').trim();
    if (configuredKey.length < 32) {
      throw new ServiceUnavailableException({
        errorCode: 'ERR_PLATFORM_GOVERNANCE_DISABLED',
        message: 'Platform governance credentials are not configured on this server',
      });
    }

    const request = context.switchToHttp().getRequest();
    if (request.headers?.authorization) {
      throw new ForbiddenException({
        errorCode: 'ERR_PRIVILEGE_ESCALATION_DENIED',
        message: 'Ordinary application sessions cannot invoke platform MD governance endpoints',
      });
    }

    const provided = typeof request.headers?.['x-platform-admin-key'] === 'string'
      ? request.headers['x-platform-admin-key'].trim()
      : '';
    if (!provided) {
      throw new ForbiddenException({
        errorCode: 'ERR_PLATFORM_ADMIN_REQUIRED',
        message: 'Valid platform governance authorization is required',
      });
    }

    const a = Buffer.from(provided, 'utf8');
    const b = Buffer.from(configuredKey, 'utf8');
    if (a.length !== b.length || !timingSafeEqual(a, b)) {
      throw new ForbiddenException({
        errorCode: 'ERR_PLATFORM_ADMIN_INVALID',
        message: 'Invalid platform governance authorization',
      });
    }

    return true;
  }
}
