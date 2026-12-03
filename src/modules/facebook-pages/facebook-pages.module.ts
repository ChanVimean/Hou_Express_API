import { Module } from '@nestjs/common';
import { FacebookPagesService } from './facebook-pages.service.js';
import { FacebookPagesController } from './facebook-pages.controller.js';
import { ConversationsModule } from '../conversations/conversations.module.js';
import { FacebookModule } from '../facebook/facebook.module.js';

@Module({
  imports:[ConversationsModule, FacebookModule],
  providers: [FacebookPagesService],
  controllers: [FacebookPagesController]
})
export class FacebookPagesModule {}
