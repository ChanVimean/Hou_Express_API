import { Module } from '@nestjs/common';
import { TicketCategoriesService } from './ticket-categories.service.js';
import { TicketCategoriesController } from './ticket-categories.controller.js';
import { TicketAccountGuard } from '../tickets/ticket-account.guard.js';

@Module({
  controllers: [TicketCategoriesController],
  providers: [TicketCategoriesService, TicketAccountGuard],
})
export class TicketCategoriesModule {}
