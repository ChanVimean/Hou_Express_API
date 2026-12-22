import {
  Body,
  Controller,
  Get,
  Put,
  UploadedFile,
  UseGuards,
  UseInterceptors,
} from '@nestjs/common';
import { FileInterceptor } from '@nestjs/platform-express';
import { memoryStorage } from 'multer';

import { CeoGuard } from '../../common/guards/ceo.guard.js';
import { JwtAuthGuard } from '../../common/guards/jwt-auth.guard.js';

import { CompanyInformationService } from './company-information.service.js';
import { PutCompanyInformationDto } from './dto/put-company-information.dto.js';

@Controller('company-information')
@UseGuards(JwtAuthGuard, CeoGuard)
export class CompanyInformationController {
  constructor(
    private readonly companyInformationService: CompanyInformationService,
  ) {}

  // GET COMPANY INFORMATION
  @Get()
  findOne() {
    return this.companyInformationService.findOne();
  }

  // SAVE COMPANY INFORMATION
  @Put()
  @UseInterceptors(
    FileInterceptor('logo', {
      storage: memoryStorage(),
      limits: {
        fileSize: 5 * 1024 * 1024,
        files: 1,
        fields: 9,
        fieldSize: 64 * 1024,
      },
    }),
  )
  save(
    @Body() dto: PutCompanyInformationDto,
    @UploadedFile() logo?: Express.Multer.File,
  ) {
    return this.companyInformationService.save(dto, logo);
  }
}
