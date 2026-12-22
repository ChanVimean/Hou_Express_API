import { Body, Controller, Get, Param, Patch, Query, UseGuards } from '@nestjs/common';
import { UserRoles } from '../../common/constants/role.constants.js';
import { FacebookPagePermissions } from '../../common/constants/permission.constants.js';
import { CurrentUser } from '../../common/decorators/current-user.decorator.js';
import { RequirePermissions } from '../../common/decorators/require-permissions.decorator.js';
import { JwtAuthGuard } from '../../common/guards/jwt-auth.guard.js';
import { PermissionsGuard } from '../../common/guards/permissions.guard.js';
import { ConversationsService } from '../conversations/conversations.service.js';
import { InboxQueryDto } from '../conversations/dto/inbox-query.dto.js';
import { FacebookConnectAuthGuard } from '../facebook/oauth/facebook-connect-auth.guard.js';
import { FacebookPageCredentialService } from '../facebook/pages/facebook-page-credential.service.js';
import { ConnectionRequestQueryDto, ReviewConnectionRequestDto } from './dto/connection-request.dto.js';
import { FacebookPagesService } from './facebook-pages.service.js';
import { INBOX_VIEW_PERMISSION } from '../messages/inbox-reply-permission.js';

@Controller('facebook-pages')
export class FacebookPagesController {
  constructor(
    private readonly facebookPagesService: FacebookPagesService,
    private readonly conversationsService: ConversationsService,
    private readonly pageCredentials: FacebookPageCredentialService,
  ) {}

  @Get()
  @UseGuards(JwtAuthGuard, PermissionsGuard)
  @RequirePermissions(FacebookPagePermissions.view)
  findAll(@CurrentUser() user: { userId: string }) {
    return this.facebookPagesService.findAll(user.userId);
  }

  @Get('inbox')
  @UseGuards(JwtAuthGuard, PermissionsGuard)
  @RequirePermissions(INBOX_VIEW_PERMISSION)
  inboxPages(@CurrentUser() user: { userId: string }) {
    return this.facebookPagesService.findInboxPages(user.userId);
  }

  @Get('connection-requests')
  @UseGuards(JwtAuthGuard, PermissionsGuard)
  @RequirePermissions(FacebookPagePermissions.review)
  connectionRequests(@CurrentUser() user: { userId: string }, @Query() query: ConnectionRequestQueryDto) {
    return this.facebookPagesService.connectionRequests(user.userId, UserRoles.CEO, query.status);
  }

  @Get('my-connection-requests')
  @UseGuards(JwtAuthGuard, PermissionsGuard)
  @RequirePermissions(FacebookPagePermissions.view)
  myConnectionRequests(@CurrentUser() user: { userId: string }, @Query() query: ConnectionRequestQueryDto) {
    return this.facebookPagesService.connectionRequests(user.userId, UserRoles.MERCHANT, query.status);
  }

  @Patch('connection-requests/:pageId/approve')
  @UseGuards(JwtAuthGuard, PermissionsGuard)
  @RequirePermissions(FacebookPagePermissions.review, FacebookPagePermissions.approve)
  approve(@Param('pageId') pageId: string, @CurrentUser() user: { userId: string }, @Body() body: ReviewConnectionRequestDto) {
    return this.pageCredentials.review(pageId, user.userId, 'APPROVED', body?.note);
  }

  @Patch('connection-requests/:pageId/reject')
  @UseGuards(JwtAuthGuard, PermissionsGuard)
  @RequirePermissions(FacebookPagePermissions.review, FacebookPagePermissions.reject)
  reject(@Param('pageId') pageId: string, @CurrentUser() user: { userId: string }, @Body() body: ReviewConnectionRequestDto) {
    return this.pageCredentials.review(pageId, user.userId, 'REJECTED', body?.note);
  }

  @Patch(':pageId/disconnect')
  @UseGuards(FacebookConnectAuthGuard, PermissionsGuard)
  @RequirePermissions(FacebookPagePermissions.disconnect)
  disconnect(@Param('pageId') pageId: string, @CurrentUser() user: { userId: string }) {
    return this.pageCredentials.disconnect(pageId, user.userId);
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
