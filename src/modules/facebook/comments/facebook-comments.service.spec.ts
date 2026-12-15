import { Logger } from '@nestjs/common';
import { vi } from 'vitest';
import { FacebookCommentsService } from './facebook-comments.service.js';

const service = new FacebookCommentsService();
const value = {
  item: 'comment', verb: 'add', post_id: '100_200', comment_id: '100_300', parent_id: '100_250',
  from: { id: '400', name: 'Customer Name' }, message: 'Private comment text', created_time: 1_700_000_000,
};

describe('FacebookCommentsService', () => {
  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllEnvs();
  });

  it('normalizes every requested field for a customer comment reply', () => {
    expect(service.parseCommentAdded('100', { field: 'feed', value })).toEqual({
      pageId: '100', postId: '100_200', commentId: '100_300', parentId: '100_250',
      senderId: '400', senderName: 'Customer Name', message: 'Private comment text',
      createdTime: '2023-11-14T22:13:20.000Z',
    });
  });

  it('normalizes a timestamp with an offset', () => {
    expect(service.parseCommentAdded('100', { field: 'feed', value: {
      ...value, created_time: '2023-11-15T05:13:20+0700',
    } })?.createdTime).toBe('2023-11-14T22:13:20.000Z');
  });

  it('handles absent optional fields including an omitted or null sender', () => {
    for (const from of [undefined, null, {}]) {
      expect(service.parseCommentAdded('100', { field: 'feed', value: {
        item: 'comment', verb: 'add', post_id: '100_200', comment_id: '100_300', from,
      } })).toEqual({
        pageId: '100', postId: '100_200', commentId: '100_300',
        parentId: undefined, senderId: undefined, senderName: undefined, message: undefined, createdTime: undefined,
      });
    }
  });

  it('ignores Page comments and unrelated or malformed changes in a batch', () => {
    vi.stubEnv('NODE_ENV', 'development');
    const debug = vi.spyOn(Logger.prototype, 'debug').mockImplementation(() => {});
    service.handleFeedChanges('100', [
      { field: 'feed', value: { ...value, from: { id: '100' } } },
      { field: 'feed', value: { ...value, item: 'post' } },
      { field: 'feed', value: { ...value, verb: 'edit' } },
      { field: 'feed', value: { ...value, comment_id: null } },
      { field: 'feed', value },
      { field: 'feed', value: { ...value, comment_id: '100_301', parent_id: 'https://example.invalid/private' } },
    ]);
    const entries = debug.mock.calls.map(([entry]) => entry);
    expect(entries.filter(entry => entry.event === 'facebook.webhook.event.ignored').map(entry => entry.reason))
      .toEqual(['page_authored', 'not_comment', 'not_comment_add', 'invalid_comment_ids']);
    expect(entries.filter(entry => entry.event === 'facebook.comment.added')).toEqual([{
      event: 'facebook.comment.added', category: 'feed', pageId: '100', postId: '100_200', commentId: '100_300',
      field: 'feed', item: 'comment', verb: 'add', result: 'accepted',
      parentId: '100_250', createdTime: '2023-11-14T22:13:20.000Z',
      hasSenderId: true, hasSenderName: true, hasMessage: true,
    }, {
      event: 'facebook.comment.added', category: 'feed', pageId: '100', postId: '100_200', commentId: '100_301',
      field: 'feed', item: 'comment', verb: 'add', result: 'accepted',
      parentId: null, createdTime: '2023-11-14T22:13:20.000Z',
      hasSenderId: true, hasSenderName: true, hasMessage: true,
    }]);
    expect(JSON.stringify(entries)).not.toMatch(/Private comment text|Customer Name|example\.invalid/);
  });
});
