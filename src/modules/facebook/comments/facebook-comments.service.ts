import { Injectable, Logger } from '@nestjs/common';
import type { FacebookCommentAddedEvent } from './facebook-comment-event.js';

type CommentParseResult = { comment: FacebookCommentAddedEvent } | {
  reason: 'not_feed' | 'invalid_feed_value' | 'not_comment' | 'not_comment_add'
    | 'invalid_comment_ids' | 'page_authored' | 'invalid_sender';
};

function record(value: unknown): Record<string, unknown> | undefined {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
    ? value as Record<string, unknown>
    : undefined;
}

function facebookId(value: unknown, composite = false): string | undefined {
  if (typeof value !== 'string' || value.length > 128) return undefined;
  const format = composite ? /^\d+(?:_\d+)*$/ : /^\d+$/;
  return format.test(value) && value.trim() === value ? value : undefined;
}

function diagnosticLabel(value: unknown, allowed: string[]): string | null {
  if (value == null) return null;
  return typeof value === 'string' && allowed.includes(value) ? value : 'unknown';
}

function timestamp(value: unknown): string | undefined {
  let date: Date;
  if (typeof value === 'number' && Number.isSafeInteger(value) && value > 0) {
    date = new Date(value * 1000);
  } else if (typeof value === 'string' && /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,3})?(?:Z|[+-]\d{2}:?\d{2})$/.test(value)) {
    date = new Date(value);
  } else {
    return undefined;
  }
  return Number.isFinite(date.getTime()) ? date.toISOString() : undefined;
}

@Injectable()
export class FacebookCommentsService {
  private readonly logger = new Logger(FacebookCommentsService.name);

  handleFeedChanges(pageId: string, changes: unknown[]): void | Promise<void> {
    for (const change of changes) {
      const result = this.parseChange(pageId, change);
      if (process.env.NODE_ENV !== 'development') continue;
      if ('reason' in result) {
        const input = record(change);
        const field = input?.field;
        const value = field === 'feed' ? record(input?.value) : undefined;
        this.logger.debug({
          event: 'facebook.webhook.event.ignored', category: 'feed', result: 'ignored', reason: result.reason,
          pageId: facebookId(pageId) ?? null,
          field: diagnosticLabel(field, ['feed', 'mention', 'ratings', 'name', 'picture']),
          item: diagnosticLabel(value?.item, ['comment', 'post', 'reaction', 'like', 'share', 'photo', 'video', 'status']),
          verb: diagnosticLabel(value?.verb, ['add', 'edit', 'remove', 'delete', 'update', 'hide', 'unhide']),
          postId: facebookId(value?.post_id, true) ?? null,
          commentId: facebookId(value?.comment_id, true) ?? null,
        });
        continue;
      }

      const { comment } = result;
      this.logger.debug({
        event: 'facebook.comment.added',
        category: 'feed',
        field: 'feed', item: 'comment', verb: 'add', result: 'accepted',
        pageId: comment.pageId,
        postId: comment.postId,
        commentId: comment.commentId,
        parentId: comment.parentId ?? null,
        createdTime: comment.createdTime ?? null,
        hasSenderId: comment.senderId !== undefined,
        hasSenderName: comment.senderName !== undefined,
        hasMessage: Boolean(comment.message),
      });
    }
  }

  parseCommentAdded(pageId: string, input: unknown): FacebookCommentAddedEvent | undefined {
    const result = this.parseChange(pageId, input);
    return 'comment' in result ? result.comment : undefined;
  }

  private parseChange(pageId: string, input: unknown): CommentParseResult {
    const change = record(input);
    if (change?.field !== 'feed') return { reason: 'not_feed' };
    const value = record(change.value);
    if (!value) return { reason: 'invalid_feed_value' };
    if (value.item !== 'comment') return { reason: 'not_comment' };
    if (value.verb !== 'add') return { reason: 'not_comment_add' };

    const normalizedPageId = facebookId(pageId);
    const postId = facebookId(value.post_id, true);
    const commentId = facebookId(value.comment_id, true);
    const from = record(value.from);
    const senderId = facebookId(from?.id);
    if (!normalizedPageId || !postId || !commentId) return { reason: 'invalid_comment_ids' };
    if (normalizedPageId === senderId) return { reason: 'page_authored' };
    if (value.from != null && (!from || (from.id != null && !senderId))) return { reason: 'invalid_sender' };

    return { comment: {
      pageId: normalizedPageId,
      postId,
      commentId,
      parentId: facebookId(value.parent_id, true),
      senderId,
      senderName: typeof from?.name === 'string' ? from.name : undefined,
      message: typeof value.message === 'string' ? value.message : undefined,
      createdTime: timestamp(value.created_time),
    } };
  }
}
