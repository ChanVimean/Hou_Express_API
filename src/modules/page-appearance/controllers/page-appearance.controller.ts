import {
  Body,
  Controller,
  Delete,
  Get,
  Param,
  ParseEnumPipe,
  Put,
  UploadedFile,
  UseGuards,
  UseInterceptors,
} from '@nestjs/common';
import { FileInterceptor } from '@nestjs/platform-express';
import { memoryStorage } from 'multer';

import { CeoGuard } from '../../../common/guards/ceo.guard.js';
import { JwtAuthGuard } from '../../../common/guards/jwt-auth.guard.js';

import {
  AppearanceArea,
  AppearancePage,
} from '../../../generated/prisma/enums.js';

import { APPEARANCE_VIDEO_MAX_SIZE } from '../constants/page-appearance.constants.js';
import { SavePageAppearanceDto } from '../dto/save-page-appearance.dto.js';
import { PageAppearanceService } from '../services/page-appearance.service.js';

@Controller('page-appearance')
export class PageAppearanceController {
  constructor(private readonly pageAppearanceService: PageAppearanceService) {}

  // ===================== PUBLIC =====================

  @Get('public/:page')
  async findByPage(
    @Param('page', new ParseEnumPipe(AppearancePage))
    page: AppearancePage,
  ) {
    return this.pageAppearanceService.findByPage(page);
  }

  // ===================== ADMIN =====================

  @Get()
  @UseGuards(JwtAuthGuard, CeoGuard)
  async findAll() {
    return this.pageAppearanceService.findAll();
  }

  @Put()
  @UseGuards(JwtAuthGuard, CeoGuard)
  @UseInterceptors(
    FileInterceptor('media', {
      storage: memoryStorage(),
      limits: {
        fileSize: APPEARANCE_VIDEO_MAX_SIZE,
        files: 1,
        fields: 4,
      },
    }),
  )
  async save(
    @Body() dto: SavePageAppearanceDto,
    @UploadedFile() media?: Express.Multer.File,
  ) {
    return this.pageAppearanceService.save(dto, media);
  }

  @Delete(':page/:area')
  @UseGuards(JwtAuthGuard, CeoGuard)
  async remove(
    @Param('page', new ParseEnumPipe(AppearancePage))
    page: AppearancePage,

    @Param('area', new ParseEnumPipe(AppearanceArea))
    area: AppearanceArea,
  ) {
    return this.pageAppearanceService.remove(page, area);
  }
}
