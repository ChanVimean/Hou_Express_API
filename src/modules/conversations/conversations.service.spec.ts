import { BadRequestException, NotFoundException } from '@nestjs/common';
import { vi } from 'vitest';
import { CommunicationStatus, InboxAssignmentScope } from './dto/inbox-query.dto.js';
import { ConversationsService } from './conversations.service.js';
const permissions = ['inbox.view', 'inbox.reply'].map(slug => ({ permission: { slug } }));

function createService() {
  const prisma = {
    facebookPage: { findFirst: vi.fn().mockResolvedValue({ id: 'page-1', merchantId: null, connectionStatus: 'APPROVED', isActive: true }) },
    user: { findFirst: vi.fn().mockResolvedValue({ id: 'agent-1', role: { name: 'STAFF', permissions } }) },
    conversation: { findMany: vi.fn().mockResolvedValue([]), findFirst: vi.fn(), update: vi.fn() },
    message: {
      findFirst: vi.fn(), findMany: vi.fn(), groupBy: vi.fn().mockResolvedValue([]),
      updateMany: vi.fn(), count: vi.fn().mockResolvedValue(0),
    },
    messageSeenReceipt: {
      findUnique: vi.fn(), findUniqueOrThrow: vi.fn(), upsert: vi.fn(), updateMany: vi.fn(), createMany: vi.fn(),
    },
    $transaction: vi.fn(async (callback) => callback(prisma)),
  };
  const messagingPolicy = { describeMany: vi.fn().mockResolvedValue(new Map()) };
  const gateway = { emitConversationUpdated: vi.fn() };
  return { service: new ConversationsService(prisma as never, messagingPolicy as never, gateway as never), prisma, gateway };
}

const query = { assignment: InboxAssignmentScope.INBOX, communication: CommunicationStatus.ALL };

describe('ConversationsService Page authorization', () => {
  it.each(['PENDING', 'REJECTED'])('does not list or count %s merchant conversations', async (connectionStatus) => {
    const { service, prisma } = createService();
    prisma.user.findFirst.mockResolvedValue({ id: 'agent-1', role: { name: 'MERCHANT', permissions } });
    prisma.facebookPage.findFirst.mockResolvedValue({ merchantId: 'agent-1', connectionStatus, isActive: false });
    await expect(service.findByPage('page-1', 'agent-1', query)).rejects.toBeInstanceOf(NotFoundException);
    await expect(service.metrics('page-1', 'agent-1', query)).rejects.toBeInstanceOf(NotFoundException);
    expect(prisma.conversation.findMany).not.toHaveBeenCalled();
  });

  it.each([['MERCHANT', 'agent-1'], ['STAFF', null], ['CEO', undefined]])(
    'scopes direct conversation and message lookup for %s', async (role, merchantId) => {
      const { service, prisma } = createService();
      prisma.user.findFirst.mockResolvedValue({ id: 'agent-1', role: { name: role, permissions } });
      const page = { isActive: true, connectionStatus: 'APPROVED', ...(merchantId !== undefined ? { merchantId } : {}) };
      await expect(service.findMessages('guessed', 'agent-1')).rejects.toBeInstanceOf(NotFoundException);
      await expect(service.updateSalesStatus('guessed', 'CLOSE_WIN', 'agent-1')).rejects.toBeInstanceOf(NotFoundException);
      await expect(service.opened('guessed', 'message-1', 'agent-1')).rejects.toBeInstanceOf(NotFoundException);
      expect(prisma.conversation.findFirst).toHaveBeenCalledWith({ where: { id: 'guessed', page } });
      expect(prisma.message.findFirst).toHaveBeenCalledWith(expect.objectContaining({
        where: expect.objectContaining({ conversation: { page } }),
      }));
      expect(prisma.conversation.update).not.toHaveBeenCalled();
      expect(prisma.messageSeenReceipt.upsert).not.toHaveBeenCalled();
    },
  );
});

describe('ConversationsService inbox tracking', () => {
  it('counts unseen customer messages once even when several agents opened them', async () => {
    const customerSentAt = new Date();
    const conversation = {
      id: 'conversation-1', pageId: 'page-1', customerPsid: 'psid-1', customerName: null,
      customerProfilePic: null, status: 'OPEN', assignedAgentId: null, salesStatus: 'PENDING',
      salesStatusChangedAt: null, salesStatusChangedBy: null, lastMessage: 'Hello',
      lastMessageAt: customerSentAt, createdAt: customerSentAt,
      messages: [{
        id: 'message-2', sentAt: customerSentAt, firstSeenAt: null,
        seenReceipts: [{ openedAt: customerSentAt }],
      }],
    };
    const { service, prisma } = createService();
    prisma.conversation.findMany.mockResolvedValue([conversation]);
    prisma.message.groupBy.mockImplementation(async ({ where }: { where?: { senderType?: string } }) => {
      if (where?.senderType === 'CUSTOMER') {
        return [{ conversationId: 'conversation-1', _count: { _all: 2 } }];
      }
      return [];
    });
    const [listed] = await service.findByPage('page-1', 'agent-1', query);
    expect(listed.unseenMessageCount).toBe(2);
    expect(prisma.message.groupBy).toHaveBeenCalledWith(expect.objectContaining({
      where: expect.objectContaining({
        senderType: 'CUSTOMER',
        seenReceipts: { none: { seenAt: { not: null } } },
      }),
    }));
  });

  it('reopens an older customer message using the same receipt without marking it Seen', async () => {
    const { service, prisma, gateway } = createService();
    prisma.message.findFirst.mockImplementation(async ({ where }) =>
      where.id === 'message-1'
        ? { id: 'message-1', attachments: null, conversation: { pageId: 'page-1' } }
        : { id: 'message-newer' },
    );
    prisma.messageSeenReceipt.upsert.mockResolvedValue({
      messageId: 'message-1', agentId: 'agent-1', openedAt: new Date(), mediaPlayedAt: null, seenAt: null,
    });
    await service.opened('conversation-1', 'message-1', 'agent-1');
    await service.opened('conversation-1', 'message-1', 'agent-1');
    expect(prisma.messageSeenReceipt.upsert).toHaveBeenCalledTimes(2);
    for (const [query] of prisma.messageSeenReceipt.upsert.mock.calls) {
      expect(query).toMatchObject({
        where: { messageId_agentId: { messageId: 'message-1', agentId: 'agent-1' } },
        update: {},
      });
      expect(query.update).toEqual({});
    }
    expect(prisma.message.updateMany).not.toHaveBeenCalled();
    expect(gateway.emitConversationUpdated).toHaveBeenCalledWith(expect.objectContaining({ reason: 'COMMUNICATION' }));
  });

  it('counts Seen and Ignore independently and removes Ignore after a later reply', async () => {
    const firstSeenAt = new Date(Date.now() - 6 * 60_000);
    const customerSentAt = new Date(Date.now() - 10 * 60_000);
    const conversation = {
      id: 'conversation-1', pageId: 'page-1', customerPsid: 'psid-1', customerName: null,
      customerProfilePic: null, status: 'OPEN', assignedAgentId: null, salesStatus: 'PENDING',
      salesStatusChangedAt: null, salesStatusChangedBy: null, lastMessage: 'Hello',
      lastMessageAt: customerSentAt, createdAt: customerSentAt,
      messages: [{ id: 'message-1', sentAt: customerSentAt, firstSeenAt, seenReceipts: [{ openedAt: customerSentAt }] }],
    };
    const { service, prisma } = createService();
    prisma.conversation.findMany.mockResolvedValue([conversation]);
    expect((await service.metrics('page-1', 'agent-1', query)).communication)
      .toEqual({ all: 1, unread: 0, seen: 1, ignore: 1 });

    prisma.message.groupBy.mockResolvedValue([{ conversationId: 'conversation-1', _max: { sentAt: new Date() } }]);
    expect((await service.metrics('page-1', 'agent-1', query)).communication)
      .toEqual({ all: 1, unread: 0, seen: 1, ignore: 0 });
  });

  it('counts one Unread conversation for five customer messages when only the latest is unopened', async () => {
    const latestSentAt = new Date('2026-12-02T08:00:00.000Z');
    const conversation = {
      id: 'conversation-1', pageId: 'page-1', customerPsid: 'psid-1', customerName: 'Customer',
      customerProfilePic: null, status: 'OPEN', assignedAgentId: null, salesStatus: 'PENDING',
      salesStatusChangedAt: null, salesStatusChangedBy: null, lastMessage: 'fifth',
      lastMessageAt: latestSentAt, createdAt: latestSentAt,
      messages: [{ id: 'message-5', sentAt: latestSentAt, firstSeenAt: null, seenReceipts: [] }],
    };
    const { service, prisma } = createService();
    prisma.conversation.findMany.mockResolvedValue([conversation]);
    prisma.message.groupBy.mockImplementation(async (args: { _max?: unknown }) =>
      args._max ? [] : [{ conversationId: 'conversation-1', _count: { _all: 5 } }],
    );

    const metrics = await service.metrics('page-1', 'agent-1', query);
    const [listed] = await service.findByPage('page-1', 'agent-1', query);

    expect(metrics.communication.unread).toBe(1);
    expect(listed.unseenMessageCount).toBe(5);
    expect(listed.communicationStatus.unread).toBe(true);
    expect(prisma.conversation.findMany).toHaveBeenLastCalledWith(expect.objectContaining({
      select: expect.objectContaining({
        messages: expect.objectContaining({
          where: { senderType: 'CUSTOMER' },
          take: 1,
          orderBy: [{ sentAt: 'desc' }, { id: 'desc' }],
        }),
      }),
    }));
  });

  it('keeps Unread after conversations are opened until a valid Seen exists', async () => {
    const sentAt = new Date();
    const opened = (id: string) => ({
      id, pageId: 'page-1', customerPsid: id, customerName: null,
      customerProfilePic: null, status: 'OPEN', assignedAgentId: null, salesStatus: 'PENDING',
      salesStatusChangedAt: null, salesStatusChangedBy: null, lastMessage: 'Hello',
      lastMessageAt: sentAt, createdAt: sentAt,
      messages: [{
        id: `${id}-latest`, sentAt, firstSeenAt: null,
        seenReceipts: [],
      }],
    });
    const { service, prisma } = createService();
    prisma.conversation.findMany.mockResolvedValue([opened('conversation-1'), opened('conversation-2')]);
    const metrics = await service.metrics('page-1', 'agent-1', query);
    const listed = await service.findByPage('page-1', 'agent-1', {
      ...query,
      communication: CommunicationStatus.UNREAD,
    });
    expect(metrics.communication).toEqual({ all: 2, unread: 2, seen: 0, ignore: 0 });
    expect(listed).toHaveLength(2);
    expect(listed.every((row) => row.communicationStatus.unread)).toBe(true);
  });

  it('marks playable media Seen immediately when playback is reported', async () => {
    const { service, prisma, gateway } = createService();
    const sentAt = new Date();
    prisma.message.findFirst
      .mockResolvedValueOnce({
        id: 'message-voice', sentAt, attachments: [{ type: 'VOICE' }], conversation: { pageId: 'page-1' },
      })
      .mockResolvedValueOnce({ id: 'message-voice' });
    prisma.messageSeenReceipt.findUnique.mockResolvedValue(null);
    prisma.message.findMany.mockResolvedValue([
      { id: 'message-voice', attachments: [{ type: 'VOICE' }], seenReceipts: [{ mediaPlayedAt: sentAt, seenAt: sentAt }] },
      { id: 'message-audio', attachments: [{ type: 'audio' }], seenReceipts: [] },
    ]);
    prisma.messageSeenReceipt.findUniqueOrThrow.mockResolvedValue({
      messageId: 'message-voice', agentId: 'agent-1', openedAt: sentAt, mediaPlayedAt: sentAt, seenAt: sentAt,
    });
    await service.mediaPlayed('conversation-1', 'message-voice', 'agent-1');
    expect(prisma.messageSeenReceipt.createMany).toHaveBeenCalledWith({
      data: [expect.objectContaining({ agentId: 'agent-1', mediaPlayedAt: expect.any(Date), seenAt: expect.any(Date) })],
      skipDuplicates: true,
    });
    expect(prisma.messageSeenReceipt.updateMany).toHaveBeenCalledWith({
      where: { messageId: 'message-voice', agentId: 'agent-1', seenAt: null },
      data: { seenAt: expect.any(Date) },
    });
    expect(prisma.message.updateMany).toHaveBeenCalledWith({
      where: { id: { in: ['message-voice'] }, firstSeenAt: null }, data: { firstSeenAt: expect.any(Date) },
    });
    expect(gateway.emitConversationUpdated).toHaveBeenCalledWith(expect.objectContaining({
      unseenMessageCount: 0,
    }));
  });

  it('does not overwrite an earlier Seen receipt after another playback', async () => {
    const { service, prisma } = createService();
    const firstSeenAt = new Date('2026-12-02T01:00:00.000Z');
    prisma.message.findFirst
      .mockResolvedValueOnce({
        id: 'message-video', sentAt: firstSeenAt, attachments: [{ type: 'video' }], conversation: { pageId: 'page-1' },
      })
      .mockResolvedValueOnce({ id: 'message-video' });
    prisma.messageSeenReceipt.findUnique.mockResolvedValue({
      messageId: 'message-video', agentId: 'agent-1', openedAt: firstSeenAt, mediaPlayedAt: firstSeenAt, seenAt: firstSeenAt,
    });
    prisma.message.findMany.mockResolvedValue([
      { id: 'message-video', attachments: [{ type: 'video' }], seenReceipts: [{ mediaPlayedAt: firstSeenAt, seenAt: firstSeenAt }] },
    ]);
    prisma.messageSeenReceipt.findUniqueOrThrow.mockResolvedValue({
      messageId: 'message-video', agentId: 'agent-1', seenAt: firstSeenAt, mediaPlayedAt: firstSeenAt,
    });
    await service.mediaPlayed('conversation-1', 'message-video', 'agent-1');
    expect(prisma.messageSeenReceipt.updateMany).toHaveBeenCalledWith({
      where: { messageId: 'message-video', agentId: 'agent-1', seenAt: null },
      data: { seenAt: expect.any(Date) },
    });
    expect(prisma.message.updateMany).toHaveBeenCalledWith({
      where: { id: { in: ['message-video'] }, firstSeenAt: null }, data: { firstSeenAt: expect.any(Date) },
    });
  });

  it('skips the visibility delay after playable media has been played', async () => {
    const { service, prisma } = createService();
    prisma.message.findFirst.mockResolvedValue({
      id: 'message-1', sentAt: new Date(), attachments: [{ type: 'audio' }], conversation: { pageId: 'page-1' },
    });
    prisma.messageSeenReceipt.findUnique.mockResolvedValue({
      messageId: 'message-1', agentId: 'agent-1', openedAt: new Date(), mediaPlayedAt: new Date(), seenAt: null,
    });
    prisma.message.findMany.mockResolvedValue([
      { id: 'message-1', attachments: [{ type: 'audio' }], seenReceipts: [{ mediaPlayedAt: new Date(), seenAt: null }] },
    ]);
    prisma.messageSeenReceipt.findUniqueOrThrow.mockResolvedValue({ messageId: 'message-1', agentId: 'agent-1', seenAt: new Date() });
    await service.seen('conversation-1', 'message-1', 'agent-1');
    expect(prisma.messageSeenReceipt.updateMany).toHaveBeenCalled();
  });

  it('requires Play before marking playable media Seen', async () => {
    const { service, prisma } = createService();
    prisma.message.findFirst.mockResolvedValue({
      id: 'message-1', sentAt: new Date(), attachments: [{ type: 'audio' }], conversation: { pageId: 'page-1' },
    });
    prisma.messageSeenReceipt.findUnique.mockResolvedValue({
      messageId: 'message-1', agentId: 'agent-1', openedAt: new Date(Date.now() - 6_000), mediaPlayedAt: null, seenAt: null,
    });
    await expect(service.seen('conversation-1', 'message-1', 'agent-1')).rejects.toBeInstanceOf(BadRequestException);
    expect(prisma.messageSeenReceipt.updateMany).not.toHaveBeenCalled();
    expect(prisma.messageSeenReceipt.createMany).not.toHaveBeenCalled();
  });

  it('rejects Seen at 2499ms and accepts it at 2500ms', async () => {
    const { service, prisma, gateway } = createService();
    const openedAt = new Date('2026-12-02T01:00:00.000Z');
    const receipt = { messageId: 'message-1', agentId: 'agent-1', openedAt, mediaPlayedAt: null, seenAt: null };
    prisma.message.findFirst.mockResolvedValue({
      id: 'message-1', sentAt: openedAt, attachments: null, conversation: { pageId: 'page-1' },
    });
    prisma.message.findMany.mockResolvedValue([
      { id: 'message-1', attachments: null, seenReceipts: [receipt] },
    ]);
    prisma.messageSeenReceipt.findUnique.mockResolvedValue(receipt);
    const allowedAt = new Date(openedAt.getTime() + 2_500);
    prisma.messageSeenReceipt.findUniqueOrThrow.mockResolvedValue({ ...receipt, seenAt: allowedAt });
    vi.useFakeTimers({ toFake: ['Date'] });

    try {
      vi.setSystemTime(allowedAt.getTime() - 1);
      await expect(service.seen('conversation-1', 'message-1', 'agent-1')).rejects.toThrow(
        'Message must remain open for at least 2.5 seconds',
      );
      expect(prisma.messageSeenReceipt.updateMany).not.toHaveBeenCalled();
      expect(gateway.emitConversationUpdated).not.toHaveBeenCalled();

      vi.setSystemTime(allowedAt);
      await expect(service.seen('conversation-1', 'message-1', 'agent-1')).resolves.toMatchObject({ seenAt: allowedAt });
      expect(prisma.messageSeenReceipt.updateMany).toHaveBeenCalledTimes(1);
      expect(gateway.emitConversationUpdated).toHaveBeenCalledTimes(1);
    } finally {
      vi.useRealTimers();
    }
  });

  it('stores the first valid Seen time without overwriting another agent', async () => {
    const { service, prisma, gateway } = createService();
    const sentAt = new Date();
    prisma.message.findFirst.mockResolvedValue({
      id: 'message-1', sentAt, attachments: null, conversation: { pageId: 'page-1' },
    });
    prisma.message.findMany.mockResolvedValue([
      { id: 'message-1', attachments: null, seenReceipts: [{ openedAt: new Date(Date.now() - 6_000), mediaPlayedAt: null, seenAt: null }] },
    ]);
    prisma.messageSeenReceipt.findUnique.mockResolvedValue({
      messageId: 'message-1', agentId: 'agent-1', openedAt: new Date(Date.now() - 6_000), mediaPlayedAt: null, seenAt: null,
    });
    prisma.messageSeenReceipt.findUniqueOrThrow.mockResolvedValue({ messageId: 'message-1', agentId: 'agent-1', seenAt: new Date() });
    await service.seen('conversation-1', 'message-1', 'agent-1');
    expect(prisma.message.updateMany).toHaveBeenCalledWith({
      where: { id: { in: ['message-1'] }, firstSeenAt: null }, data: { firstSeenAt: expect.any(Date) },
    });
    expect(gateway.emitConversationUpdated).toHaveBeenCalledTimes(1);
    expect(gateway.emitConversationUpdated).toHaveBeenCalledWith(expect.objectContaining({ reason: 'COMMUNICATION' }));
  });

  it('upserts Seen receipts for earlier customer messages and skips agent and newer messages', async () => {
    const { service, prisma, gateway } = createService();
    const latestSentAt = new Date('2026-12-02T01:00:00.000Z');
    prisma.message.findFirst.mockResolvedValue({
      id: 'message-latest', sentAt: latestSentAt, attachments: null, conversation: { pageId: 'page-1' },
    });
    prisma.messageSeenReceipt.findUnique.mockResolvedValue({
      messageId: 'message-latest', agentId: 'agent-1', openedAt: new Date(Date.now() - 6_000), mediaPlayedAt: null, seenAt: null,
    });
    prisma.message.findMany.mockResolvedValue([
      { id: 'message-old', attachments: null, seenReceipts: [] },
      { id: 'message-latest', attachments: null, seenReceipts: [{ openedAt: new Date(Date.now() - 6_000), mediaPlayedAt: null, seenAt: null }] },
    ]);
    prisma.messageSeenReceipt.findUniqueOrThrow.mockResolvedValue({
      messageId: 'message-latest', agentId: 'agent-1', seenAt: latestSentAt,
    });
    await service.seen('conversation-1', 'message-latest', 'agent-1');
    expect(prisma.message.findMany).toHaveBeenCalledWith(expect.objectContaining({
      where: expect.objectContaining({
        senderType: 'CUSTOMER',
        OR: [
          { sentAt: { lt: latestSentAt } },
          { sentAt: latestSentAt, id: { lte: 'message-latest' } },
        ],
      }),
    }));
    expect(prisma.messageSeenReceipt.createMany).toHaveBeenCalledWith({
      data: [{ messageId: 'message-old', agentId: 'agent-1', openedAt: expect.any(Date), seenAt: expect.any(Date) }],
      skipDuplicates: true,
    });
    expect(prisma.messageSeenReceipt.updateMany).toHaveBeenCalledWith({
      where: { agentId: 'agent-1', messageId: { in: ['message-old', 'message-latest'] }, seenAt: null },
      data: { seenAt: expect.any(Date) },
    });
    expect(gateway.emitConversationUpdated).toHaveBeenCalledTimes(1);
  });

  it('leaves unplayed audio or voice unseen for that agent while marking other eligible messages', async () => {
    const { service, prisma } = createService();
    const latestSentAt = new Date();
    prisma.message.findFirst.mockResolvedValue({
      id: 'message-text', sentAt: latestSentAt, attachments: null, conversation: { pageId: 'page-1' },
    });
    prisma.messageSeenReceipt.findUnique.mockResolvedValue({
      messageId: 'message-text', agentId: 'agent-2', openedAt: new Date(Date.now() - 6_000), mediaPlayedAt: null, seenAt: null,
    });
    prisma.message.findMany.mockResolvedValue([
      { id: 'message-voice', attachments: [{ type: 'voice' }], seenReceipts: [{ openedAt: new Date(), mediaPlayedAt: null, seenAt: null }] },
      { id: 'message-audio', attachments: [{ type: 'audio' }], seenReceipts: [] },
      { id: 'message-played', attachments: [{ type: 'video' }], seenReceipts: [{ openedAt: new Date(), mediaPlayedAt: new Date(), seenAt: null }] },
      { id: 'message-text', attachments: null, seenReceipts: [{ openedAt: new Date(Date.now() - 6_000), mediaPlayedAt: null, seenAt: null }] },
    ]);
    prisma.messageSeenReceipt.findUniqueOrThrow.mockResolvedValue({ messageId: 'message-text', agentId: 'agent-2', seenAt: latestSentAt });
    await service.seen('conversation-1', 'message-text', 'agent-2');
    expect(prisma.messageSeenReceipt.createMany).not.toHaveBeenCalled();
    expect(prisma.messageSeenReceipt.updateMany).toHaveBeenCalledWith({
      where: { agentId: 'agent-2', messageId: { in: ['message-played', 'message-text'] }, seenAt: null },
      data: { seenAt: expect.any(Date) },
    });
    expect(prisma.message.updateMany).toHaveBeenCalledWith({
      where: { id: { in: ['message-played', 'message-text'] }, firstSeenAt: null },
      data: { firstSeenAt: expect.any(Date) },
    });
  });

  it('does not mark a concurrent newer customer message Seen', async () => {
    const { service, prisma } = createService();
    const trackedSentAt = new Date('2026-12-02T01:00:00.000Z');
    prisma.message.findFirst.mockResolvedValue({
      id: 'message-tracked', sentAt: trackedSentAt, attachments: null, conversation: { pageId: 'page-1' },
    });
    prisma.messageSeenReceipt.findUnique.mockResolvedValue({
      messageId: 'message-tracked', agentId: 'agent-1', openedAt: new Date(Date.now() - 6_000), mediaPlayedAt: null, seenAt: null,
    });
    prisma.message.findMany.mockResolvedValue([
      { id: 'message-tracked', attachments: null, seenReceipts: [{ openedAt: new Date(Date.now() - 6_000), mediaPlayedAt: null, seenAt: null }] },
    ]);
    prisma.messageSeenReceipt.findUniqueOrThrow.mockResolvedValue({
      messageId: 'message-tracked', agentId: 'agent-1', seenAt: trackedSentAt,
    });
    await service.seen('conversation-1', 'message-tracked', 'agent-1');
    const where = prisma.message.findMany.mock.calls[0][0].where;
    expect(where.OR[0]).toEqual({ sentAt: { lt: trackedSentAt } });
    expect(where.OR[1]).toEqual({ sentAt: trackedSentAt, id: { lte: 'message-tracked' } });
    expect(prisma.messageSeenReceipt.updateMany.mock.calls[0][0].where.messageId.in).not.toContain('message-newer');
  });

  it('records the agent and server time when sales status changes', async () => {
    const { service, prisma, gateway } = createService();
    prisma.conversation.findFirst.mockResolvedValue({ id: 'conversation-1', pageId: 'page-1' });
    prisma.conversation.update.mockResolvedValue({ id: 'conversation-1', salesStatus: 'CLOSE_WIN' });
    await service.updateSalesStatus('conversation-1', 'CLOSE_WIN', 'agent-1');
    expect(prisma.conversation.update).toHaveBeenCalledWith(expect.objectContaining({
      data: expect.objectContaining({ salesStatus: 'CLOSE_WIN', salesStatusChangedById: 'agent-1', salesStatusChangedAt: expect.any(Date) }),
    }));
    expect(gateway.emitConversationUpdated).toHaveBeenCalledWith(expect.objectContaining({ reason: 'SALES_STATUS' }));
  });
});
