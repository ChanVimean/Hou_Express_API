import { Module } from '@nestjs/common';
import { OrganizationalChartService } from './organizational-chart.service.js';
import { OrganizationalChartController } from './organizational-chart.controller.js';

@Module({
  controllers: [OrganizationalChartController],
  providers: [OrganizationalChartService],
})
export class OrganizationalChartModule {}
