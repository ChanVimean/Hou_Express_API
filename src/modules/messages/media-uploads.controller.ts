import {
  BadRequestException,
  Body,
  Controller,
  Delete,
  Get,
  Headers,
  Param,
  Post,
  UploadedFiles,
  UseGuards,
  UseInterceptors,
} from '@nestjs/common';
import { AnyFilesInterceptor } from '@nestjs/platform-express';
import { CurrentUser } from '../../common/decorators/current-user.decorator.js';
import {
  MAX_IMAGE_BYTES,
  MAX_IMAGE_COUNT,
  UploadedImageFile,
} from './image-storage.service.js';
import { MediaUploadsService } from './media-uploads.service.js';
import { UploadRegistrationInterceptor } from './upload-registration.interceptor.js';
import { JwtAuthGuard } from '../../common/guards/jwt-auth.guard.js';

@Controller('conversations/:conversationId/uploads')
@UseGuards(JwtAuthGuard)
export class MediaUploadsController {
  constructor(private readonly uploads: MediaUploadsService) {}

  @Post()
  @UseInterceptors(
    UploadRegistrationInterceptor,
    AnyFilesInterceptor({
      limits: { fileSize: MAX_IMAGE_BYTES, files: MAX_IMAGE_COUNT },
    }),
  )
  create(
    @Param('conversationId') conversationId: string,
    @UploadedFiles() files: Array<UploadedImageFile & { fieldname?: string }>,
    @Body('type') type: 'image' | 'file' | 'video' | 'audio',
    @Body('clientMessageId') clientMessageId: string | undefined,
    @Headers('x-upload-id') uploadId: string,
    @CurrentUser() user: { userId: string },
  ) {
    if (!uploadId)
      throw new BadRequestException('x-upload-id header is required');
    if (!['image', 'file', 'video', 'audio'].includes(type))
      throw new BadRequestException('Invalid media type');
    if (
      (files ?? []).some(
        (file) => file.fieldname && !['file', 'files'].includes(file.fieldname),
      )
    )
      throw new BadRequestException('Use file or files field');
    return this.uploads.create(
      conversationId,
      files ?? [],
      type,
      user.userId,
      uploadId,
      clientMessageId,
    );
  }

  @Delete(':uploadId')
  cancel(
    @Param('conversationId') conversationId: string,
    @Param('uploadId') uploadId: string,
    @CurrentUser() user: { userId: string },
  ) {
    return this.uploads.cancel(conversationId, uploadId, user.userId);
  }

  @Get(':uploadId')
  status(
    @Param('conversationId') conversationId: string,
    @Param('uploadId') uploadId: string,
    @CurrentUser() user: { userId: string },
  ) {
    return this.uploads.status(conversationId, uploadId, user.userId);
  }
}
