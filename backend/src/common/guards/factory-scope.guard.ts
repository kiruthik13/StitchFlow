import { CanActivate, ExecutionContext, ForbiddenException, Injectable } from '@nestjs/common';
import { AuthenticatedUser } from '../types/auth-user.type';

/**
 * Enforces multi-factory isolation at the API layer across every role (including multiple MDs).
 * Every route parameter/query/body referencing a factory (:factoryId, /factories/:id, ?factoryId=, body.factoryId)
 * must belong to the authenticated user's active assignedFactoryIds.
 */
@Injectable()
export class FactoryScopeGuard implements CanActivate {
  canActivate(context: ExecutionContext): boolean {
    const request = context.switchToHttp().getRequest();
    const user: AuthenticatedUser | undefined = request.user;
    if (!user) return false;

    const isFactoriesRoute = Boolean(
      request.baseUrl?.includes('/factories')
      || request.originalUrl?.includes('/factories')
      || request.path?.includes('/factories'),
    );

    const candidateIds = [
      request.params?.factoryId,
      isFactoriesRoute ? request.params?.id : undefined,
      request.query?.factoryId,
      request.body?.factoryId,
    ].filter((v): v is string => typeof v === 'string' && v.trim().length > 0);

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
