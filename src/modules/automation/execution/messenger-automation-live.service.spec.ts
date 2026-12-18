import { Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { FacebookSendService } from '../../facebook/messaging/facebook-send.service.js';
import { MessagingPolicyService } from '../../facebook/messaging/messaging-policy.service.js';
import {
  messengerAutomationMessage,
  MessengerAutomationScope,
} from './messenger-automation-live.service.js';

describe('controlled Messenger automation', () => {
  const options = [{ id: 'yes', label: 'Yes', payload: 'scoped-action' }];

  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it('encodes the four supported Meta message shapes', () => {
    expect(
      messengerAutomationMessage({ type: 'text', text: 'Welcome' }),
    ).toEqual({ text: 'Welcome' });
    expect(
      messengerAutomationMessage({
        type: 'media',
        mediaType: 'image',
        url: 'https://example.com/a.jpg',
      }),
    ).toEqual({
      attachment: {
        type: 'image',
        payload: { url: 'https://example.com/a.jpg' },
      },
    });
    expect(
      messengerAutomationMessage({
        type: 'quick-replies',
        prompt: 'Choose',
        options,
      }),
    ).toEqual({
      text: 'Choose',
      quick_replies: [
        { content_type: 'text', title: 'Yes', payload: 'scoped-action' },
      ],
    });
    expect(
      messengerAutomationMessage({
        type: 'buttons',
        prompt: 'Choose',
        options,
      }),
    ).toEqual({
      attachment: {
        type: 'template',
        payload: {
          template_type: 'button',
          text: 'Choose',
          buttons: [
            { type: 'postback', title: 'Yes', payload: 'scoped-action' },
          ],
        },
      },
    });
  });

  it('scopes dynamic multi-Page delivery only when globally enabled', () => {
    const config = new ConfigService({ MESSENGER_AUTOMATION_ENABLED: 'true' });
    const scope = new MessengerAutomationScope(config, {} as never);
    expect(scope.allows({ metaPageId: 'page-a' }, 'c1')).toBe(true);
    expect(scope.allows({ metaPageId: 'page-b' }, 'c2')).toBe(true);
    expect(
      new MessengerAutomationScope(
        new ConfigService({ MESSENGER_AUTOMATION_ENABLED: 'false' }),
        {} as never,
      ).allows({ metaPageId: 'page-a' }, 'c1'),
    ).toBe(false);
  });

  it('keeps optional test mode restricted to its Page and conversation allowlist', () => {
    const scope = new MessengerAutomationScope(
      new ConfigService({
        MESSENGER_AUTOMATION_ENABLED: 'true',
        MESSENGER_AUTOMATION_TEST_MODE: 'true',
        MESSENGER_AUTOMATION_TEST_PAGE_ID: 'page-a',
        MESSENGER_AUTOMATION_TEST_CONVERSATION_IDS: 'c1, c2,c1',
      }),
      {} as never,
    );
    expect(scope.testConversationIds).toEqual(['c1', 'c2']);
    expect(scope.allows({ metaPageId: 'page-a' }, 'c1')).toBe(true);
    expect(scope.allows({ metaPageId: 'page-a' }, 'c3')).toBe(false);
    expect(scope.allows({ metaPageId: 'page-b' }, 'c1')).toBe(false);
  });

  it('resolves independent eligible Page scopes and excludes disabled or paused Pages', async () => {
    const findMany = vi.fn().mockResolvedValue([
      {
        id: 'page-a',
        metaPageId: 'meta-a',
        automationSettings: { enabled: true, pausedAt: null },
      },
      {
        id: 'page-b',
        metaPageId: 'meta-b',
        automationSettings: { enabled: true, pausedAt: null },
      },
      {
        id: 'page-c',
        metaPageId: 'meta-c',
        automationSettings: { enabled: false, pausedAt: null },
      },
      {
        id: 'page-d',
        metaPageId: 'meta-d',
        automationSettings: { enabled: true, pausedAt: new Date() },
      },
    ]);
    const scope = new MessengerAutomationScope(
      new ConfigService({ MESSENGER_AUTOMATION_ENABLED: 'true' }),
      { facebookPage: { findMany } } as never,
    );
    await expect(scope.resolve()).resolves.toEqual([
      { pageId: 'page-a', metaPageId: 'meta-a' },
      { pageId: 'page-b', metaPageId: 'meta-b' },
    ]);
    expect(findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({
          isActive: true,
          connectionStatus: 'APPROVED',
          pageAccessTokenEncrypted: { not: null },
        }),
      }),
    );
  });

  it('requires ownership and a standard window even when HUMAN_AGENT is enabled', async () => {
    const now = new Date('2026-01-01T12:00:00Z');
    const findFirst = vi
      .fn()
      .mockResolvedValue({ sentAt: new Date('2026-01-01T11:00:00Z') });
    const policy = new MessagingPolicyService(
      { message: { findFirst } } as never,
      new ConfigService({
        FACEBOOK_HUMAN_AGENT_ENABLED: 'true',
        FACEBOOK_HUMAN_AGENT_ACCESS_VERIFIED: 'true',
      }),
    );
    const input = {
      agentId: 'automation',
      conversationId: 'c1',
      purpose: 'automated' as const,
      now,
    };
    await expect(policy.resolve(input)).resolves.toMatchObject({
      canSend: false,
      reason: 'FACEBOOK_THREAD_CONTROL_REQUIRED',
    });
    await expect(
      policy.resolve({ ...input, threadOwnerVerified: true }),
    ).resolves.toMatchObject({
      canSend: true,
      messaging: { messaging_type: 'RESPONSE' },
    });
    findFirst.mockResolvedValue({ sentAt: new Date('2025-12-31T11:00:00Z') });
    await expect(
      policy.resolve({ ...input, threadOwnerVerified: true }),
    ).resolves.toMatchObject({ canSend: false, messaging: null });
  });

  it('uses a read-only ownership request and sends only after the dispatch gate', async () => {
    const service = new FacebookSendService(
      new ConfigService({ FACEBOOK_GRAPH_VERSION: 'v27.0', META_APP_ID: '42' }),
      { resolve: vi.fn().mockResolvedValue('fixture') } as never,
    );
    const fetch = vi
      .fn()
      .mockResolvedValueOnce(
        Response.json({ data: [{ thread_owner: { app_id: '42' } }] }),
      )
      .mockResolvedValueOnce(Response.json({ message_id: 'mid.confirmed' }))
      .mockResolvedValueOnce(
        Response.json({ error: {
          code: 2, message: `Media fetch failed: https://media.example.com/path?signature=${'a'.repeat(64)}`,
        } }, { status: 500 }),
      )
      .mockResolvedValueOnce(
        Response.json({ error: { code: 4 } }, { status: 429 }),
      );
    vi.stubGlobal('fetch', fetch);
    await expect(service.ownsMessengerThread('100', '200')).resolves.toBe(true);
    const message = {
      pageMetaId: '100',
      customerPsid: '200',
      message: { text: 'Hello' },
    };
    await expect(
      service.sendAutomationMessage({ ...message, dispatch: async () => null }),
    ).resolves.toEqual({ kind: 'blocked' });
    expect(fetch).toHaveBeenCalledTimes(1);
    const input = {
      ...message,
      dispatch: (start: () => Promise<Response>) => start(),
    };
    await expect(service.sendAutomationMessage(input)).resolves.toEqual({
      kind: 'sent',
      messageId: 'mid.confirmed',
    });
    expect(fetch.mock.calls[1][0]).toBe(
      'https://graph.facebook.com/v27.0/100/messages',
    );
    expect(JSON.parse(fetch.mock.calls[1][1].body)).toEqual({
      messaging_type: 'RESPONSE',
      recipient: { id: '200' },
      message: { text: 'Hello' },
    });
    const log = vi.spyOn(Logger.prototype, 'error').mockImplementation(() => {});
    await expect(service.sendAutomationMessage(input)).resolves.toEqual({
      kind: 'unknown',
    });
    expect(log).toHaveBeenCalledWith(expect.stringContaining('signature=[redacted]'));
    expect(JSON.stringify(log.mock.calls)).not.toContain('a'.repeat(64));
    await expect(service.sendAutomationMessage(input)).resolves.toEqual({
      kind: 'retryable',
    });
  });
});
