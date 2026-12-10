import {
  CanActivate,
  ExecutionContext,
  ForbiddenException,
  Injectable,
} from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import type { Request } from 'express';

import { PrismaService } from '../../database/prisma.service.js';
import { REQUIRED_PERMISSIONS_KEY } from '../decorators/require-permissions.decorator.js';

interface AuthenticatedRequest extends Request {
  user: {
    userId: string;
    email: string;
    role: string;
  };
}

@Injectable()
export class PermissionsGuard implements CanActivate {
  constructor(
    private readonly reflector: Reflector,
    private readonly prisma: PrismaService,
  ) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const requiredPermissions = this.reflector.getAllAndOverride<string[]>(
      REQUIRED_PERMISSIONS_KEY,
      [context.getHandler(), context.getClass()],
    );

    // No permission metadata means no additional permission restriction.
    if (!requiredPermissions?.length) return true;

    const request = context.switchToHttp().getRequest<AuthenticatedRequest>();

    const userId = request.user?.userId;

    if (!userId)
      throw new ForbiddenException('User information is unavailable');

    const user = await this.prisma.user.findUnique({
      where: { id: userId },
      select: {
        status: true,
        role: {
          select: {
            permissions: {
              select: {
                permission: {
                  select: {
                    slug: true,
                  },
                },
              },
            },
          },
        },
      },
    });

    if (!user || user.status !== 1)
      throw new ForbiddenException('User is inactive or unavailable');

    const assignedPermissions = new Set(
      user.role.permissions.map((item) => item.permission.slug),
    );

    const hasPermission = requiredPermissions.every((permission) =>
      assignedPermissions.has(permission),
    );

    if (!hasPermission)
      throw new ForbiddenException('Insufficient permissions');

    return true;
  }
}
