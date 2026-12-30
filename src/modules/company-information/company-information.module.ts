import { Module } from '@nestjs/common';

import { CompanyInformationController } from './company-information.controller.js';
import { CompanyInformationService } from './company-information.service.js';

@Module({
  controllers: [CompanyInformationController],
  providers: [CompanyInformationService],
})
export class CompanyInformationModule {}
