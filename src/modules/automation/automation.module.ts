import { Module } from '@nestjs/common';
import { PrismaModule } from '../../database/prisma.module.js';
import { FacebookMessagingModule } from '../facebook/messaging/facebook-messaging.module.js';
import { ChatModule } from '../chat/chat.module.js';
import {
  MessengerAutomationDelivery,
  MessengerAutomationScope,
  MessengerAutomationWorker,
} from './execution/messenger-automation-live.service.js';
import {
  AutomationPagesController,
  AutomationTemplatesController,
} from './automation.controller.js';
import { AutomationPagesService } from './automation-pages.service.js';
import { AutomationRoutingService } from './automation-routing.service.js';
import {
  AUTOMATION_DELIVERY_ADAPTER,
  DisabledAutomationDeliveryAdapter,
  AutomationExecutionService,
  TestAutomationDeliveryAdapter,
} from './execution/automation-execution.service.js';
import { AutomationTemplatesService } from './automation-templates.service.js';
import { InboxStorageModule } from '../messages/inbox-storage.module.js';
import { AutomationMediaService } from './automation-media.service.js';
import { AutomationMediaController } from './automation-media.controller.js';

@Module({
  imports: [
    PrismaModule,
    FacebookMessagingModule,
    ChatModule,
    InboxStorageModule,
  ],
  controllers: [
    AutomationPagesController,
    AutomationTemplatesController,
    AutomationMediaController,
  ],
  providers: [
    AutomationPagesService,
    AutomationRoutingService,
    AutomationExecutionService,
    TestAutomationDeliveryAdapter,
    DisabledAutomationDeliveryAdapter,
    MessengerAutomationScope,
    MessengerAutomationWorker,
    {
      provide: AUTOMATION_DELIVERY_ADAPTER,
      useClass: MessengerAutomationDelivery,
    },
    AutomationTemplatesService,
    AutomationMediaService,
  ],
  exports: [
    AutomationRoutingService,
    AutomationExecutionService,
    MessengerAutomationScope,
  ],
})
export class AutomationModule {}
