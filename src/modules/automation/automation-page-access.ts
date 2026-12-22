import { ForbiddenException, NotFoundException } from '@nestjs/common';
import type { AutomationPermissions } from '../../common/constants/permission.constants.js';
import { UserRoles } from '../../common/constants/role.constants.js';
import type { PrismaService } from '../../database/prisma.service.js';
import type { Prisma } from '../../generated/prisma/client.js';
import {
  pageAccessSelect,
  pageConnectionOwner,
  requirePagePermissionActor,
  type PageActor,
} from '../facebook/pages/facebook-page-access.js';

type AutomationPermission =
  (typeof AutomationPermissions)[keyof typeof AutomationPermissions];

export async function requireAutomationPage(
  tx: Prisma.TransactionClient,
  pageId: string,
  actor: PageActor,
) {
  const page = await tx.facebookPage.findFirst({
    where: {
      id: pageId,
      isActive: true,
      connectionStatus: 'APPROVED',
      ...(actor.role === UserRoles.CEO
        ? {}
        : { merchantId: pageConnectionOwner(actor) }),
    },
    select: pageAccessSelect,
  });
  if (!page) throw new NotFoundException('Facebook Page not found');
  return page;
}

export async function withAutomationPage<T>(
  prisma: PrismaService,
  pageId: string,
  userId: string,
  permission: AutomationPermission,
  mode: 'read' | 'write',
  operation: (tx: Prisma.TransactionClient, actor: PageActor) => Promise<T>,
): Promise<T> {
  return prisma.$transaction(
    async (tx) => {
      // Match the Page lock used by connection changes before mutating Page-owned configuration.
      if (mode === 'write') {
        await tx.$queryRaw`SELECT id FROM facebook_pages WHERE id = ${pageId} FOR UPDATE`;
      } else {
        await tx.$queryRaw`SELECT id FROM facebook_pages WHERE id = ${pageId} LOCK IN SHARE MODE`;
      }
      const actor = await requirePagePermissionActor(tx, userId);
      if (!actor.grants.has(permission)) {
        throw new ForbiddenException('Insufficient permissions');
      }
      await requireAutomationPage(tx, pageId, actor);
      return operation(tx, actor);
    },
    { isolationLevel: 'ReadCommitted' },
  );
}
