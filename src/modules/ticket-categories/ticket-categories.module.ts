import { Module } from '@nestjs/common';
import { TicketCategoriesService } from './ticket-categories.service.js';
import { TicketCategoriesController } from './ticket-categories.controller.js';

@Module({
  controllers: [TicketCategoriesController],
  providers: [TicketCategoriesService],
})
export class TicketCategoriesModule {}
