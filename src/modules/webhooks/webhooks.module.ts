import { Module } from '@nestjs/common';
import { WebhooksService } from './webhooks.service.js';
import { WebhooksController } from './webhooks.controller.js';
import { MessagesModule } from '../messages/messages.module.js';

@Module({
  imports:[MessagesModule],
  providers: [WebhooksService],
  controllers: [WebhooksController]
})
export class WebhooksModule {}
