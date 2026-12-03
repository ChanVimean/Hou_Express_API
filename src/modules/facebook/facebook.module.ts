import { Module } from '@nestjs/common';
import { AuthModule } from '../auth/auth.module.js';
import { FacebookConnectAuthGuard } from './facebook-connect-auth.guard.js';
import { FacebookOAuthController } from './facebook-oauth.controller.js';
import { FacebookOAuthService } from './facebook-oauth.service.js';
import { FacebookPageCredentialService } from './facebook-page-credential.service.js';
import { FacebookProfileService } from './facebook-profile.service.js';
import { FacebookSendService } from './facebook-send.service.js';
import { MessagingPolicyService } from './messaging-policy.service.js';

@Module({
  imports: [AuthModule],
  controllers: [FacebookOAuthController],
  providers: [
    FacebookConnectAuthGuard,
    FacebookProfileService,
    FacebookSendService,
    MessagingPolicyService,
    FacebookPageCredentialService,
    FacebookOAuthService,
  ],
  exports: [AuthModule, FacebookProfileService, FacebookSendService, MessagingPolicyService, FacebookPageCredentialService, FacebookConnectAuthGuard],
})
export class FacebookModule {}
