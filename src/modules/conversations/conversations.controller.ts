import { Body, Controller, Get, Param, Patch, Post, Query, UseGuards } from '@nestjs/common';
import { CurrentUser } from '../../common/decorators/current-user.decorator.js';
import { JwtAuthGuard } from '../../common/guards/jwt-auth.guard.js';
import { ConversationsService } from './conversations.service.js';
import { UpdateSalesStatusDto } from './dto/update-sales-status.dto.js';
import { MessagesQueryDto } from './dto/messages-query.dto.js';

@Controller('conversations')
@UseGuards(JwtAuthGuard)
export class ConversationsController {
  constructor(private readonly conversationsService: ConversationsService) {}

  @Get(':id/messages')
  findMessages(@Param('id') conversationId: string, @Query() query: MessagesQueryDto, @CurrentUser() user: { userId: string }) {
    return this.conversationsService.findMessages(conversationId, user.userId, query);
  }

  @Get(':id/messages/oldest-unseen')
  oldestUnseen(@Param('id') conversationId: string, @CurrentUser() user: { userId: string }) {
    return this.conversationsService.findOldestUnseen(conversationId, user.userId);
  }

  @Post(':conversationId/messages/:messageId/opened')
  opened(@Param('conversationId') conversationId: string, @Param('messageId') messageId: string, @CurrentUser() user: { userId: string }) {
    return this.conversationsService.opened(conversationId, messageId, user.userId);
  }

  @Post(':conversationId/messages/:messageId/media-played')
  mediaPlayed(@Param('conversationId') conversationId: string, @Param('messageId') messageId: string, @CurrentUser() user: { userId: string }) {
    return this.conversationsService.mediaPlayed(conversationId, messageId, user.userId);
  }

  @Post(':conversationId/messages/:messageId/seen')
  seen(@Param('conversationId') conversationId: string, @Param('messageId') messageId: string, @CurrentUser() user: { userId: string }) {
    return this.conversationsService.seen(conversationId, messageId, user.userId);
  }

  @Patch(':id/sales-status')
  updateSalesStatus(@Param('id') conversationId: string, @Body() dto: UpdateSalesStatusDto, @CurrentUser() user: { userId: string }) {
    return this.conversationsService.updateSalesStatus(conversationId, dto.salesStatus, user.userId);
  }
}
