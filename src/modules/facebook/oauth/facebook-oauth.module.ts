import { Module } from '@nestjs/common';
import { AuthModule } from '../../auth/auth.module.js';
import { FacebookPageCredentialsModule } from '../pages/facebook-page-credentials.module.js';
import { FacebookConnectAuthGuard } from './facebook-connect-auth.guard.js';
import { FacebookOAuthController } from './facebook-oauth.controller.js';
import { FacebookOAuthService } from './facebook-oauth.service.js';

@Module({
  imports: [AuthModule, FacebookPageCredentialsModule],
  controllers: [FacebookOAuthController],
  providers: [FacebookConnectAuthGuard, FacebookOAuthService],
  exports: [FacebookConnectAuthGuard],
})
export class FacebookOAuthModule {}
