import { Controller, Get, Param, Patch, Query, UseGuards } from '@nestjs/common';
import { FacebookPagesService } from './facebook-pages.service.js';
import { ConversationsService } from '../conversations/conversations.service.js';
import { FacebookConnectAuthGuard } from '../facebook/facebook-connect-auth.guard.js';
import { FacebookPageCredentialService } from '../facebook/facebook-page-credential.service.js';
import { JwtAuthGuard } from '../../common/guards/jwt-auth.guard.js';
import { CurrentUser } from '../../common/decorators/current-user.decorator.js';
import { InboxQueryDto } from '../conversations/dto/inbox-query.dto.js';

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
  @UseGuards(JwtAuthGuard)
  findConversations(@Param('pageId') pageId: string, @Query() query: InboxQueryDto, @CurrentUser() user: { userId: string }) {
    return this.conversationsService.findByPage(pageId, user.userId, query);
  }

  @Get(':pageId/conversation-metrics')
  @UseGuards(JwtAuthGuard)
  metrics(@Param('pageId') pageId: string, @Query() query: InboxQueryDto, @CurrentUser() user: { userId: string }) {
    return this.conversationsService.metrics(pageId, user.userId, query);
  }
}
