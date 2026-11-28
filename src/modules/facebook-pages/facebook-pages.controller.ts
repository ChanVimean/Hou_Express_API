import { Controller, Get, Param } from '@nestjs/common';
import { FacebookPagesService } from './facebook-pages.service.js';
import { ConversationsService } from '../conversations/conversations.service.js';

@Controller('facebook-pages')
export class FacebookPagesController {
   constructor(
    private readonly facebookPagesService: FacebookPagesService,

    private readonly conversationsService: ConversationsService,
  ) {}
  @Get()
  findAll() {
    return this.facebookPagesService.findAll();
  }

  @Get(':pageId/conversations')
  findConversations(@Param('pageId') pageId: string) {
    return this.conversationsService.findByPage(pageId);
  }
}
