import {
  Body,
  Controller,
  Delete,
  Get,
  Param,
  ParseUUIDPipe,
  Patch,
  Post,
  Query,
  UseGuards,
} from '@nestjs/common';
import { CurrentUser } from '../../common/decorators/current-user.decorator.js';
import { RequirePermissions } from '../../common/decorators/require-permissions.decorator.js';
import { JwtAuthGuard } from '../../common/guards/jwt-auth.guard.js';
import type { AuthenticatedUser } from '../auth/types/authenticated-user.type.js';
import { CustomerLeadAccessGuard } from './customer-lead-access.guard.js';
import { CustomersLeadActivitiesService } from './customer-lead-activities.service.js';
import { CreateActivityDto } from './dto/create-activity.dto.js';
import { UpdateActivityDto } from './dto/update-activity.dto.js';

@Controller('customers-lead-activities')
@UseGuards(JwtAuthGuard, CustomerLeadAccessGuard)
export class CustomersLeadActivitiesController {
  constructor(
    private readonly customersActivitiesLeadService: CustomersLeadActivitiesService,
  ) {}

  @Post()
  @RequirePermissions('customers-lead.activity.add')
  create(
    @Body() dto: CreateActivityDto,
    @CurrentUser() user: AuthenticatedUser,
  ) {
    return this.customersActivitiesLeadService.create(dto, user);
  }

  @Get()
  @RequirePermissions('customers-lead.view')
  findAll(@Query('customerLeadId', ParseUUIDPipe) customerLeadId: string) {
    return this.customersActivitiesLeadService.findAll(customerLeadId);
  }

  @Patch(':id')
  @RequirePermissions('customers-lead.update')
  update(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: UpdateActivityDto,
    @CurrentUser() user: AuthenticatedUser,
  ) {
    return this.customersActivitiesLeadService.update(id, dto, user);
  }

  @Delete(':id')
  @RequirePermissions('customers-lead.delete')
  remove(
    @Param('id', ParseUUIDPipe) id: string,
    @CurrentUser() user: AuthenticatedUser,
  ) {
    return this.customersActivitiesLeadService.remove(id, user);
  }
}
