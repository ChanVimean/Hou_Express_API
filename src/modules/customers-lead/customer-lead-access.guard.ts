import {
  CanActivate,
  ExecutionContext,
  ForbiddenException,
  Injectable,
} from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import type { Request } from 'express';
import { UserRoles } from '../../common/constants/role.constants.js';
import { REQUIRED_PERMISSIONS_KEY } from '../../common/decorators/require-permissions.decorator.js';
import { PrismaService } from '../../database/prisma.service.js';

type AuthenticatedRequest = Request & {
  user?: {
    userId: string;
    email: string;
    role: string;
  };
};

@Injectable()
export class CustomerLeadAccessGuard implements CanActivate {
  constructor(
    private readonly reflector: Reflector,
    private readonly prisma: PrismaService,
  ) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const requiredPermissions = this.reflector.getAllAndOverride<string[]>(
      REQUIRED_PERMISSIONS_KEY,
      [context.getHandler(), context.getClass()],
    );
    const request = context
      .switchToHttp()
      .getRequest<AuthenticatedRequest>();
    const userId = request.user?.userId;

    if (!userId) {
      throw new ForbiddenException('User information is unavailable');
    }

    const account = await this.prisma.user.findUnique({
      where: { id: userId },
      select: {
        status: true,
        role: {
          select: {
            name: true,
            permissions: {
              select: {
                permission: {
                  select: { slug: true },
                },
              },
            },
          },
        },
      },
    });

    if (!account || account.status !== 1) {
      throw new ForbiddenException('User is inactive or unavailable');
    }

    if (
      account.role.name === UserRoles.VISITOR ||
      account.role.name === UserRoles.MERCHANT
    ) {
      throw new ForbiddenException(
        'Customer and lead access is for internal accounts only',
      );
    }

    request.user!.role = account.role.name;

    if (!requiredPermissions?.length) return true;

    const assignedPermissions = new Set(
      account.role.permissions.map((item) => item.permission.slug),
    );
    if (!requiredPermissions.every((permission) => assignedPermissions.has(permission))) {
      throw new ForbiddenException('Insufficient permissions');
    }

    return true;
  }
}
