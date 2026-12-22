import { Module } from '@nestjs/common';
import { CustomersLeadActivitiesController } from './customer-lead-activities.controller.js';
import { CustomersLeadActivitiesService } from './customer-lead-activities.service.js';
import { CustomersLeadController } from './customers-lead.controller.js';
import { CustomersLeadService } from './customers-lead.service.js';
import { CustomerLeadAccessGuard } from './customer-lead-access.guard.js';

@Module({
  controllers: [CustomersLeadController, CustomersLeadActivitiesController],
  providers: [
    CustomersLeadService,
    CustomersLeadActivitiesService,
    CustomerLeadAccessGuard,
  ],
})
export class CustomersLeadModule {}
