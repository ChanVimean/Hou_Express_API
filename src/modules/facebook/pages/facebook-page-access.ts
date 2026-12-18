import { ForbiddenException, NotFoundException } from '@nestjs/common';
import { UserRoles } from '../../../common/constants/role.constants.js';
import type { Prisma } from '../../../generated/prisma/client.js';

export const pageAccessSelect = { merchantId: true, connectionStatus: true, isActive: true } as const;
type PageAccess = Prisma.FacebookPageGetPayload<{ select: typeof pageAccessSelect }>;
type PageDatabase = Pick<Prisma.TransactionClient, 'user' | 'facebookPage'>;

export type PageActor = { id: string; role: string };

// Includes the legacy MANAGER and EMPLOYEE roles granted inbox access by the user seeder.
const companyInboxRoles: ReadonlySet<string> = new Set([
  UserRoles.ADMIN,
  UserRoles.STAFF,
  UserRoles.SUPERVISOR,
  'MANAGER',
  'EMPLOYEE',
]);

const enabledInboxPage = { isActive: true, connectionStatus: 'APPROVED' } as const;

export async function requirePageActor(db: Pick<PageDatabase, 'user'>, userId: string): Promise<PageActor> {
  if (typeof userId !== 'string' || !userId.trim()) {
    throw new ForbiddenException('Active agent account is required');
  }
  const user = await db.user.findFirst({
    where: { id: userId, status: 1 },
    select: { id: true, role: { select: { name: true } } },
  });
  if (!user?.role?.name) throw new ForbiddenException('Active agent account is required');
  return { id: user.id, role: user.role.name };
}

// Page management is permission-gated separately from Shared Inbox access.
export function pageConnectionOwner(actor: PageActor): string | null {
  return actor.role === UserRoles.MERCHANT ? actor.id : null;
}

export async function requirePagePermissionActor(db: Pick<PageDatabase, 'user'>, userId: string) {
  if (typeof userId !== 'string' || !userId.trim()) {
    throw new ForbiddenException('Active agent account is required');
  }
  const user = await db.user.findFirst({
    where: { id: userId, status: 1 },
    select: {
      id: true,
      role: { select: { name: true, permissions: { select: { permission: { select: { slug: true } } } } } },
    },
  });
  if (!user?.role?.name) throw new ForbiddenException('Active agent account is required');
  return {
    id: user.id,
    role: user.role.name,
    grants: new Set(user.role.permissions.map(({ permission }) => permission.slug)),
  };
}

export function isPageChatEnabled(page: PageAccess): boolean {
  return page.isActive === enabledInboxPage.isActive && page.connectionStatus === enabledInboxPage.connectionStatus
    && (page.merchantId === null || Boolean(page.merchantId));
}

export function canManagePage(actor: PageActor, page: Pick<PageAccess, 'merchantId'>): boolean {
  if (page.merchantId === null) return Boolean(actor.role) && actor.role !== UserRoles.MERCHANT;
  return Boolean(page.merchantId) && (actor.role === UserRoles.CEO
    || (actor.role === UserRoles.MERCHANT && actor.id === page.merchantId));
}

export function canAccessPage(actor: PageActor, page: PageAccess): boolean {
  const scope = inboxPageOwnership(actor);
  return scope !== null
    && page.isActive === enabledInboxPage.isActive
    && page.connectionStatus === enabledInboxPage.connectionStatus
    && (scope.merchantId === undefined || scope.merchantId === page.merchantId);
}

export function inboxPageFilter(actor: PageActor): Prisma.FacebookPageWhereInput {
  const scope = inboxPageOwnership(actor);
  return scope === null ? { OR: [] } : { ...enabledInboxPage, ...scope };
}

function inboxPageOwnership(actor: PageActor): { merchantId?: string | null } | null {
  if (typeof actor.id !== 'string' || !actor.id.trim()) return null;
  if (actor.role === UserRoles.CEO) return {};
  if (actor.role === UserRoles.MERCHANT) return { merchantId: actor.id };
  if (companyInboxRoles.has(actor.role)) return { merchantId: null };
  return null;
}

export async function requireActivePage(db: PageDatabase, pageId: string, actor: PageActor) {
  const page = await db.facebookPage.findFirst({
    where: { id: pageId, ...inboxPageFilter(actor) },
    select: pageAccessSelect,
  });
  if (!page || !canAccessPage(actor, page)) throw new NotFoundException('Facebook Page not found');
  return page;
}
