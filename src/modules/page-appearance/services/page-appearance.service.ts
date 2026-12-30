import {
  BadRequestException,
  ConflictException,
  Injectable,
  Logger,
  NotFoundException,
} from '@nestjs/common';

import { fileTypeFromBuffer } from 'file-type';
import { randomUUID } from 'node:crypto';
import sharp from 'sharp';

import { StorageService } from '../../../common/assets/storage.service.js';
import { PrismaService } from '../../../database/prisma.service.js';
import { Prisma } from '../../../generated/prisma/client.js';

import {
  AppearanceArea,
  AppearanceDisplayMode,
  AppearanceMediaType,
  AppearancePage,
} from '../../../generated/prisma/enums.js';

import {
  APPEARANCE_FOLDER,
  APPEARANCE_IMAGE_MAX_PIXELS,
  APPEARANCE_IMAGE_MAX_SIZE,
  APPEARANCE_IMAGE_QUALITY,
  APPEARANCE_IMAGE_TYPES,
  APPEARANCE_VIDEO_MAX_SIZE,
  APPEARANCE_VIDEO_TYPES,
} from '../constants/page-appearance.constants.js';

import { SavePageAppearanceDto } from '../dto/save-page-appearance.dto.js';

interface ProcessedMedia {
  buffer: Buffer;
  filename: string;
  mimeType: string;
  mediaType: AppearanceMediaType;
}

@Injectable()
export class PageAppearanceService {
  private readonly logger = new Logger(PageAppearanceService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly storageService: StorageService,
  ) {}

  // ===================== READ =====================

  async findAll() {
    const appearances = await this.prisma.pageAppearance.findMany({
      orderBy: [{ page: 'asc' }, { area: 'asc' }],
    });

    return {
      success: true,
      message: 'Page appearances retrieved successfully',
      data: appearances,
    };
  }

  async findByPage(page: AppearancePage) {
    const appearances = await this.prisma.pageAppearance.findMany({
      where: { page },
      select: {
        area: true,
        mediaType: true,
        mediaUrl: true,
        redirectUrl: true,
        displayMode: true,
      },
    });

    return {
      success: true,
      message: 'Page appearance retrieved successfully',
      data: appearances,
    };
  }

  // ===================== SAVE =====================

  async save(dto: SavePageAppearanceDto, file?: Express.Multer.File) {
    const { page, area, displayMode, redirectUrl } = dto;

    this.validateArea(page, area);

    if (page === AppearancePage.REGISTER) {
      if (redirectUrl)
        throw new BadRequestException(
          'Redirect URL is not supported for registration cards',
        );

      if (file && !APPEARANCE_IMAGE_TYPES.includes(file.mimetype))
        throw new BadRequestException('Registration cards only support images');
    }

    const nextRedirectUrl = redirectUrl === '' ? null : redirectUrl;

    const uploaded = file ? await this.uploadMedia(file) : null;

    try {
      const result = await this.prisma.$transaction(
        async (tx) => {
          const existing = await tx.pageAppearance.findUnique({
            where: {
              page_area: { page, area },
            },
          });

          const media = uploaded ?? existing;

          if (!media) {
            throw new BadRequestException(
              'Media is required for the first upload',
            );
          }

          const appearance = await tx.pageAppearance.upsert({
            where: {
              page_area: { page, area },
            },
            create: {
              page,
              area,
              mediaType: media.mediaType,
              mediaUrl: media.mediaUrl,
              displayMode: displayMode ?? AppearanceDisplayMode.COVER,
              redirectUrl: nextRedirectUrl ?? null,
            },
            update: {
              mediaType: media.mediaType,
              mediaUrl: media.mediaUrl,
              displayMode: displayMode ?? existing?.displayMode,
              redirectUrl:
                nextRedirectUrl === undefined
                  ? existing?.redirectUrl
                  : nextRedirectUrl,
            },
          });

          return {
            appearance,
            oldMediaUrl: existing?.mediaUrl,
          };
        },
        {
          isolationLevel: Prisma.TransactionIsolationLevel.Serializable,
        },
      );

      if (
        result.oldMediaUrl &&
        result.oldMediaUrl !== result.appearance.mediaUrl
      ) {
        await this.cleanupUnreferencedMedia(result.oldMediaUrl);
      }

      return {
        success: true,
        message: 'Page appearance saved successfully',
        data: result.appearance,
      };
    } catch (error) {
      if (uploaded) {
        await this.cleanupUnreferencedMedia(uploaded.mediaUrl);
      }

      if (
        error instanceof Prisma.PrismaClientKnownRequestError &&
        ['P2002', 'P2034'].includes(error.code)
      ) {
        throw new ConflictException(
          'Page appearance has changed. Please refresh and try again.',
        );
      }

      throw error;
    }
  }

  // ===================== REMOVE =====================

  async remove(page: AppearancePage, area: AppearanceArea) {
    this.validateArea(page, area);

    try {
      const appearance = await this.prisma.pageAppearance.delete({
        where: {
          page_area: { page, area },
        },
      });

      await this.cleanupUnreferencedMedia(appearance.mediaUrl);

      return {
        success: true,
        message: 'Default appearance restored successfully',
      };
    } catch (error) {
      if (
        error instanceof Prisma.PrismaClientKnownRequestError &&
        error.code === 'P2025'
      ) {
        throw new NotFoundException('Page appearance not found');
      }

      throw error;
    }
  }

  // ===================== AREA VALIDATION =====================
  private validateArea(page: AppearancePage, area: AppearanceArea) {
    const allowedAreas: Record<AppearancePage, AppearanceArea[]> = {
      LOGIN: [AppearanceArea.LEFT_BANNER],
      REGISTER: [AppearanceArea.VISITOR_CARD, AppearanceArea.MERCHANT_CARD],
    };

    if (!allowedAreas[page]?.includes(area)) {
      throw new BadRequestException(`Invalid appearance area for ${page}`);
    }
  }

  // ===================== MEDIA VALIDATION =====================

  private async validateMedia(file: Express.Multer.File) {
    if (!file?.buffer?.length) {
      throw new BadRequestException('Media file is required');
    }

    if (file.buffer.length > APPEARANCE_VIDEO_MAX_SIZE) {
      throw new BadRequestException('Media exceeds 50 MB');
    }

    const detected = await fileTypeFromBuffer(file.buffer).catch(
      () => undefined,
    );

    if (!detected || detected.mime !== file.mimetype) {
      throw new BadRequestException('Invalid media format');
    }

    const isImage = APPEARANCE_IMAGE_TYPES.includes(detected.mime);
    const isVideo = APPEARANCE_VIDEO_TYPES.includes(detected.mime);

    if (!isImage && !isVideo) {
      throw new BadRequestException(
        'Only JPEG, PNG, WebP, MP4 and WebM are supported',
      );
    }

    if (isImage && file.buffer.length > APPEARANCE_IMAGE_MAX_SIZE) {
      throw new BadRequestException('Image exceeds 5 MB');
    }

    return {
      mimeType: detected.mime,
      mediaType: isImage
        ? AppearanceMediaType.IMAGE
        : AppearanceMediaType.VIDEO,
    };
  }

  // ===================== IMAGE PROCESSING =====================

  private async processImage(
    file: Express.Multer.File,
  ): Promise<ProcessedMedia> {
    try {
      const buffer = await sharp(file.buffer, {
        limitInputPixels: APPEARANCE_IMAGE_MAX_PIXELS,
        failOn: 'error',
      })
        .rotate()
        .resize({
          width: 2560,
          height: 2560,
          fit: 'inside',
          withoutEnlargement: true,
        })
        .webp({
          quality: APPEARANCE_IMAGE_QUALITY,
        })
        .toBuffer();

      return {
        buffer,
        filename: `${randomUUID()}.webp`,
        mimeType: 'image/webp',
        mediaType: AppearanceMediaType.IMAGE,
      };
    } catch {
      throw new BadRequestException('Invalid, corrupted or oversized image');
    }
  }

  // ===================== VIDEO PROCESSING =====================

  private processVideo(
    file: Express.Multer.File,
    mimeType: string,
  ): ProcessedMedia {
    const extension = mimeType === 'video/mp4' ? 'mp4' : 'webm';

    return {
      buffer: file.buffer,
      filename: `${randomUUID()}.${extension}`,
      mimeType,
      mediaType: AppearanceMediaType.VIDEO,
    };
  }

  // ===================== MEDIA UPLOAD =====================

  private async uploadMedia(file: Express.Multer.File) {
    const validated = await this.validateMedia(file);

    const processed =
      validated.mediaType === AppearanceMediaType.IMAGE
        ? await this.processImage(file)
        : this.processVideo(file, validated.mimeType);

    const storedFile = await this.storageService.create({
      folder: APPEARANCE_FOLDER,
      filename: processed.filename,
      file: {
        originalName: processed.filename,
        mimeType: processed.mimeType,
        buffer: processed.buffer,
      },
    });

    return {
      mediaUrl: storedFile.path,
      mediaType: processed.mediaType,
    };
  }

  // ===================== MEDIA CLEANUP =====================

  private async cleanupMedia(path: string): Promise<void> {
    try {
      await this.storageService.delete(path);
    } catch (error) {
      if (error instanceof NotFoundException) {
        return;
      }

      this.logger.warn(`Failed to remove appearance media: ${path}`);
    }
  }

  private async cleanupUnreferencedMedia(path: string): Promise<void> {
    try {
      const referenced = await this.prisma.pageAppearance.findFirst({
        where: { mediaUrl: path },
        select: { id: true },
      });

      if (!referenced) {
        await this.cleanupMedia(path);
      }
    } catch {
      this.logger.warn(`Unable to verify appearance media cleanup: ${path}`);
    }
  }
}
