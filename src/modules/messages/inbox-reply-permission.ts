/** Permission slugs that allow sending/replying in a Facebook Page inbox. */
export const INBOX_REPLY_PERMISSION_SLUGS = ['inbox.reply', 'messages.send'] as const;

export function agentCanReplyInInbox(permissionSlugs: Iterable<string>): boolean {
  const slugs = new Set(permissionSlugs);
  return INBOX_REPLY_PERMISSION_SLUGS.some((slug) => slugs.has(slug));
}