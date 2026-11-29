import { Module } from '@nestjs/common';
import { FacebookProfileService } from './facebook-profile.service.js';
import { FacebookSendService } from './facebook-send.service.js';
import { MessagingPolicyService } from './messaging-policy.service.js';

@Module({
  providers: [FacebookProfileService, FacebookSendService, MessagingPolicyService],
  exports: [FacebookProfileService, FacebookSendService, MessagingPolicyService]

})
export class FacebookModule {}
