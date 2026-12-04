import { MessagesService } from './messages.service.js';
import { ForbiddenException } from '@nestjs/common';
import { vi } from 'vitest';

describe('MessagesService', () => {
  const makeService = (
    agentId = 'agent-a',
    options: { role?: string; permissions?: Array<{ permission: { slug: string } }> } = {},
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
      message: { create: vi.fn().mockResolvedValue(createdMessage) },
      conversation: { updateMany: vi.fn().mockResolvedValue({ count: 1 }) },
    };
    const prisma = {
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
          page: { id: 'page-1', metaPageId: 'meta-page-1', isActive: true },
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
});
