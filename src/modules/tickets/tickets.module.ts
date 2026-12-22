import { Module } from '@nestjs/common';
import { TicketsService } from './tickets.service.js';
import { TicketsController } from './tickets.controller.js';
import { TicketUploadConcurrencyInterceptor, TicketUploadCsrfGuard, TicketUploadRateLimitGuard } from './ticket-upload-security.js';
import { TicketAccountGuard } from './ticket-account.guard.js';

@Module({
  controllers: [TicketsController],
  providers: [TicketsService, TicketAccountGuard, TicketUploadCsrfGuard, TicketUploadRateLimitGuard, TicketUploadConcurrencyInterceptor],
})
export class TicketsModule {}
