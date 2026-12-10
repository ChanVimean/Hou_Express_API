import { Module } from '@nestjs/common';
import { PermissionTemplatesService } from './permission-templates.service.js';
import { PermissionTemplatesController } from './permission-templates.controller.js';

@Module({
  controllers: [PermissionTemplatesController],
  providers: [PermissionTemplatesService],
})
export class PermissionTemplatesModule {}
