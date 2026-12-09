import { Controller, Get, UseGuards } from '@nestjs/common';
import { JwtAuthGuard } from '../../common/guards/jwt-auth.guard.js';
import { OrganizationalChartService } from './organizational-chart.service.js';

@Controller('organizational-chart')
@UseGuards(JwtAuthGuard)
export class OrganizationalChartController {
  constructor(
    private readonly organizationalChartService: OrganizationalChartService,
  ) {}

  @Get()
  async findAll() {
    return this.organizationalChartService.findAll();
  }
}
