import { Module } from '@nestjs/common';
import { AuthModule } from '../auth/auth.module.js';
import { FacebookCommentsModule } from './comments/facebook-comments.module.js';
import { FacebookMessagingModule } from './messaging/facebook-messaging.module.js';
import { FacebookOAuthModule } from './oauth/facebook-oauth.module.js';
import { FacebookPageCredentialsModule } from './pages/facebook-page-credentials.module.js';
import { FacebookPostsModule } from './posts/facebook-posts.module.js';
import { FacebookProfileModule } from './profile/facebook-profile.module.js';

@Module({
  imports: [
    AuthModule,
    FacebookCommentsModule,
    FacebookOAuthModule,
    FacebookPageCredentialsModule,
    FacebookPostsModule,
    FacebookMessagingModule,
    FacebookProfileModule,
  ],
  exports: [
    AuthModule,
    FacebookCommentsModule,
    FacebookOAuthModule,
    FacebookPageCredentialsModule,
    FacebookMessagingModule,
    FacebookProfileModule,
  ],
})
export class FacebookModule {}
