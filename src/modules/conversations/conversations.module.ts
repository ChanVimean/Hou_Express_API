import { Module } from '@nestjs/common';
import { FacebookModule } from '../facebook/facebook.module.js';
import { ConversationsService } from './conversations.service.js';
import { ConversationsController } from './conversations.controller.js';
import { ChatModule } from '../chat/chat.module.js';

@Module({
  imports: [FacebookModule, ChatModule],
  providers: [ConversationsService],
  controllers: [ConversationsController],
  exports: [ConversationsService],
})
export class ConversationsModule {}
