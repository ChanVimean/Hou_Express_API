import { Module } from '@nestjs/common';
import { AccessControlService } from './access-control.service.js';
import { AccessControlController } from './access-control.controller.js';
import { RolesModule } from './roles/roles.module.js';
import { PermissionsModule } from './permissions/permissions.module.js';

@Module({
  controllers: [AccessControlController],
  providers: [AccessControlService],
  imports: [RolesModule, PermissionsModule],
})
export class AccessControlModule {}
