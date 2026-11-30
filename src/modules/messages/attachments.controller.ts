import {
  Controller,
  Get,
  Header,
  Param,
  Req,
  Res,
  StreamableFile,
  UseGuards,
} from '@nestjs/common';
import type { Response } from 'express';
import type { Request } from 'express';
import { CurrentUser } from '../../common/decorators/current-user.decorator.js';
import { JwtAuthGuard } from '../../common/guards/jwt-auth.guard.js';
import { AttachmentsService } from './attachments.service.js';

@Controller('api/v1/attachments')
@UseGuards(JwtAuthGuard)
export class AttachmentsController {
  constructor(private readonly attachments: AttachmentsService) {}

  @Get(':attachmentId/download')
  @Header('Cache-Control', 'private, no-store')
  async download(
    @Param('attachmentId') attachmentId: string,
    @CurrentUser() user: { userId: string },
    @Req() request: Request,
    @Res({ passthrough: true }) response: Response,
  ) {
    const file = await this.attachments.download(
      attachmentId,
      user.userId,
      request.headers.range,
    );
    response.status(file.statusCode ?? 200);
    response.setHeader('Content-Type', file.contentType);
    response.setHeader('Accept-Ranges', 'bytes');
    if (file.contentRange)
      response.setHeader('Content-Range', file.contentRange);
    response.setHeader(
      'Content-Disposition',
      file.contentType.startsWith('image/') ||
        file.contentType.startsWith('video/') ||
        file.contentType.startsWith('audio/')
        ? `inline; filename="${file.fileName}"`
        : `attachment; filename="${file.fileName}"`,
    );
    if (file.contentLength !== undefined) {
      response.setHeader('Content-Length', String(file.contentLength));
    }
    return new StreamableFile(file.stream);
  }
}
