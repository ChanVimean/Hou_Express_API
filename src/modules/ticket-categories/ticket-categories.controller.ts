import {
  Body,
  Controller,
  Delete,
  Get,
  Param,
  ParseIntPipe,
  Post,
  Put,
  Query,
  UseGuards,
} from '@nestjs/common';
import { UserRoles } from '../../common/constants/role.constants.js';
import { Roles } from '../../common/decorators/role.decorator.js';
import { JwtAuthGuard } from '../../common/guards/jwt-auth.guard.js';
import { RolesGuard } from '../../common/guards/role.guard.js';
import { TicketAccountGuard } from '../tickets/ticket-account.guard.js';
import { CreateTicketCategoryDto } from './dto/create-ticket-category.dto.js';
import { GetTicketCategoriesQuery } from './dto/get-ticket-categories-query.dto.js';
import { UpdateTicketCategoryDto } from './dto/update-ticket-category.dto.js';
import { TicketCategoriesService } from './ticket-categories.service.js';

@Controller('ticket-categories')
@UseGuards(JwtAuthGuard, TicketAccountGuard, RolesGuard)
@Roles(
  UserRoles.SUPERVISOR,
  UserRoles.DEPARTMENT_MANAGER,
  UserRoles.CEO,
  UserRoles.ADMIN,
)
export class TicketCategoriesController {
  constructor(
    private readonly ticketCategoriesService: TicketCategoriesService,
  ) {}

  @Post()
  create(@Body() createTicketCategoryDto: CreateTicketCategoryDto) {
    return this.ticketCategoriesService.create(createTicketCategoryDto);
  }

  @Get()
  findAll(@Query() query: GetTicketCategoriesQuery) {
    return this.ticketCategoriesService.findAll(query);
  }

  @Get(':id')
  findOne(@Param('id', ParseIntPipe) id: number) {
    return this.ticketCategoriesService.findOne(id);
  }

  @Put(':id')
  update(
    @Param('id', ParseIntPipe) id: number,
    @Body() updateTicketCategoryDto: UpdateTicketCategoryDto,
  ) {
    return this.ticketCategoriesService.update(id, updateTicketCategoryDto);
  }

  @Delete(':id')
  remove(@Param('id', ParseIntPipe) id: number) {
    return this.ticketCategoriesService.remove(id);
  }
}
