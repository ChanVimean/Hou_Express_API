import { Module } from '@nestjs/common';
import { WebhooksService } from './webhooks.service.js';
import { WebhooksController } from './webhooks.controller.js';
import { MessagesModule } from '../messages/messages.module.js';
import { FacebookCommentsModule } from '../facebook/comments/facebook-comments.module.js';

@Module({
  imports: [MessagesModule, FacebookCommentsModule],
  providers: [WebhooksService],
  controllers: [WebhooksController]
})
export class WebhooksModule {}
