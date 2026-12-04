import { CanActivate, ExecutionContext, ForbiddenException, Injectable, Optional } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { IS_PUBLIC_KEY } from '../decorators/auth.decorators';
import { AuthenticatedUser } from '../types/auth-user.type';

/**
 * Enforces multi-factory isolation at the API layer across every role (including multiple MDs).
 * Registered globally via APP_GUARD and validates every route parameter, query, or body field
 * referencing a target factory against the authenticated user's live assignedFactoryIds.
 */
@Injectable()
export class FactoryScopeGuard implements CanActivate {
  constructor(@Optional() private readonly reflector?: Reflector) {}

  canActivate(context: ExecutionContext): boolean {
    if (this.reflector) {
      const isPublic = this.reflector.getAllAndOverride<boolean>(IS_PUBLIC_KEY, [
        context.getHandler(),
        context.getClass(),
      ]);
      if (isPublic) return true;
    }

    const request = context.switchToHttp().getRequest();
    const user: AuthenticatedUser | undefined = request.user;
    if (!user) return false;

    const isFactoriesRoute = [request.baseUrl, request.originalUrl, request.path].some((urlPart) =>
      /^\/(?:api\/v1\/)?factories(?:\/|$)/.test(String(urlPart || '').split('?')[0]),
    );

    const candidateIds: string[] = [];
    const pushValue = (val: unknown) => {
      if (typeof val === 'string' && val.trim().length > 0) {
        candidateIds.push(val.trim());
      } else if (Array.isArray(val)) {
        for (const entry of val) {
          if (typeof entry === 'string' && entry.trim().length > 0) {
            candidateIds.push(entry.trim());
          }
        }
      }
    };

    pushValue(request.params?.factoryId);
    if (isFactoriesRoute) pushValue(request.params?.id);
    pushValue(request.query?.factoryId);
    pushValue(request.body?.factoryId);
    pushValue(request.body?.primaryFactoryId);
    pushValue(request.body?.factoryIds);

    if (candidateIds.length === 0) return true;

    for (const requestedFactoryId of candidateIds) {
      if (!user.assignedFactoryIds.includes(requestedFactoryId)) {
        throw new ForbiddenException({
          errorCode: 'ERR_FORBIDDEN_CROSS_FACTORY',
          message: 'Access denied for requested factory scope',
        });
      }
    }

    return true;
  }
}
