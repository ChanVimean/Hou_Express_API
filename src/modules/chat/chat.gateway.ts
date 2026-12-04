import { Logger } from '@nestjs/common';
import {
  ConnectedSocket,
  MessageBody,
  OnGatewayConnection,
  OnGatewayDisconnect,
  SubscribeMessage,
  WebSocketGateway,
  WebSocketServer,
} from '@nestjs/websockets';
import { Namespace, Socket } from 'socket.io';
import { allowLocalFrontendOrigin } from '../../common/cors-origin.js';
import { PrismaService } from '../../database/prisma.service.js';
import type { ConversationUpdatedEvent, NewMessageEvent } from './types/inbox-event.types.js';
@WebSocketGateway({
  namespace: '/inbox',
  path: '/socket.io',
  transports: ['polling', 'websocket'],
  allowUpgrades: true,
  cors: {
    origin: allowLocalFrontendOrigin,
    credentials: true,
    methods: ['GET', 'POST'],
  },
})
export class ChatGateway implements OnGatewayConnection, OnGatewayDisconnect {
  @WebSocketServer()
  server: Namespace;

  private readonly logger = new Logger(ChatGateway.name);

  constructor(private readonly prisma: PrismaService) {}

  handleConnection(client: Socket) {
    this.logger.log(`Agent connected: ${client.id}`);
  }

  handleDisconnect(client: Socket) {
    this.logger.log(`Agent disconnected: ${client.id}`);
  }

  @SubscribeMessage('page:join')
  async joinPage(
    @ConnectedSocket() client: Socket,

    @MessageBody() data: { pageId: string },
  ) {
    if (typeof data?.pageId !== 'string' || !data.pageId) {
      return {
        success: false,
        message: 'Page ID is required',
      };
    }

    const page = await this.prisma.facebookPage.findFirst({
      where: {
        id: data.pageId,
        isActive: true,
      },
    });

    if (!page) {
      return {
        success: false,
        message: 'Facebook Page not found',
      };
    }

    // Leave previous Facebook Page rooms
    for (const room of client.rooms) {
      if (room.startsWith('page:')) {
        await client.leave(room);
      }
    }

    // Join the selected Facebook Page room
    await client.join(`page:${data.pageId}`);

    console.log('Client ID:', client.id);

    console.log('Joined rooms:', [...client.rooms]);
    return {
      success: true,
      pageId: page.id,
    };
  }

  @SubscribeMessage('page:leave')
  async leavePage(
    @ConnectedSocket() client: Socket,

    @MessageBody() data: { pageId: string },
  ) {
    if (typeof data?.pageId !== 'string') {
      return { success: false };
    }

    await client.leave(`page:${data.pageId}`);

    return {
      success: true,
    };
  }

  emitNewMessage(event: NewMessageEvent) {
    const room = `page:${event.pageId}`;

    const clients = this.server.adapter.rooms.get(room);

    this.logger.log('========== SOCKET DEBUG ==========');

    this.logger.log(`Page ID: ${event.pageId}`);

    this.logger.log(`Conversation ID: ${event.conversationId}`);

    this.logger.log(`Message ID: ${event.messageId}`);

    this.logger.log(`Room: ${room}`);

    this.logger.log(`Clients in room: ${clients?.size ?? 0}`);

    this.logger.log(`Server.to: ${typeof this.server.to}`);

    this.server.to(room).emit('message:new', event);

    this.logger.log('Message event emitted');
  }

  emitConversationUpdated(event: ConversationUpdatedEvent) {
    this.server.to(`page:${event.pageId}`).emit('conversation:updated', event);
  }
}
