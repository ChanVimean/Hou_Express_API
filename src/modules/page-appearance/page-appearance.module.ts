import { Module } from '@nestjs/common';
import { PageAppearanceController } from './controllers/page-appearance.controller.js';
import { PageAppearanceService } from './services/page-appearance.service.js';

@Module({
  controllers: [PageAppearanceController],
  providers: [PageAppearanceService],
})
export class PageAppearanceModule {}
