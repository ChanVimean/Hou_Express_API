import { ForbiddenException } from '@nestjs/common';
import { requirePagePermissionActor } from '../facebook/pages/facebook-page-access.js';

export const INBOX_VIEW_PERMISSION = 'inbox.view';
export const INBOX_REPLY_PERMISSION_SLUGS = ['inbox.reply', 'messages.send'] as const;

export function agentCanReplyInInbox(permissionSlugs: Iterable<string>): boolean {
  const slugs = new Set(permissionSlugs);
  return slugs.has(INBOX_VIEW_PERMISSION) &&
    INBOX_REPLY_PERMISSION_SLUGS.some((slug) => slugs.has(slug));
}

export async function requireInboxActor(
  db: Parameters<typeof requirePagePermissionActor>[0],
  userId: string,
  access: 'view' | 'reply' = 'view',
) {
  const actor = await requirePagePermissionActor(db, userId);
  if (!actor.grants.has(INBOX_VIEW_PERMISSION) ||
      (access === 'reply' && !agentCanReplyInInbox(actor.grants))) {
    throw new ForbiddenException('Insufficient Inbox permissions');
  }
  return actor;
}
