import { Controller, Get, UseGuards } from '@nestjs/common';
import { CurrentUser } from '../../common/decorators/current-user.decorator.js';
import { JwtAuthGuard } from '../../common/guards/jwt-auth.guard.js';
import { OrganizationalChartService } from './organizational-chart.service.js';

@Controller('organizational-chart')
@UseGuards(JwtAuthGuard)
export class OrganizationalChartController {
  constructor(
    private readonly organizationalChartService: OrganizationalChartService,
  ) {}

  @Get()
  async findAll(@CurrentUser() user: { userId: string }) {
    return this.organizationalChartService.findAll(user.userId);
  }
}
