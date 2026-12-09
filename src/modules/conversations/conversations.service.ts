import { BadRequestException, Injectable, NotFoundException } from '@nestjs/common';
import { PrismaService } from '../../database/prisma.service.js';
import { SalesStatus } from '../../generated/prisma/enums.js';
import { ChatGateway } from '../chat/chat.gateway.js';
import { inboxPageFilter, requireActivePage, requirePageActor, type PageActor } from '../facebook/facebook-page-access.js';
import { MessagingPolicyService } from '../facebook/messaging-policy.service.js';
import { CommunicationStatus, InboxAssignmentScope, InboxQueryDto } from './dto/inbox-query.dto.js';
import { MessagesQueryDto } from './dto/messages-query.dto.js';

const SEEN_DELAY_MS = 5_000;
const IGNORE_DELAY_MS = 5 * 60_000;

@Injectable()
export class ConversationsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly messagingPolicy: MessagingPolicyService,
    private readonly chatGateway: ChatGateway,
  ) {}

  async findByPage(pageId: string, agentId: string, query: InboxQueryDto) {
    const actor = await requirePageActor(this.prisma, agentId);
    await requireActivePage(this.prisma, pageId, actor);
    const snapshots = await this.loadSnapshots(pageId, actor, query);
    const filtered = snapshots.filter(({ communicationStatus }) =>
      query.communication === CommunicationStatus.ALL
        || communicationStatus[query.communication.toLowerCase() as 'unread' | 'seen' | 'ignore'],
    ).slice(0, 100);
    const policies = await this.messagingPolicy.describeMany(filtered.map(({ conversation }) => conversation.id));

    const unseenByConversation = await this.countUnseenCustomerMessages(
      filtered.map(({ conversation }) => conversation.id),
    );
    return filtered.map(({ conversation, latestCustomerMessage, communicationStatus }) => {
      const policy = policies.get(conversation.id);
      return {
        ...conversation,
        unseenMessageCount: unseenByConversation.get(conversation.id) ?? 0,
        latestCustomerMessage,
        communicationStatus,
        messagingPolicy: policy ? {
          mode: policy.mode,
          canSend: policy.canSend,
          lastCustomerMessageAt: policy.lastCustomerMessageAt,
          standardExpiresAt: policy.standardExpiresAt,
          humanAgentExpiresAt: policy.humanAgentExpiresAt,
          humanAgentEnabled: policy.humanAgentEnabled,
          requiresManualSupportReply: policy.requiresManualSupportReply,
          reason: policy.reason,
        } : null,
      };
    });
  }

  async metrics(pageId: string, agentId: string, query: InboxQueryDto) {
    const actor = await requirePageActor(this.prisma, agentId);
    await requireActivePage(this.prisma, pageId, actor);
    const snapshots = await this.loadSnapshots(pageId, actor, {
      assignment: query.assignment,
      communication: CommunicationStatus.ALL,
    });
    const communicationSource = query.salesStatus
      ? snapshots.filter(({ conversation }) => conversation.salesStatus === query.salesStatus)
      : snapshots;
    const salesSource = query.communication === CommunicationStatus.ALL
      ? snapshots
      : snapshots.filter(({ communicationStatus }) =>
        communicationStatus[query.communication.toLowerCase() as 'unread' | 'seen' | 'ignore'],
      );
    const communication = { all: communicationSource.length, unread: 0, seen: 0, ignore: 0 };
    const sales: Record<SalesStatus, number> = { CLOSE_WIN: 0, CLOSE_LOST: 0, PENDING: 0, NOT_QUALIFIED: 0 };
    for (const snapshot of communicationSource) {
      if (snapshot.communicationStatus.unread) communication.unread++;
      if (snapshot.communicationStatus.seen) communication.seen++;
      if (snapshot.communicationStatus.ignore) communication.ignore++;
    }
    for (const snapshot of salesSource) {
      sales[snapshot.conversation.salesStatus]++;
    }
    return { communication, sales };
  }

  async findMessages(conversationId: string, agentId: string, query: MessagesQueryDto = new MessagesQueryDto()) {
    const actor = await requirePageActor(this.prisma, agentId);
    const conversation = await this.prisma.conversation.findFirst({ where: { id: conversationId, page: inboxPageFilter(actor) } });
    if (!conversation) throw new NotFoundException('Conversation not found');
    const beforeSentAt = query.beforeSentAt ? new Date(query.beforeSentAt) : undefined;
    const messages = await this.prisma.message.findMany({
      where: {
        conversationId,
        ...(beforeSentAt ? {
          OR: [
            { sentAt: { lt: beforeSentAt } },
            ...(query.beforeId ? [{ sentAt: beforeSentAt, id: { lt: query.beforeId } }] : []),
          ],
        } : {}),
      },
      select: {
        id: true, conversationId: true, metaMessageId: true, senderType: true,
        senderId: true, agentId: true, text: true, attachments: true, sentAt: true,
        firstSeenAt: true,
        agent: { select: { id: true, name: true } },
        seenReceipts: {
          select: {
            openedAt: true, mediaPlayedAt: true, seenAt: true,
            agent: { select: { id: true, name: true } },
          },
          orderBy: { seenAt: 'asc' },
        },
      },
      orderBy: [{ sentAt: 'desc' }, { id: 'desc' }],
      take: query.limit,
    });
    return messages.reverse().map((message) => ({
      ...message,
      isUnseen: message.senderType === 'CUSTOMER'
        && !message.seenReceipts.some((receipt) => receipt.seenAt !== null),
    }));
  }

  async findOldestUnseen(conversationId: string, agentId: string) {
    const actor = await requirePageActor(this.prisma, agentId);
    const message = await this.prisma.message.findFirst({
      where: {
        conversationId,
        senderType: 'CUSTOMER',
        seenReceipts: { none: { seenAt: { not: null } } },
        conversation: { page: inboxPageFilter(actor) },
      },
      select: { id: true, conversationId: true, sentAt: true },
      orderBy: [{ sentAt: 'asc' }, { id: 'asc' }],
    });
    if (message) return { ...message, isUnseen: true };

    const conversation = await this.prisma.conversation.findFirst({
      where: { id: conversationId, page: inboxPageFilter(actor) },
      select: { id: true },
    });
    if (!conversation) throw new NotFoundException('Conversation not found');
    return null;
  }

  async opened(conversationId: string, messageId: string, agentId: string) {
    const message = await this.requireLatestCustomerMessage(conversationId, messageId, agentId);
    const now = new Date();
    const receipt = await this.prisma.messageSeenReceipt.upsert({
      where: { messageId_agentId: { messageId, agentId } },
      create: { messageId, agentId, openedAt: now },
      update: {},
      select: { messageId: true, agentId: true, openedAt: true, mediaPlayedAt: true, seenAt: true },
    });
    this.emitTracking(message.conversation.pageId, conversationId, messageId);
    return receipt;
  }

  async mediaPlayed(conversationId: string, messageId: string, agentId: string) {
    const message = await this.requireCustomerMessage(conversationId, messageId, agentId);
    if (!this.hasPlayableMedia(message.attachments)) throw new BadRequestException('Message does not contain playable media');
    const now = new Date();
    const result = await this.prisma.$transaction(async (tx) => {
      await tx.messageSeenReceipt.createMany({
        data: [{ messageId, agentId, openedAt: now, mediaPlayedAt: now, seenAt: now }],
        skipDuplicates: true,
      });
      await tx.messageSeenReceipt.updateMany({
        where: { messageId, agentId, mediaPlayedAt: null },
        data: { mediaPlayedAt: now },
      });
      await tx.messageSeenReceipt.updateMany({
        where: { messageId, agentId, seenAt: null },
        data: { seenAt: now },
      });
      await this.markEligibleCustomerMessagesSeen(tx, conversationId, message, agentId, now);
      const receipt = await tx.messageSeenReceipt.findUniqueOrThrow({
        where: { messageId_agentId: { messageId, agentId } },
        select: { messageId: true, agentId: true, openedAt: true, mediaPlayedAt: true, seenAt: true },
      });
      const unseenMessageCount = await this.countUnseenCustomerMessagesInConversation(tx, conversationId);
      return { receipt, unseenMessageCount };
    });
    this.emitTracking(message.conversation.pageId, conversationId, messageId, result.unseenMessageCount);
    return { ...result.receipt, unseenMessageCount: result.unseenMessageCount };
  }

  async seen(conversationId: string, messageId: string, agentId: string) {
    const actor = await requirePageActor(this.prisma, agentId);
    const message = await this.prisma.message.findFirst({
      where: { id: messageId, conversationId, senderType: 'CUSTOMER', conversation: { page: inboxPageFilter(actor) } },
      select: { id: true, sentAt: true, attachments: true, conversation: { select: { pageId: true } } },
    });
    if (!message) throw new NotFoundException('Customer message not found');
    const existing = await this.prisma.messageSeenReceipt.findUnique({ where: { messageId_agentId: { messageId, agentId } } });
    if (!existing) throw new BadRequestException('Open the message before marking it Seen');
    const now = new Date();
    const playable = this.hasPlayableMedia(message.attachments);
    if (playable && !existing.mediaPlayedAt) {
      throw new BadRequestException('Playable media must be played before marking it Seen');
    }
    if (!existing.seenAt && !playable && now.getTime() - existing.openedAt.getTime() < SEEN_DELAY_MS) {
      throw new BadRequestException('Message must remain open for at least 5 seconds');
    }
    const result = await this.prisma.$transaction(async (tx) => {
      await this.markEligibleCustomerMessagesSeen(tx, conversationId, message, agentId, now);
      const receipt = await tx.messageSeenReceipt.findUniqueOrThrow({ where: { messageId_agentId: { messageId, agentId } } });
      const unseenMessageCount = await this.countUnseenCustomerMessagesInConversation(tx, conversationId);
      return { receipt, unseenMessageCount };
    });
    this.emitTracking(message.conversation.pageId, conversationId, messageId, result.unseenMessageCount);
    return { ...result.receipt, unseenMessageCount: result.unseenMessageCount };
  }

  async updateSalesStatus(conversationId: string, salesStatus: SalesStatus, agentId: string) {
    const actor = await requirePageActor(this.prisma, agentId);
    const where = { id: conversationId, page: inboxPageFilter(actor) };
    const existing = await this.prisma.conversation.findFirst({ where, select: { id: true, pageId: true } });
    if (!existing) throw new NotFoundException('Conversation not found');
    const conversation = await this.prisma.conversation.update({
      where,
      data: { salesStatus, salesStatusChangedById: agentId, salesStatusChangedAt: new Date() },
      select: {
        id: true, pageId: true, salesStatus: true, salesStatusChangedAt: true,
        salesStatusChangedBy: { select: { id: true, name: true } },
      },
    });
    await this.chatGateway.emitConversationUpdated({ pageId: existing.pageId, conversationId, reason: 'SALES_STATUS' });
    return conversation;
  }

  private async loadSnapshots(pageId: string, actor: PageActor, query: InboxQueryDto) {
    const conversations = await this.prisma.conversation.findMany({
      where: {
        pageId,
        page: inboxPageFilter(actor),
        ...(query.assignment === InboxAssignmentScope.MINE ? { assignedAgentId: actor.id } : {}),
        ...(query.assignment === InboxAssignmentScope.UNASSIGNED ? { assignedAgentId: null } : {}),
        ...(query.salesStatus ? { salesStatus: query.salesStatus } : {}),
      },
      select: {
        id: true, pageId: true, customerPsid: true, customerName: true,
        customerProfilePic: true, status: true, assignedAgentId: true,
        salesStatus: true, salesStatusChangedAt: true,
        salesStatusChangedBy: { select: { id: true, name: true } },
        lastMessage: true, lastMessageAt: true, createdAt: true,
        messages: {
          where: { senderType: 'CUSTOMER' }, orderBy: [{ sentAt: 'desc' }, { id: 'desc' }], take: 1,
          select: {
            id: true, sentAt: true, firstSeenAt: true,
            seenReceipts: {
              where: { seenAt: { not: null } },
              select: { seenAt: true },
              take: 1,
            },
          },
        },
      },
      orderBy: [{ lastMessageAt: 'desc' }, { id: 'desc' }],
    });
    const ids = conversations.map(({ id }) => id);
    const latestAgentMessages = ids.length ? await this.prisma.message.groupBy({
      by: ['conversationId'], where: { conversationId: { in: ids }, senderType: 'AGENT' }, _max: { sentAt: true },
    }) : [];
    const lastReply = new Map(latestAgentMessages.map((row) => [row.conversationId, row._max.sentAt]));
    const now = Date.now();
    return conversations.map(({ messages, ...conversation }) => {
      const latestCustomerMessage = messages[0] ?? null;
      const firstSeenAt = latestCustomerMessage?.firstSeenAt ?? null;
      const repliedAt = lastReply.get(conversation.id) ?? null;
      const hasReply = Boolean(latestCustomerMessage && repliedAt && repliedAt > latestCustomerMessage.sentAt);
      return {
        conversation,
        latestCustomerMessage,
        communicationStatus: {
          unread: Boolean(latestCustomerMessage && latestCustomerMessage.seenReceipts.length === 0),
          seen: Boolean(firstSeenAt),
          ignore: Boolean(firstSeenAt && now - firstSeenAt.getTime() >= IGNORE_DELAY_MS && !hasReply),
        },
      };
    });
  }

  private async countUnseenCustomerMessages(conversationIds: string[]) {
    if (!conversationIds.length) return new Map<string, number>();
    const rows = await this.prisma.message.groupBy({
      by: ['conversationId'],
      where: {
        conversationId: { in: conversationIds },
        senderType: 'CUSTOMER',
        seenReceipts: { none: { seenAt: { not: null } } },
      },
      _count: { _all: true },
    });
    return new Map(rows.map((row) => [row.conversationId, row._count._all]));
  }

  private countUnseenCustomerMessagesInConversation(
    tx: Pick<PrismaService, 'message'>,
    conversationId: string,
  ) {
    return tx.message.count({
      where: {
        conversationId,
        senderType: 'CUSTOMER',
        seenReceipts: { none: { seenAt: { not: null } } },
      },
    });
  }

  private async markEligibleCustomerMessagesSeen(
    tx: Pick<PrismaService, 'message' | 'messageSeenReceipt'>,
    conversationId: string,
    message: { id: string; sentAt: Date },
    agentId: string,
    now: Date,
  ) {
    const candidates = await tx.message.findMany({
      where: {
        conversationId,
        senderType: 'CUSTOMER',
        OR: [
          { sentAt: { lt: message.sentAt } },
          { sentAt: message.sentAt, id: { lte: message.id } },
        ],
      },
      select: {
        id: true,
        attachments: true,
        seenReceipts: {
          where: { agentId },
          select: { openedAt: true, mediaPlayedAt: true, seenAt: true },
        },
      },
    });
    const eligible = candidates.filter((candidate) => {
      const mine = candidate.seenReceipts[0];
      return !this.hasPlayableMedia(candidate.attachments) || Boolean(mine?.mediaPlayedAt);
    });
    const eligibleIds = eligible.map((candidate) => candidate.id);
    const missing = eligible.filter((candidate) => !candidate.seenReceipts[0]);
    if (missing.length) {
      await tx.messageSeenReceipt.createMany({
        data: missing.map((candidate) => ({
          messageId: candidate.id,
          agentId,
          openedAt: now,
          seenAt: now,
        })),
        skipDuplicates: true,
      });
    }
    if (eligibleIds.length) {
      await tx.messageSeenReceipt.updateMany({
        where: { agentId, messageId: { in: eligibleIds }, seenAt: null },
        data: { seenAt: now },
      });
      await tx.message.updateMany({
        where: { id: { in: eligibleIds }, firstSeenAt: null },
        data: { firstSeenAt: now },
      });
    }
  }

  private async requireLatestCustomerMessage(conversationId: string, messageId: string, agentId: string) {
    const message = await this.requireCustomerMessage(conversationId, messageId, agentId);
    const latest = await this.prisma.message.findFirst({
      where: { conversationId, senderType: 'CUSTOMER' },
      orderBy: [{ sentAt: 'desc' }, { id: 'desc' }], select: { id: true },
    });
    if (latest?.id !== messageId) throw new BadRequestException('Only the latest customer message can be tracked');
    return message;
  }

  private async requireCustomerMessage(conversationId: string, messageId: string, agentId: string) {
    const actor = await requirePageActor(this.prisma, agentId);
    const message = await this.prisma.message.findFirst({
      where: { id: messageId, conversationId, senderType: 'CUSTOMER', conversation: { page: inboxPageFilter(actor) } },
      select: { id: true, sentAt: true, attachments: true, conversation: { select: { pageId: true } } },
    });
    if (!message) throw new NotFoundException('Customer message not found');
    return message;
  }


  private hasPlayableMedia(attachments: unknown) {
    return Array.isArray(attachments) && attachments.some((attachment) => {
      if (!attachment || typeof attachment !== 'object') return false;
      const type = (attachment as { type?: unknown }).type;
      return typeof type === 'string' && ['audio', 'video', 'voice'].includes(type.toLowerCase());
    });
  }

  private emitTracking(pageId: string, conversationId: string, messageId: string, unseenMessageCount?: number) {
    void this.chatGateway.emitConversationUpdated({
      pageId, conversationId, messageId, unseenMessageCount, reason: 'COMMUNICATION',
    });
  }
}
