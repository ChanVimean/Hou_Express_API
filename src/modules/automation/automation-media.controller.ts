import {
  Body,
  Controller,
  Get,
  Header,
  Param,
  Post,
  Query,
  Req,
  Res,
  StreamableFile,
  UploadedFile,
  UseGuards,
  UseInterceptors,
} from '@nestjs/common';
import { FileInterceptor } from '@nestjs/platform-express';
import { createReadStream } from 'node:fs';
import type { Request, Response } from 'express';
import { AutomationPermissions } from '../../common/constants/permission.constants.js';
import { RequirePermissions } from '../../common/decorators/require-permissions.decorator.js';
import { PermissionsGuard } from '../../common/guards/permissions.guard.js';
import { CurrentUser } from '../../common/decorators/current-user.decorator.js';
import { JwtAuthGuard } from '../../common/guards/jwt-auth.guard.js';
import {
  MAX_IMAGE_BYTES,
  type UploadedImageFile,
} from '../messages/image-storage.service.js';
import { AutomationMediaService } from './automation-media.service.js';
import { AutomationPageParams } from './dto/automation.dto.js';

type MediaFile = Awaited<ReturnType<AutomationMediaService['preview']>>;

function streamMedia(
  file: MediaFile,
  range: string | undefined,
  response: Response,
) {
  response.setHeader('Cache-Control', 'private, no-store');
  response.setHeader('Referrer-Policy', 'no-referrer');
  response.setHeader('X-Content-Type-Options', 'nosniff');
  response.setHeader('Accept-Ranges', 'bytes');
  const type = file.mimeType === 'application/pdf' ? 'attachment' : 'inline';
  const disposition = `${type}; filename="${file.fileName}"`;
  if (!range)
    return new StreamableFile(file.stream, {
      type: file.mimeType,
      length: file.size,
      disposition,
    });
  file.stream.destroy();
  const match = /^bytes=(\d*)-(\d*)$/.exec(range);
  const start = match?.[1]
    ? Number(match[1])
    : Math.max(0, file.size - Number(match?.[2]));
  const end = Math.min(
    match?.[1] && match[2] ? Number(match[2]) : file.size - 1,
    file.size - 1,
  );
  if (
    !match ||
    (!match[1] && !match[2]) ||
    !Number.isSafeInteger(start) ||
    start >= file.size ||
    end < start
  ) {
    response.status(416).setHeader('Content-Range', `bytes */${file.size}`);
    return new StreamableFile(Buffer.alloc(0));
  }
  response
    .status(206)
    .setHeader('Content-Range', `bytes ${start}-${end}/${file.size}`);
  return new StreamableFile(createReadStream(file.path, { start, end }), {
    type: file.mimeType,
    length: end - start + 1,
    disposition,
  });
}

@Controller()
export class AutomationMediaController {
  constructor(private readonly media: AutomationMediaService) {}

  @Post('facebook-pages/:pageId/automation/media')
  @Header('Cache-Control', 'private, no-store')
  @UseGuards(JwtAuthGuard, PermissionsGuard)
  @RequirePermissions(AutomationPermissions.update)
  @UseInterceptors(
    FileInterceptor('file', {
      limits: {
        fileSize: MAX_IMAGE_BYTES,
        files: 1,
        fields: 1,
        fieldSize: 16,
        parts: 3,
      },
    }),
  )
  upload(
    @Param() { pageId }: AutomationPageParams,
    @CurrentUser() user: { userId: string },
    @Body('mediaType') mediaType: unknown,
    @UploadedFile() file?: UploadedImageFile,
  ) {
    return this.media.upload(pageId, user.userId, mediaType, file);
  }

  @Get('automation/media/:mediaId')
  @UseGuards(JwtAuthGuard, PermissionsGuard)
  @RequirePermissions(AutomationPermissions.view)
  async preview(
    @Param('mediaId') id: string,
    @CurrentUser() user: { userId: string },
    @Req() request: Request,
    @Res({ passthrough: true }) response: Response,
  ) {
    return streamMedia(
      await this.media.preview(id, user.userId),
      request.headers.range,
      response,
    );
  }

  @Get('automation/media/:mediaId/delivery')
  async delivery(
    @Param('mediaId') id: string,
    @Query('expires') expires: unknown,
    @Query('signature') signature: unknown,
    @Req() request: Request,
    @Res({ passthrough: true }) response: Response,
  ) {
    return streamMedia(
      await this.media.deliver(id, expires, signature),
      request.headers.range,
      response,
    );
  }
}
