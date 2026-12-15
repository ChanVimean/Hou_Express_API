import { Module } from '@nestjs/common';
import { FacebookPageCredentialsModule } from '../pages/facebook-page-credentials.module.js';
import { FacebookSendService } from './facebook-send.service.js';
import { MessagingPolicyService } from './messaging-policy.service.js';

@Module({
  imports: [FacebookPageCredentialsModule],
  providers: [FacebookSendService, MessagingPolicyService],
  exports: [FacebookSendService, MessagingPolicyService],
})
export class FacebookMessagingModule {}
