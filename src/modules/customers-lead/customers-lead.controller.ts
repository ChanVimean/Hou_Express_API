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
import { CustomersLeadService } from './customers-lead.service.js';
import { CreateCustomerLeadDto } from './dto/create-customer-lead.dto.js';
import { GetCustomersLeadQueryDto } from './dto/get-customers-lead-query.dto.js';
import { UpdateCustomerLeadDto } from './dto/update-customer-lead.dto.js';

@Controller('customers-lead')
@UseGuards(JwtAuthGuard, CustomerLeadAccessGuard)
export class CustomersLeadController {
  constructor(private readonly customersLeadService: CustomersLeadService) {}

  @Get()
  @RequirePermissions('customers-lead.view')
  findAll(@Query() query: GetCustomersLeadQueryDto) {
    return this.customersLeadService.findAll(query);
  }

  @Post()
  @RequirePermissions('customers-lead.add')
  create(
    @Body() createCustomerLeadDto: CreateCustomerLeadDto,
    @CurrentUser() user: AuthenticatedUser,
  ) {
    return this.customersLeadService.create(createCustomerLeadDto, user);
  }

  @Get(':id')
  @RequirePermissions('customers-lead.view')
  findOne(@Param('id', ParseUUIDPipe) id: string) {
    return this.customersLeadService.findOne(id);
  }

  @Patch(':id')
  @RequirePermissions('customers-lead.update')
  update(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: UpdateCustomerLeadDto,
    @CurrentUser() user: AuthenticatedUser,
  ) {
    return this.customersLeadService.update(id, dto, user);
  }

  @Delete(':id')
  @RequirePermissions('customers-lead.delete')
  remove(@Param('id', ParseUUIDPipe) id: string) {
    return this.customersLeadService.remove(id);
  }
}
