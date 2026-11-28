import { Module } from '@nestjs/common';
import { FacebookProfileService } from './facebook-profile.service.js';
import { FacebookSendService } from './facebook-send.service.js';

@Module({
  providers: [FacebookProfileService, FacebookSendService],
  exports: [FacebookProfileService, FacebookSendService]

})
export class FacebookModule {}
