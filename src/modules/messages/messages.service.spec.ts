import { MessagesService } from './messages.service.js';
import { ForbiddenException, NotFoundException } from '@nestjs/common';
import { vi } from 'vitest';
import { ConfigService } from '@nestjs/config';
import { FacebookPageCredentialService } from '../facebook/pages/facebook-page-credential.service.js';
import { FacebookSendService } from '../facebook/messaging/facebook-send.service.js';
import { encryptPageToken } from '../facebook/pages/facebook-token-crypto.js';
import { MessagingPolicyService } from '../facebook/messaging/messaging-policy.service.js';

describe('MessagesService', () => {
  const companyPage = { id: 'page-1', metaPageId: 'meta-page-1', isActive: true, merchantId: null, connectionStatus: 'APPROVED' };
  const makeService = (
    agentId = 'agent-a',
    options: {
      role?: string; permissions?: Array<{ permission: { slug: string } }>;
      page?: { merchantId: string | null; connectionStatus: string; isActive: boolean };
    } = {},
  ) => {
    const roleName = options.role ?? 'ADMIN';
    const permissions =
      options.permissions
      ?? [{ permission: { slug: 'inbox.reply' } }];
    const createdMessage = {
      id: 'message-1',
      conversationId: 'conversation-1',
      metaMessageId: 'mid.1',
      senderType: 'AGENT',
      senderId: 'meta-page-1',
      agentId,
      text: 'Hello customer',
      attachments: null,
      sentAt: new Date(),
      agent: { id: agentId, name: 'Agent' },
    };
    const tx = {
      facebookPage: { findUnique: vi.fn().mockResolvedValue({ ...companyPage, ...options.page }) },
      message: { create: vi.fn().mockResolvedValue(createdMessage) },
      conversation: { updateMany: vi.fn().mockResolvedValue({ count: 1 }) },
    };
    const prisma = {
      message: { findFirst: vi.fn() },
      facebookPage: { findUnique: vi.fn(), count: vi.fn().mockResolvedValue(0) },
      user: {
        findUnique: vi.fn().mockResolvedValue({
          id: agentId,
          status: 1,
          role: {
            name: roleName,
            permissions,
          },
        }),
      },
      conversation: {
        findUnique: vi.fn().mockResolvedValue({
          id: 'conversation-1',
          pageId: 'page-1',
          customerPsid: 'customer-1',
          status: 'OPEN',
          page: { ...companyPage, ...options.page },
        }),
      },
      $transaction: vi.fn(async (callback) => callback(tx)),
    };
    const gateway = { emitNewMessage: vi.fn(), emitConversationUpdated: vi.fn() };
    const facebookSend = {
      sendMessage: vi.fn().mockResolvedValue({ message_id: 'mid.1' }),
    };
    const messagingPolicy = {
      requireManualReply: vi.fn().mockResolvedValue({
        messaging: { messaging_type: 'RESPONSE' },
        canSend: true,
        mode: 'STANDARD',
      }),
    };
    const imageStorage = {};
    return {
      service: new MessagesService(
        prisma as never,
        gateway as never,
        {} as never,
        facebookSend as never,
        imageStorage as never,
        {} as never,
        messagingPolicy as never,
      ),
      messagingPolicy,
      prisma,
      tx,
      gateway,
      facebookSend,
      imageStorage,
      createdMessage,
    };
  };

  it.each([
    ['MERCHANT', 'agent-a', 'PENDING', false],
    ['MERCHANT', 'agent-a', 'REJECTED', false],
    ['MERCHANT', 'agent-a', 'PENDING', true],
    ['MERCHANT', 'agent-a', 'APPROVED', false],
    ['MERCHANT', 'other-merchant', 'APPROVED', true],
    ['MERCHANT', null, 'APPROVED', true],
    ['STAFF', 'agent-a', 'APPROVED', true],
    ['STAFF', 'other-merchant', 'APPROVED', true],
    ['UNRECOGNIZED', null, 'APPROVED', true],
  ] as const)('denies text and media to %s for Page owner %s in %s (active %s)', async (role, merchantId, connectionStatus, isActive) => {
    const { service, facebookSend, prisma } = makeService('agent-a', { role, page: { merchantId, connectionStatus, isActive } });
    await expect(service.sendMessage('conversation-1', { text: 'Reply' }, 'agent-a')).rejects.toBeInstanceOf(NotFoundException);
    await expect(service.sendAttachments('conversation-1', [], { type: 'image' }, 'agent-a')).rejects.toBeInstanceOf(NotFoundException);
    await expect(service.getAuthorizedConversation('conversation-1', 'agent-a', { allowClosed: true })).rejects.toBeInstanceOf(NotFoundException);
    expect(prisma.$transaction).not.toHaveBeenCalled();
    expect(facebookSend.sendMessage).not.toHaveBeenCalled();
  });

  it('rejects a missing actor ID before querying for a user', async () => {
    const { service, prisma } = makeService();
    await expect(service.getAuthorizedConversation('conversation-1', '')).rejects.toBeInstanceOf(ForbiddenException);
    expect(prisma.user.findUnique).not.toHaveBeenCalled();
  });

  it.each([['MERCHANT', 'agent-a'], ['CEO', 'other-merchant']])('allows %s to send on an approved Page', async (role, merchantId) => {
    const { service, createdMessage } = makeService('agent-a', { role, page: { merchantId, connectionStatus: 'APPROVED', isActive: true } });
    await expect(service.sendMessage('conversation-1', { text: 'Reply' }, 'agent-a')).resolves.toEqual(createdMessage);
  });

  it.each(['PENDING', 'REJECTED', 'APPROVED'])('ignores incoming text and attachments for an inactive %s merchant Page', async (connectionStatus) => {
    const page = { merchantId: 'agent-a', connectionStatus, isActive: false };
    const { service, prisma, tx, gateway } = makeService('agent-a', { page });
    prisma.facebookPage.findUnique.mockResolvedValue(page);
    const message = { channel: 'messaging' as const, metaPageId: 'meta-page-1', customerPsid: 'customer-1', metaMessageId: 'mid.1', sentAt: new Date() };
    await expect(service.saveIncomingMessage({ ...message, text: 'Hello' })).resolves.toEqual({ status: 'IGNORED' });
    await expect(service.saveIncomingMessage({ ...message, channel: 'standby', text: 'Hello' })).resolves.toEqual({ status: 'IGNORED' });
    await expect(service.saveIncomingMessage({ ...message, attachments: [{ type: 'image', payload: { url: 'https://example.invalid' } }] })).resolves.toEqual({ status: 'IGNORED' });
    expect(tx.message.create).not.toHaveBeenCalled();
    expect(gateway.emitNewMessage).not.toHaveBeenCalled();
  });

  it('persists the authenticated agent, Meta message ID, and emits after commit', async () => {
    const { service, tx, gateway, facebookSend, createdMessage } = makeService(
      'agent-a',
    );

    await expect(
      service.sendMessage('conversation-1', { text: ' Hello customer ' }, 'agent-a'),
    ).resolves.toEqual(createdMessage);

    expect(facebookSend.sendMessage).toHaveBeenCalledWith({
      pageMetaId: 'meta-page-1',
      customerPsid: 'customer-1',
      text: 'Hello customer',
      messaging: { messaging_type: 'RESPONSE' },
    });
    expect(tx.message.create.mock.calls[0][0].data).toMatchObject({
      agentId: 'agent-a',
      metaMessageId: 'mid.1',
      senderType: 'AGENT',
      senderId: 'meta-page-1',
    });
    expect(gateway.emitNewMessage).toHaveBeenCalledWith({
      pageId: 'page-1',
      conversationId: 'conversation-1',
      messageId: 'message-1',
    });
  });

  it('records the actual second authenticated agent, not request-controlled data', async () => {
    const { service, tx } = makeService('agent-b');

    await service.sendMessage('conversation-1', { text: 'Hello customer' }, 'agent-b');

    expect(tx.message.create.mock.calls[0][0].data.agentId).toBe('agent-b');
  });

  it('rejects admin without an inbox reply permission', async () => {
    const { service, facebookSend } = makeService('agent-a', { role: 'ADMIN', permissions: [] });

    await expect(
      service.sendMessage('conversation-1', { text: 'Hello customer' }, 'agent-a'),
    ).rejects.toBeInstanceOf(ForbiddenException);
    expect(facebookSend.sendMessage).not.toHaveBeenCalled();
  });

  it('rejects staff without an inbox reply permission', async () => {
    const { service, facebookSend } = makeService('agent-a', { role: 'STAFF', permissions: [] });

    await expect(
      service.sendMessage('conversation-1', { text: 'Hello customer' }, 'agent-a'),
    ).rejects.toBeInstanceOf(ForbiddenException);
    expect(facebookSend.sendMessage).not.toHaveBeenCalled();
  });

  it('allows staff with inbox.reply permission to send messages', async () => {
    const { service, facebookSend } = makeService('agent-a', {
      role: 'STAFF',
      permissions: [{ permission: { slug: 'inbox.reply' } }],
    });

    await service.sendMessage('conversation-1', { text: 'Hello customer' }, 'agent-a');
    expect(facebookSend.sendMessage).toHaveBeenCalled();
  });

  it('does not persist a message when Facebook rejects it', async () => {
    const { service, prisma, facebookSend } = makeService();
    facebookSend.sendMessage.mockRejectedValueOnce(new Error('facebook rejected'));

    await expect(
      service.sendMessage('conversation-1', { text: 'Hello customer' }, 'agent-a'),
    ).rejects.toThrow('facebook rejected');
    expect(prisma.$transaction).not.toHaveBeenCalled();
  });

  it('does not let the request choose a messaging tag', async () => {
    const { service, facebookSend } = makeService();

    await service.sendMessage(
      'conversation-1',
      { text: 'Hello customer', messaging_type: 'MESSAGE_TAG', tag: 'HUMAN_AGENT' } as never,
      'agent-a',
    );

    expect(facebookSend.sendMessage).toHaveBeenCalledWith(expect.objectContaining({
      messaging: { messaging_type: 'RESPONSE' },
    }));
  });

  describe('Facebook messaging policy and Send API', () => {
    const now = new Date('2026-12-08T12:00:00Z');
    const hour = 60 * 60 * 1000;

    function setup(ageMs: number, enabled = true) {
      vi.useFakeTimers({ toFake: ['Date'] });
      vi.setSystemTime(now);
      const { prisma, tx, gateway } = makeService();
      const key = Buffer.alloc(32).toString('base64');
      const config = new ConfigService({
        NODE_ENV: 'development',
        FACEBOOK_HUMAN_AGENT_ENABLED: String(enabled),
        FACEBOOK_GRAPH_VERSION: 'v26.0',
        FACEBOOK_TOKEN_ENCRYPTION_KEY: key,
        META_PAGE_ACCESS_TOKEN: 'legacy-token',
      });
      prisma.message.findFirst.mockResolvedValue({ sentAt: new Date(now.getTime() - ageMs) });
      prisma.facebookPage.findUnique.mockResolvedValue({
        ...companyPage,
        isActive: true,
        pageAccessTokenEncrypted: encryptPageToken('selected-page-token', key),
      });
      const credentials = new FacebookPageCredentialService(prisma as never, config);
      const sender = new FacebookSendService(config, credentials);
      const policy = new MessagingPolicyService(prisma as never, config);
      const service = new MessagesService(prisma as never, gateway as never, {} as never, sender, {} as never, {} as never, policy);
      const fetchMeta = vi.fn().mockResolvedValue(Response.json({ message_id: 'mid.1' }));
      vi.stubGlobal('fetch', fetchMeta);
      return { prisma, tx, fetchMeta, reply: () => service.sendMessage('conversation-1', { text: 'Hello customer' }, 'agent-a') };
    }

    afterEach(() => {
      vi.useRealTimers();
      vi.unstubAllGlobals();
    });

    it.each([
      [24 * hour - 1, { messaging_type: 'RESPONSE' }],
      [24 * hour, { messaging_type: 'MESSAGE_TAG', tag: 'HUMAN_AGENT' }],
      [168 * hour - 1, { messaging_type: 'MESSAGE_TAG', tag: 'HUMAN_AGENT' }],
    ])('sends and persists a reply at customer message age %i ms', async (ageMs, messaging) => {
      const { prisma, tx, fetchMeta, reply } = setup(ageMs);

      await expect(reply()).resolves.toMatchObject({ metaMessageId: 'mid.1' });

      expect(prisma.message.findFirst).toHaveBeenCalledWith({
        where: { conversationId: 'conversation-1', senderType: 'CUSTOMER' },
        orderBy: { sentAt: 'desc' },
        select: { sentAt: true },
      });
      expect(prisma.facebookPage.findUnique).toHaveBeenCalledWith(expect.objectContaining({
        where: { metaPageId: 'meta-page-1' },
      }));
      expect(fetchMeta).toHaveBeenCalledWith('https://graph.facebook.com/v26.0/meta-page-1/messages', expect.objectContaining({
        headers: expect.objectContaining({ Authorization: 'Bearer selected-page-token' }),
      }));
      expect(JSON.parse(fetchMeta.mock.calls[0][1].body)).toEqual({
        recipient: { id: 'customer-1' }, ...messaging, message: { text: 'Hello customer' },
      });
      expect(tx.message.create.mock.calls[0][0].data.metaMessageId).toBe('mid.1');
    });

    it.each([
      [168 * hour, true, 'FACEBOOK_HUMAN_AGENT_WINDOW_EXPIRED'],
      [25 * hour, false, 'FACEBOOK_HUMAN_AGENT_DISABLED'],
    ])('rejects an ineligible reply at customer message age %i ms', async (ageMs, enabled, errorCode) => {
      const { prisma, fetchMeta, reply } = setup(ageMs, enabled);

      await expect(reply()).rejects.toMatchObject({ errorCode });
      expect(fetchMeta).not.toHaveBeenCalled();
      expect(prisma.$transaction).not.toHaveBeenCalled();
    });

    it('requires a token stored for the selected Page for Human Agent', async () => {
      const { prisma, fetchMeta, reply } = setup(25 * hour);
      prisma.facebookPage.findUnique.mockResolvedValue({ isActive: true, pageAccessTokenEncrypted: null });

      await expect(reply()).rejects.toMatchObject({ errorCode: 'FACEBOOK_PAGE_NOT_CONNECTED' });
      expect(fetchMeta).not.toHaveBeenCalled();
    });

    it.each([
      [10, 2534044, 'FACEBOOK_HUMAN_AGENT_PERMISSION_REQUIRED'],
      [100, 2018276, 'FACEBOOK_HUMAN_AGENT_PERMISSION_REQUIRED'],
      [10, 2534022, 'FACEBOOK_HUMAN_AGENT_WINDOW_EXPIRED'],
    ])('reports Meta rejection %i / %i', async (code, error_subcode, errorCode) => {
      const { prisma, fetchMeta, reply } = setup(25 * hour);
      fetchMeta.mockResolvedValue(Response.json({ error: { code, error_subcode } }, { status: 400 }));

      await expect(reply()).rejects.toMatchObject({ errorCode });
      expect(prisma.$transaction).not.toHaveBeenCalled();
    });
  });
});
