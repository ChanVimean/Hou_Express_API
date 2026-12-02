import { Module } from '@nestjs/common';
import { AccessControlService } from './access-control.service.js';
import { AccessControlController } from './access-control.controller.js';

@Module({
  controllers: [AccessControlController],
  providers: [AccessControlService],
})
export class AccessControlModule {}
