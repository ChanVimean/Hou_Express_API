import { Module } from '@nestjs/common';
import { MessagesService } from './messages.service.js';
import { AgentClaimService } from './agent-claim.service.js';
import { MessagesController } from './messages.controller.js';
import { ChatModule } from '../chat/chat.module.js';
import { AutomationModule } from '../automation/automation.module.js';
import { FacebookModule } from '../facebook/facebook.module.js';
import { AttachmentsController } from './attachments.controller.js';
import { AttachmentsService } from './attachments.service.js';
import { InboxStorageModule } from './inbox-storage.module.js';
import { UploadOperationService } from './upload-operation.service.js';
import { UploadRegistrationInterceptor } from './upload-registration.interceptor.js';
import { MediaUploadsService } from './media-uploads.service.js';
import { MediaUploadsController } from './media-uploads.controller.js';

@Module({
  imports:[ChatModule,FacebookModule,AutomationModule,InboxStorageModule],
  providers: [MessagesService, AgentClaimService, AttachmentsService, UploadOperationService, UploadRegistrationInterceptor, MediaUploadsService],
  controllers: [MessagesController, AttachmentsController, MediaUploadsController],
  exports:[MessagesService]
})
export class MessagesModule {}
