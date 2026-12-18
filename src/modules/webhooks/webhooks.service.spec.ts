import { Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { createHmac } from 'node:crypto';
import { vi } from 'vitest';
import { FacebookCommentsService } from '../facebook/comments/facebook-comments.service.js';
import type { MessagesService } from '../messages/messages.service.js';
import type { FacebookWebhookPayload } from './types/facebook-webhook.type.js';
import { WebhooksController } from './webhooks.controller.js';
import { WebhooksService } from './webhooks.service.js';

const createdTime = 1_700_000_000;
const privateMessage = 'private comment text';
const secret = 'fixture-app-secret';
const comment = {
  field: 'feed',
  value: {
    item: 'comment', verb: 'add', post_id: '100_200', comment_id: '200_300',
    parent_id: '100_200',
    from: { id: '98765', name: 'Customer Name' }, message: privateMessage, created_time: createdTime,
  },
};

describe('Facebook webhooks', () => {
  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllEnvs();
  });

  function setup() {
    vi.stubEnv('NODE_ENV', 'development');
    vi.stubEnv('META_APP_SECRET', secret);
    const debug = vi.spyOn(Logger.prototype, 'debug').mockImplementation(() => {});
    const comments = new FacebookCommentsService();
    const saveIncomingMessage = vi.fn().mockResolvedValue({ status: 'IGNORED' });
    const acceptMessengerPostback = vi.fn().mockResolvedValue(undefined);
    const webhooks = new WebhooksService(
      new ConfigService(),
      { saveIncomingMessage, acceptMessengerPostback } as unknown as MessagesService,
      comments,
    );
    const controller = new WebhooksController(webhooks);
    function receive(body: FacebookWebhookPayload, valid = true) {
      const rawBody = Buffer.from(JSON.stringify(body));
      const signature = 'sha256=' + createHmac('sha256', valid ? secret : 'wrong').update(rawBody).digest('hex');
      return controller.receiveWebhook({ rawBody } as Parameters<typeof controller.receiveWebhook>[0], signature, body);
    }
    return { debug, receive, saveIncomingMessage, acceptMessengerPostback, comments };
  }

  it('passes signed quick replies and postbacks to intake and excludes echoes and Page authors', async () => {
    const { receive, saveIncomingMessage, acceptMessengerPostback } = setup();
    const event = { sender: { id: '400' }, recipient: { id: '100' }, timestamp: createdTime * 1000 };
    await receive({ object: 'page', entry: [{ id: '100', time: createdTime, messaging: [
      { ...event, message: { mid: 'quick', quick_reply: { payload: 'quick-action' } } },
      { ...event, postback: { payload: 'button-action' } },
      { ...event, message: { mid: 'echo', is_echo: true } },
      { ...event, sender: { id: '100' }, postback: { payload: 'page-action' } },
    ], standby: [{ ...event, postback: { payload: 'standby-action' } }] }] });
    expect(saveIncomingMessage).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
      metaMessageId: 'quick', quickReplyPayload: 'quick-action',
    }));
    expect(acceptMessengerPostback).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
      metaPageId: '100', customerPsid: '400', payload: 'button-action',
    }));
  });

  it('reports a signed Messenger-only delivery without comment data', async () => {
    const { debug, receive, saveIncomingMessage } = setup();
    saveIncomingMessage.mockResolvedValueOnce({ status: 'SAVED' });
    await expect(receive({ object: 'page', entry: [{ id: '100', time: createdTime, messaging: [{
      sender: { id: '400' }, recipient: { id: '100' }, timestamp: createdTime * 1000,
      message: { mid: 'mid.text', text: privateMessage },
    }] }] })).resolves.toBe('EVENT_RECEIVED');
    expect(debug).toHaveBeenCalledWith({
      event: 'facebook.webhook.received', stage: 'signature_verified', object: 'page',
      hasMessaging: true, hasStandby: false, hasChanges: false,
    });
    expect(saveIncomingMessage).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ channel: 'messaging' }));
    expect(JSON.stringify(debug.mock.calls)).not.toContain(privateMessage);
  });

  it('reports repeated customer comments without writing messages or suppressing redelivery', async () => {
    const { debug, receive, saveIncomingMessage } = setup();
    const entry = { id: '100', time: createdTime, changes: [comment] };
    await expect(receive({ object: 'page', entry: [{ ...entry, changes: [comment, comment] }] }))
      .resolves.toBe('EVENT_RECEIVED');
    await expect(receive({ object: 'page', entry: [entry] })).resolves.toBe('EVENT_RECEIVED');
    expect(debug).toHaveBeenCalledWith({
      event: 'facebook.webhook.received', stage: 'signature_verified', object: 'page',
      hasMessaging: false, hasStandby: false, hasChanges: true,
    });
    expect(debug.mock.calls.filter(([e]) => e.event === 'facebook.comment.added' && e.commentId === '200_300'))
      .toHaveLength(3);
    expect(saveIncomingMessage).not.toHaveBeenCalled();
  });

  it('routes asynchronous feed rejections to the existing sanitized error path', async () => {
    const { debug, receive, comments } = setup();
    const failure = new Error(privateMessage);
    vi.spyOn(comments, 'handleFeedChanges').mockRejectedValueOnce(failure);
    await expect(receive({ object: 'page', entry: [{ id: '100', time: createdTime, changes: [comment] }] }))
      .rejects.toBe(failure);
    expect(debug).toHaveBeenCalledWith({ event: 'facebook.webhook.processing.failed', stage: 'event_processing' });
    expect(debug).not.toHaveBeenCalledWith(expect.objectContaining({ stage: 'processing_completed' }));
    expect(JSON.stringify(debug.mock.calls)).not.toContain(privateMessage);
  });

  it('never echoes unrecognized labels, sender data or malformed IDs', async () => {
    const { debug, receive } = setup();
    const changes = [
      { field: secret },
      { field: 'feed', value: { item: secret, verb: privateMessage, post_id: secret } },
      { field: 'feed', value: { ...comment.value, from: { id: secret } } },
    ];
    const entry = [{ id: '100', time: createdTime, changes }];
    await receive({ object: secret, entry });
    await receive({ object: 'page', entry });
    expect(debug).toHaveBeenCalledWith(expect.objectContaining({ object: 'unknown' }));
    expect(debug).toHaveBeenCalledWith(expect.objectContaining({ field: 'unknown', reason: 'not_feed' }));
    expect(debug).toHaveBeenCalledWith(expect.objectContaining({
      field: 'feed', item: 'unknown', verb: 'unknown', postId: null, reason: 'not_comment',
    }));
    expect(debug).toHaveBeenCalledWith(expect.objectContaining({ reason: 'invalid_sender' }));
    expect(JSON.stringify(debug.mock.calls)).not.toMatch(/fixture-app-secret|private comment text|Customer Name/);
  });

  it('ignores Page comments, edits, unrelated changes and malformed identifiers', async () => {
    const { debug, receive, saveIncomingMessage } = setup();
    await expect(receive({ object: 'page', entry: [{ id: '100', time: createdTime, changes: [
      null,
      { ...comment, field: 'mention' },
      { ...comment, value: { ...comment.value, verb: 'edit' } },
      { ...comment, value: { ...comment.value, item: 'post' } },
      { ...comment, value: { ...comment.value, from: { id: '100' } } },
      { ...comment, value: { ...comment.value, comment_id: 'injected log text' } },
      { ...comment, value: { ...comment.value, post_id: undefined } },
    ] }] })).resolves.toBe('EVENT_RECEIVED');
    expect(debug).not.toHaveBeenCalledWith(expect.objectContaining({ event: 'facebook.comment.added' }));
    expect(debug).toHaveBeenCalledWith({
      event: 'facebook.webhook.event.ignored', category: 'feed', pageId: '100', reason: 'page_authored',
      field: 'feed', item: 'comment', verb: 'add', result: 'ignored', postId: '100_200', commentId: '200_300',
    });
    expect(debug).toHaveBeenCalledWith(expect.objectContaining({
      field: 'feed', item: 'comment', verb: 'edit', reason: 'not_comment_add',
    }));
    expect(JSON.stringify(debug.mock.calls)).not.toContain('injected log text');
    expect(saveIncomingMessage).not.toHaveBeenCalled();
  });

  it('logs only sanitized metadata and preserves Messenger processing in the same entry', async () => {
    const { debug, receive, saveIncomingMessage } = setup();
    const body = { object: 'page', entry: [
      { id: '100', time: createdTime, changes: [comment, {
        ...comment, value: { ...comment.value, comment_id: '200_301', created_time: undefined },
      }], messaging: [{
        sender: { id: '400' }, recipient: { id: '100' }, timestamp: createdTime * 1000,
        message: { mid: 'messenger-1', text: 'Messenger text' },
      }] },
    ] };
    await expect(receive(body, false)).rejects.toThrow('Invalid Meta webhook signature');
    expect(debug.mock.calls.map(([entry]) => entry.event)).toEqual([
      'facebook.webhook.received', 'facebook.webhook.signature.invalid',
    ]);
    expect(saveIncomingMessage).not.toHaveBeenCalled();

    await expect(receive(body)).resolves.toBe('EVENT_RECEIVED');
    expect(debug.mock.calls.filter(([entry]) => entry.event === 'facebook.comment.added')).toHaveLength(2);
    expect(debug).toHaveBeenCalledWith({
      event: 'facebook.webhook.received', stage: 'signature_verified', object: 'page',
      hasMessaging: true, hasStandby: false, hasChanges: true,
    });
    expect(debug).toHaveBeenCalledWith({
      event: 'facebook.comment.added', category: 'feed', pageId: '100', postId: '100_200', commentId: '200_300',
      field: 'feed', item: 'comment', verb: 'add', result: 'accepted',
      parentId: '100_200', createdTime: '2023-11-14T22:13:20.000Z',
      hasSenderId: true, hasSenderName: true, hasMessage: true,
    });
    expect(debug).toHaveBeenCalledWith(expect.objectContaining({ commentId: '200_301', createdTime: null }));
    expect(saveIncomingMessage).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
      metaPageId: '100', customerPsid: '400', metaMessageId: 'messenger-1', text: 'Messenger text',
    }));
    expect(debug).toHaveBeenCalledWith({
      event: 'facebook.webhook.received', stage: 'event_batch', pageId: '100', category: 'messaging', count: 1,
    });
    expect(debug).toHaveBeenCalledWith({ event: 'facebook.webhook.received', stage: 'processing_completed' });
    expect(JSON.stringify(debug.mock.calls)).not.toMatch(/sha256=|fixture-app-secret|private comment text|Messenger text|Customer Name/);
  });

  it('suppresses comment diagnostics in production', async () => {
    const { debug, receive } = setup();
    vi.stubEnv('NODE_ENV', 'production');
    await expect(receive({ object: 'page', entry: [{ id: '100', time: createdTime, changes: [comment] }] }))
      .resolves.toBe('EVENT_RECEIVED');
    expect(debug).not.toHaveBeenCalled();
  });

  it('logs processing failures without exposing exception details and preserves the error', async () => {
    const { debug, receive, saveIncomingMessage } = setup();
    const failure = new Error('sensitive token and private customer data');
    saveIncomingMessage.mockRejectedValueOnce(failure);
    await expect(receive({ object: 'page', entry: [{ id: '100', time: createdTime, standby: [{
      sender: { id: '400' }, recipient: { id: '100' }, timestamp: createdTime * 1000,
      message: { mid: 'mid.error', text: privateMessage },
    }] }] })).rejects.toBe(failure);
    expect(debug).toHaveBeenCalledWith({ event: 'facebook.webhook.processing.failed', stage: 'event_processing' });
    expect(debug).not.toHaveBeenCalledWith({ event: 'facebook.webhook.received', stage: 'processing_completed' });
    expect(JSON.stringify(debug.mock.calls)).not.toMatch(/sensitive token|private customer data|private comment text/);
  });

  it('requires a valid signature for standby and accepts attachment-only messages', async () => {
    const { receive, saveIncomingMessage } = setup();
    const attachments = [{ type: 'image', payload: { url: 'https://example.invalid/image' } }];
    const body = { object: 'page', entry: [{ id: '100', time: createdTime, standby: [{
      sender: { id: '400' }, recipient: { id: '100' }, timestamp: createdTime * 1000,
      message: { mid: 'mid.standby', attachments },
    }] }] };
    await expect(receive(body, false)).rejects.toThrow('Invalid Meta webhook signature');
    expect(saveIncomingMessage).not.toHaveBeenCalled();
    await expect(receive(body)).resolves.toBe('EVENT_RECEIVED');
    expect(saveIncomingMessage).toHaveBeenCalledExactlyOnceWith({
      channel: 'standby', metaPageId: '100', customerPsid: '400', metaMessageId: 'mid.standby',
      attachments, text: undefined, sentAt: new Date(createdTime * 1000),
    });
  });

  it('processes both channels once per message ID and skips echoes and unrelated events', async () => {
    const { receive, saveIncomingMessage } = setup();
    saveIncomingMessage.mockResolvedValue({ status: 'SAVED' });
    const event = {
      sender: { id: '400' }, recipient: { id: '100' }, timestamp: createdTime * 1000,
      message: { mid: 'mid.1', text: 'Hello' },
    };
    await receive({ object: 'page', entry: [{ id: '100', time: createdTime, messaging: [event], standby: [
      event,
      { ...event, message: undefined },
      { ...event, message: { mid: 'mid.echo', is_echo: true } },
      { ...event, message: { mid: 'mid.other' }, recipient: { id: '200' } },
      { ...event, message: { mid: 'mid.page' }, sender: { id: '100' } },
      { ...event, message: { mid: 'mid.2', text: 'Standby' } },
    ] }] });
    expect(saveIncomingMessage.mock.calls.map(([input]) => [input.channel, input.metaMessageId])).toEqual([
      ['messaging', 'mid.1'], ['standby', 'mid.2'],
    ]);
  });
});
