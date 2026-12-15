import { Controller, Get, Header, Param, Query, UseGuards } from '@nestjs/common';
import { CurrentUser } from '../../../common/decorators/current-user.decorator.js';
import { JwtAuthGuard } from '../../../common/guards/jwt-auth.guard.js';
import { FacebookPostsQueryDto } from './dto/facebook-posts-query.dto.js';
import { FacebookPostsService } from './facebook-posts.service.js';

@Controller('facebook/pages')
@UseGuards(JwtAuthGuard)
export class FacebookPostsController {
  constructor(private readonly posts: FacebookPostsService) {}

  @Get(':pageId/posts')
  @Header('Cache-Control', 'private, no-store')
  findAll(@Param('pageId') pageId: string, @CurrentUser() user: { userId: string }, @Query() query: FacebookPostsQueryDto) {
    return this.posts.findAll(pageId, user.userId, query);
  }
}
