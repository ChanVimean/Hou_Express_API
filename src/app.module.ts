import { Module } from '@nestjs/common';
import { ConfigModule } from '@nestjs/config';
import { createObserveModule } from '@nestjs/observe';
import { AppController } from './app.controller.js';
import { AppService } from './app.service.js';
import { StorageModule } from './common/assets/storage.module.js';
import { PrismaModule } from './database/prisma.module.js';
import { AccessControlModule } from './modules/access-control/access-control.module.js';
import { AuthModule } from './modules/auth/auth.module.js';
import { ChatModule } from './modules/chat/chat.module.js';
import { ConversationsModule } from './modules/conversations/conversations.module.js';
import { FacebookPagesModule } from './modules/facebook-pages/facebook-pages.module.js';
import { assertFacebookHumanAgentEnv } from './modules/facebook/facebook-human-agent.config.js';
import { FacebookModule } from './modules/facebook/facebook.module.js';
import { MembersModule } from './modules/members/members.module.js';
import { MessagesModule } from './modules/messages/messages.module.js';
import { ProductsModule } from './modules/products/products.module.js';
import { TicketsModule } from './modules/tickets/tickets.module.js';
import { WebhooksModule } from './modules/webhooks/webhooks.module.js';
import { TicketCategoriesModule } from './modules/ticket-categories/ticket-categories.module.js';

export const { ObserveModule, ObserveInstrument } = createObserveModule();

@Module({
  imports: [
    // Distributed tracing, auto-correlated logs, request/job metrics, error
    // telemetry, alarms, and more — out of the box. Sign up at https://observe.nestjs.com,
    // then run `npx @nestjs/observe link` to write your key pair into .env.
    ObserveModule.forRoot({
      appKey: process.env.OBSERVE_APP_KEY ?? 'YOUR_APP_KEY',
      appSecret: process.env.OBSERVE_APP_SECRET ?? 'YOUR_APP_SECRET',
      serviceId: 'crm_api',
    }),
    ConfigModule.forRoot({
      isGlobal: true,
      validate: assertFacebookHumanAgentEnv,
    }),
    PrismaModule,
    StorageModule,
    AuthModule,
    ChatModule,
    ProductsModule,
    TicketsModule,
    WebhooksModule,
    FacebookPagesModule,
    ConversationsModule,
    MessagesModule,
    FacebookModule,
    MembersModule,
    AccessControlModule,
    TicketCategoriesModule,
  ],
  controllers: [AppController],
  providers: [AppService],
})
export class AppModule {}
