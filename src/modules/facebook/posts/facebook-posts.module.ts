import { Module } from '@nestjs/common';
import { AuthModule } from '../../auth/auth.module.js';
import { FacebookPageCredentialsModule } from '../pages/facebook-page-credentials.module.js';
import { FacebookPostsController } from './facebook-posts.controller.js';
import { FacebookPostsService } from './facebook-posts.service.js';

@Module({
  imports: [AuthModule, FacebookPageCredentialsModule],
  controllers: [FacebookPostsController],
  providers: [FacebookPostsService],
})
export class FacebookPostsModule {}
