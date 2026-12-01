import { Controller, Get, Param, Patch, UseGuards } from '@nestjs/common';
import { FacebookPagesService } from './facebook-pages.service.js';
import { ConversationsService } from '../conversations/conversations.service.js';
import { FacebookConnectAuthGuard } from '../facebook/facebook-connect-auth.guard.js';
import { FacebookPageCredentialService } from '../facebook/facebook-page-credential.service.js';

@Controller('facebook-pages')
export class FacebookPagesController {
   constructor(
    private readonly facebookPagesService: FacebookPagesService,
    private readonly conversationsService: ConversationsService,
    private readonly pageCredentials: FacebookPageCredentialService,
  ) {}
  @Get()
  findAll() {
    return this.facebookPagesService.findAll();
  }

  @Patch(':pageId/disconnect')
  @UseGuards(FacebookConnectAuthGuard)
  disconnect(@Param('pageId') pageId: string) {
    return this.pageCredentials.disconnect(pageId);
  }

  @Get(':pageId/conversations')
  findConversations(@Param('pageId') pageId: string) {
    return this.conversationsService.findByPage(pageId);
  }
}
