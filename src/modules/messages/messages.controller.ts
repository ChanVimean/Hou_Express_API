import {
  BadRequestException,
  Body,
  Controller,
  Get,
  Headers,
  HttpCode,
  Param,
  Post,
  UploadedFiles,
  UseGuards,
  UseInterceptors,
} from '@nestjs/common';
import { AnyFilesInterceptor } from '@nestjs/platform-express';
import { CurrentUser } from '../../common/decorators/current-user.decorator.js';
import { SendMessageDto } from './dto/send-message.dto.js';
import { MessagesService } from './messages.service.js';
import { AgentClaimService } from './agent-claim.service.js';
import { SendAttachmentsDto } from './dto/send-attachments.dto.js';
import {
  MAX_IMAGE_BYTES,
  MAX_IMAGE_COUNT,
  UploadedImageFile,
} from './image-storage.service.js';
import { UploadOperationService } from './upload-operation.service.js';
import { UploadRegistrationInterceptor } from './upload-registration.interceptor.js';
import { uploadDiagnostic } from './upload-diagnostic.js';
import { MediaUploadsService } from './media-uploads.service.js';
import { JwtAuthGuard } from '../../common/guards/jwt-auth.guard.js';

@Controller('conversations')
export class MessagesController {
  constructor(
    private readonly messagesService: MessagesService,
    private readonly uploads: UploadOperationService,
    private readonly mediaUploads: MediaUploadsService,
    private readonly claims: AgentClaimService,
  ) {}

  @Post(':conversationId/claim')
  @HttpCode(200)
  @UseGuards(JwtAuthGuard)
  claim(
    @Param('conversationId') conversationId: string,
    @CurrentUser() user: { userId: string },
  ) {
    return this.claims.claim(conversationId, user.userId);
  }

  @Get(':conversationId/automation')
  @UseGuards(JwtAuthGuard)
  getConversationAutomation(
    @Param('conversationId') conversationId: string,
    @CurrentUser() user: { userId: string },
  ) {
    return this.messagesService.getConversationAutomation(conversationId, user.userId);
  }

  @Post(':conversationId/automation/pause')
  @HttpCode(200)
  @UseGuards(JwtAuthGuard)
  pauseConversationAutomation(
    @Param('conversationId') conversationId: string,
    @CurrentUser() user: { userId: string },
  ) {
    return this.messagesService.setConversationAutomationPaused(conversationId, user.userId, true);
  }

  @Post(':conversationId/automation/resume')
  @HttpCode(200)
  @UseGuards(JwtAuthGuard)
  resumeConversationAutomation(
    @Param('conversationId') conversationId: string,
    @CurrentUser() user: { userId: string },
  ) {
    return this.messagesService.setConversationAutomationPaused(conversationId, user.userId, false);
  }

  @Post(':conversationId/messages')
  @UseGuards(JwtAuthGuard)
  sendMessage(
    @Param('conversationId') conversationId: string,
    @Body() dto: SendMessageDto,
    @CurrentUser() user: { userId: string },
  ) {
    if (dto.uploadId)
      return this.mediaUploads.deliver(
        conversationId,
        dto.uploadId,
        dto.clientMessageId,
        dto.text,
        user.userId,
      );
    return this.messagesService.sendMessage(conversationId, dto, user.userId);
  }

  @Post(':conversationId/messages/attachments')
  @UseGuards(JwtAuthGuard)
  @UseInterceptors(
    UploadRegistrationInterceptor,
    AnyFilesInterceptor({
      limits: { fileSize: MAX_IMAGE_BYTES, files: MAX_IMAGE_COUNT },
    }),
  )
  sendAttachments(
    @Param('conversationId') conversationId: string,
    @UploadedFiles()
    uploadedFiles: Array<UploadedImageFile & { fieldname?: string }>,
    @Body() dto: SendAttachmentsDto,
    @CurrentUser() user: { userId: string },
    @Headers('x-upload-id') headerUploadId?: string,
  ) {
    uploadDiagnostic(headerUploadId, 'controller.attachments_received', {
      conversationId,
      fileCount: uploadedFiles?.length ?? 0,
      type: dto.type,
    });
    if (!headerUploadId)
      throw new BadRequestException(
        'x-upload-id header is required for cancellable attachment uploads',
      );
    if (dto.uploadId && dto.uploadId !== headerUploadId) {
      throw new BadRequestException(
        'Multipart uploadId must match x-upload-id',
      );
    }
    const files = uploadedFiles ?? [];
    const invalidField = files.find(
      (file) => file.fieldname && !['file', 'files'].includes(file.fieldname),
    );
    if (invalidField) {
      throw new BadRequestException(
        'Images must be uploaded using the file or files field',
      );
    }
    return this.messagesService.sendAttachments(
      conversationId,
      files ?? [],
      dto,
      user.userId,
      headerUploadId,
    );
  }

  @Post(':conversationId/messages/uploads/:uploadId/cancel')
  @UseGuards(JwtAuthGuard)
  async cancelUpload(
    @Param('conversationId') conversationId: string,
    @Param('uploadId') uploadId: string,
    @CurrentUser() user: { userId: string },
  ) {
    uploadDiagnostic(uploadId, 'controller.cancel_endpoint', {
      conversationId,
    });
    const { conversation } =
      await this.messagesService.getAuthorizedConversation(
        conversationId,
        user.userId,
        { allowClosed: true },
      );
    return this.uploads.cancel(
      uploadId,
      user.userId,
      conversationId,
      conversation.pageId,
    );
  }

  @Get(':conversationId/messages/uploads/:uploadId')
  @UseGuards(JwtAuthGuard)
  async getUploadStatus(
    @Param('conversationId') conversationId: string,
    @Param('uploadId') uploadId: string,
    @CurrentUser() user: { userId: string },
  ) {
    uploadDiagnostic(uploadId, 'controller.status_endpoint', {
      conversationId,
    });
    const { conversation } =
      await this.messagesService.getAuthorizedConversation(
        conversationId,
        user.userId,
        { allowClosed: true },
      );
    return this.uploads.status(
      uploadId,
      user.userId,
      conversationId,
      conversation.pageId,
    );
  }
}
