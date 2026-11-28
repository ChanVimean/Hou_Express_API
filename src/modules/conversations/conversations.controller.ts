import { Controller, Get, Param } from '@nestjs/common';
import { ConversationsService } from './conversations.service.js';

@Controller('conversations')
export class ConversationsController {
  constructor(private readonly conversationsService: ConversationsService) {}
  @Get(':id/messages')
  findMessages(@Param('id') conversationId: string) {
    return this.conversationsService.findMessages(conversationId);
  }
}
