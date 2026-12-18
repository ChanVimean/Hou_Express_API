import { Module } from '@nestjs/common';
import { TicketsService } from './tickets.service.js';
import { TicketsController } from './tickets.controller.js';
import { TicketUploadConcurrencyInterceptor, TicketUploadCsrfGuard, TicketUploadRateLimitGuard } from './ticket-upload-security.js';

@Module({
  controllers: [TicketsController],
  providers: [TicketsService, TicketUploadCsrfGuard, TicketUploadRateLimitGuard, TicketUploadConcurrencyInterceptor],
})
export class TicketsModule {}
