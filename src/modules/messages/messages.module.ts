import { Module } from '@nestjs/common';
import { MessagesService } from './messages.service.js';
import { MessagesController } from './messages.controller.js';
import { ChatModule } from '../chat/chat.module.js';
import { FacebookModule } from '../facebook/facebook.module.js';
import { AttachmentsController } from './attachments.controller.js';
import { AttachmentsService } from './attachments.service.js';
import { ImageStorageService } from './image-storage.service.js';
import { UploadOperationService } from './upload-operation.service.js';
import { UploadRegistrationInterceptor } from './upload-registration.interceptor.js';
import { MediaUploadsService } from './media-uploads.service.js';
import { MediaUploadsController } from './media-uploads.controller.js';

@Module({
  imports:[ChatModule,FacebookModule],
  providers: [MessagesService, AttachmentsService, ImageStorageService, UploadOperationService, UploadRegistrationInterceptor, MediaUploadsService],
  controllers: [MessagesController, AttachmentsController, MediaUploadsController],
  exports:[MessagesService]
})
export class MessagesModule {}
