import { ForbiddenException, Injectable } from '@nestjs/common';
import { UserRoles } from '../../common/constants/role.constants.js';
import { PrismaService } from '../../database/prisma.service.js';
import type { PageConnectionStatus } from '../../generated/prisma/enums.js';
import { inboxPageFilter, pageConnectionOwner, requirePageActor } from '../facebook/pages/facebook-page-access.js';
import { requireInboxActor } from '../messages/inbox-reply-permission.js';
import { connectionRequestSelect } from '../facebook/pages/facebook-page-credential.service.js';

@Injectable()
export class FacebookPagesService {
  constructor(private readonly prisma: PrismaService) {}

  async findAll(userId: string) {
    const actor = await requirePageActor(this.prisma, userId);
    return this.prisma.facebookPage.findMany({
      where: {
        isActive: true,
        connectionStatus: 'APPROVED',
        ...(actor.role === UserRoles.CEO ? {} : { merchantId: pageConnectionOwner(actor) }),
      },
      select: { id: true, metaPageId: true, name: true, isActive: true },
      orderBy: { name: 'asc' },
    });
  }

  async findInboxPages(userId: string) {
    const actor = await requireInboxActor(this.prisma, userId);
    return this.prisma.facebookPage.findMany({
      where: inboxPageFilter(actor),
      select: { id: true, metaPageId: true, name: true, isActive: true },
      orderBy: [{ name: 'asc' }, { id: 'asc' }],
    });
  }

  async connectionRequests(userId: string, role: 'CEO' | 'MERCHANT', status?: PageConnectionStatus) {
    const actor = await requirePageActor(this.prisma, userId);
    if (actor.role !== role) throw new ForbiddenException('You do not have permission');
    return this.prisma.facebookPage.findMany({
      where: { merchantId: role === UserRoles.MERCHANT ? actor.id : { not: null }, connectionStatus: status },
      select: connectionRequestSelect,
      orderBy: [{ updatedAt: 'desc' }, { id: 'asc' }],
    });
  }
}
