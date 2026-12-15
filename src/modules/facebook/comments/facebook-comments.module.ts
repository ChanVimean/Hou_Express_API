import { Module } from '@nestjs/common';
import { FacebookCommentsService } from './facebook-comments.service.js';

@Module({
  providers: [FacebookCommentsService],
  exports: [FacebookCommentsService],
})
export class FacebookCommentsModule {}
