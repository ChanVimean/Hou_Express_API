import { Injectable, NotFoundException } from '@nestjs/common';
import { PrismaService } from '../../database/prisma.service.js';
import { MessagingPolicyService } from '../facebook/messaging-policy.service.js';

@Injectable()
export class ConversationsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly messagingPolicy: MessagingPolicyService,
  ) {}
  async findByPage(pageId: string) {
    const page = await this.prisma.facebookPage.findFirst({
      where: {
        id: pageId,
        isActive: true,
      },
    });
    if (!page) {
      throw new NotFoundException('Facebook Page not found');
    }
    const conversations = await this.prisma.conversation.findMany({
      where: {
        pageId,
      },
      select: {
        id: true,
        pageId: true,
        customerPsid: true,
        customerName: true,
        customerProfilePic: true,
        status: true,
        lastMessage: true,
        lastMessageAt: true,
        createdAt: true,
      },

      orderBy: [{ lastMessageAt: 'desc' }, { id: 'desc' }],

      take: 100,
    });
    const policies = await this.messagingPolicy.describeMany(conversations.map((conversation) => conversation.id));
    return conversations.map((conversation) => {
      const policy = policies.get(conversation.id);
      return {
        ...conversation,
        messagingPolicy: policy
          ? {
              mode: policy.mode,
              canSend: policy.canSend,
              lastCustomerMessageAt: policy.lastCustomerMessageAt,
              standardExpiresAt: policy.standardExpiresAt,
              humanAgentExpiresAt: policy.humanAgentExpiresAt,
              humanAgentEnabled: policy.humanAgentEnabled,
              requiresManualSupportReply: policy.requiresManualSupportReply,
              reason: policy.reason,
            }
          : null,
      };
    });
  }
  async findMessages(conversationId: string) {
    const conversation = await this.prisma.conversation.findFirst({
      where: {
        id: conversationId,
        page: {
          isActive: true,
        },
      },
    });

    if (!conversation) {
      throw new NotFoundException('Conversation not found');
    }

    const messages = await this.prisma.message.findMany({
      where: {
        conversationId,
      },

      select: {
        id: true,
        conversationId: true,
        metaMessageId: true,
        senderType: true,
        senderId: true,
        agentId: true,
        text: true,
        attachments: true,
        sentAt: true,
        agent: {
          select: {
            id: true,
            name: true,
          },
        },
      },

      orderBy: [{ sentAt: 'desc' }, { id: 'desc' }],

      take: 100,
    });

    return messages.reverse();
  }

}
