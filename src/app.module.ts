import { Module } from '@nestjs/common';
import { ConfigModule } from '@nestjs/config';
import { createObserveModule } from '@nestjs/observe';
import { AppController } from './app.controller.js';
import { AppService } from './app.service.js';
import { StorageModule } from './common/assets/storage.module.js';
import { PrismaModule } from './database/prisma.module.js';
import { AuthModule } from './modules/auth/auth.module.js';
import { AutomationModule } from './modules/automation/automation.module.js';
import { BusinessTypesModule } from './modules/business-types/business-types.module.js';
import { ChatModule } from './modules/chat/chat.module.js';
import { CompanyInformationModule } from './modules/company-information/company-information.module.js';
import { ConversationsModule } from './modules/conversations/conversations.module.js';
import { CustomersLeadModule } from './modules/customers-lead/customers-lead.module.js';
import { FacebookPagesModule } from './modules/facebook-pages/facebook-pages.module.js';
import { FacebookModule } from './modules/facebook/facebook.module.js';
import { assertFacebookHumanAgentEnv } from './modules/facebook/messaging/facebook-human-agent.config.js';
import { MembersModule } from './modules/members/members.module.js';
import { MessagesModule } from './modules/messages/messages.module.js';
import { OrganizationalChartModule } from './modules/organizational-chart/organizational-chart.module.js';
import { PageAppearanceModule } from './modules/page-appearance/page-appearance.module.js';
import { ProductsModule } from './modules/products/products.module.js';
import { RolesModule } from './modules/roles/roles.module.js';
import { TicketCategoriesModule } from './modules/ticket-categories/ticket-categories.module.js';
import { TicketsModule } from './modules/tickets/tickets.module.js';
import { WebhooksModule } from './modules/webhooks/webhooks.module.js';

export const { ObserveModule, ObserveInstrument } = createObserveModule();

@Module({
  imports: [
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
    AutomationModule,
    ChatModule,
    ProductsModule,
    TicketsModule,
    WebhooksModule,
    FacebookPagesModule,
    ConversationsModule,
    MessagesModule,
    FacebookModule,
    MembersModule,
    TicketCategoriesModule,
    OrganizationalChartModule,
    RolesModule,
    CustomersLeadModule,
    CompanyInformationModule,
    PageAppearanceModule,
    BusinessTypesModule,
  ],
  controllers: [AppController],
  providers: [AppService],
})
export class AppModule {}
