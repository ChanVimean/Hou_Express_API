import { Injectable, NotFoundException } from '@nestjs/common';
import { PrismaService } from '../../database/prisma.service.js';

@Injectable()
export class ConversationsService {
  constructor(private readonly prisma: PrismaService) {}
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
    return this.prisma.conversation.findMany({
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
