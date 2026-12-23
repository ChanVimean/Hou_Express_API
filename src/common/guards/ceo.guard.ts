import {
  CanActivate,
  ExecutionContext,
  ForbiddenException,
  Injectable,
} from '@nestjs/common';
import { PrismaService } from '../../database/prisma.service.js';
import { UserRoles } from '../constants/role.constants.js';

@Injectable()
export class CeoGuard implements CanActivate {
  constructor(private readonly prisma: PrismaService) {}

  async canActivate(context: ExecutionContext) {
    const userId = context.switchToHttp().getRequest().user?.userId;
    const allowed =
      userId &&
      (await this.prisma.user.findFirst({
        where: { id: userId, status: 1, role: { name: UserRoles.CEO } },
        select: { id: true },
      }));
    if (!allowed) throw new ForbiddenException('Only the CEO can manage roles');
    return true;
  }
}
