import {
  CanActivate,
  ExecutionContext,
  ForbiddenException,
  Injectable,
} from '@nestjs/common';
import type { Request } from 'express';
import { UserRoles } from '../../common/constants/role.constants.js';
import { PrismaService } from '../../database/prisma.service.js';

type AuthenticatedRequest = Request & {
  user?: {
    userId: string;
    email: string;
    role: string;
  };
};

@Injectable()
export class TicketAccountGuard implements CanActivate {
  constructor(private readonly prisma: PrismaService) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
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
          select: { name: true },
        },
      },
    });

    if (!account || account.status !== 1) {
      throw new ForbiddenException('User is inactive or unavailable');
    }

    if (account.role.name === UserRoles.VISITOR) {
      throw new ForbiddenException('Visitors cannot access ticket operations');
    }

    request.user!.role = account.role.name;
    return true;
  }
}
