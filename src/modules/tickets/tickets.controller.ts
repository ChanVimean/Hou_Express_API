import {
  Body,
  Controller,
  Get,
  Param,
  ParseIntPipe,
  Post,
  Put,
  Query,
  UseGuards,
  UseInterceptors,
  UploadedFiles,
  Res,
  Header,
  StreamableFile,
  ForbiddenException,
} from '@nestjs/common';
import { FilesInterceptor } from '@nestjs/platform-express';
import type { Response } from 'express';
import 'multer';
import { UserRoles } from '../../common/constants/role.constants.js';
import { CurrentUser } from '../../common/decorators/current-user.decorator.js';
import { Roles } from '../../common/decorators/role.decorator.js';
import { JwtAuthGuard } from '../../common/guards/jwt-auth.guard.js';
import { RolesGuard } from '../../common/guards/role.guard.js';
import type { AuthenticatedUser } from '../auth/types/authenticated-user.type.js';
import { CreateTicketDto } from './dto/create-ticket.dto.js';
import { GetActionHistoryQueryDto } from './dto/get-action-history-query.dto.js';
import { GetTicketsQueryDto } from './dto/get-tickets-query.dto.js';
import { TicketActionDto } from './dto/ticket-action-dto.js';
import { TicketsService } from './tickets.service.js';
import { TicketUploadConcurrencyInterceptor, TicketUploadCsrfGuard, TicketUploadRateLimitGuard } from './ticket-upload-security.js';

@Controller('ticket')
export class TicketsController {
  constructor(private readonly ticketService: TicketsService) {}

  @Get('tickets')
  @UseGuards(JwtAuthGuard)
  async findAllTicket(
    @CurrentUser() user: AuthenticatedUser,
    @Query() query: GetTicketsQueryDto,
  ) {
    return this.ticketService.findAllTickets(query, user);
  }

  @Post('create')
  @UseGuards(JwtAuthGuard, TicketUploadCsrfGuard, TicketUploadRateLimitGuard)
  @UseInterceptors(TicketUploadConcurrencyInterceptor, FilesInterceptor('attachments', 5, {
    limits: { fileSize: 5 * 1024 * 1024, files: 5, fields: 8, fieldSize: 16 * 1024, parts: 13, fieldNameSize: 100 },
  }))
  async createTicket(
    @Body() createTicketDto: CreateTicketDto,
    @UploadedFiles() attachments: Express.Multer.File[],
    @CurrentUser() user: AuthenticatedUser,
  ) {
    if (user.role === UserRoles.STAFF && createTicketDto.requestedBy !== user.userId) {
      throw new ForbiddenException('Staff can only create tickets for themselves');
    }
    return this.ticketService.createTicket(createTicketDto, attachments ?? []);
  }

  @Get('attachments/:id')
  @UseGuards(JwtAuthGuard)
  @Header('Cache-Control', 'private, no-store')
  @Header('X-Content-Type-Options', 'nosniff')
  async getAttachment(
    @Param('id', ParseIntPipe) id: number,
    @CurrentUser() user: AuthenticatedUser,
    @Res({ passthrough: true }) response: Response,
  ) {
    const file = await this.ticketService.getAttachment(id, user);
    response.setHeader('Content-Type', 'image/webp');
    response.setHeader('Content-Length', String(file.size));
    response.setHeader('Content-Disposition', `inline; filename="${file.fileName}"`);
    const { createReadStream } = await import('node:fs');
    return new StreamableFile(createReadStream(file.path));
  }

  @UseGuards(JwtAuthGuard)
  @Get('category')
  async findAllCategory() {
    return this.ticketService.findAllCategory();
  }

  @Get('metrics')
  @UseGuards(JwtAuthGuard)
  async getTicketMetrics(@CurrentUser() user: AuthenticatedUser) {
    return this.ticketService.getTicketMetrics(user);
  }

  @Get('action/history')
  @UseGuards(JwtAuthGuard)
  async getActionHistory(
    @CurrentUser() user: AuthenticatedUser,
    @Query() query: GetActionHistoryQueryDto,
  ) {
    return this.ticketService.getActionHistory(query, user);
  }

  @Put(':id/approve')
  @UseGuards(JwtAuthGuard, RolesGuard)
  @Roles(
    UserRoles.SUPERVISOR,
    UserRoles.DEPARTMENT_MANAGER,
    UserRoles.CEO,
    UserRoles.ADMIN,
  )
  async approveTicket(
    @Param('id', ParseIntPipe) ticketId: number,
    @Body() dto: TicketActionDto,
    @CurrentUser() user: AuthenticatedUser,
  ) {
    return this.ticketService.approveTicket(ticketId, dto, user);
  }

  @UseGuards(JwtAuthGuard, RolesGuard)
  @Roles(
    UserRoles.SUPERVISOR,
    UserRoles.DEPARTMENT_MANAGER,
    UserRoles.CEO,
    UserRoles.ADMIN,
  )
  @Put(':id/reject')
  async rejectTicket(
    @Param('id', ParseIntPipe) ticketId: number,
    @Body() dto: TicketActionDto,
    @CurrentUser() user: AuthenticatedUser,
  ) {
    return this.ticketService.rejectTicket(ticketId, dto, user);
  }

  @UseGuards(JwtAuthGuard, RolesGuard)
  @Roles(
    UserRoles.SUPERVISOR,
    UserRoles.DEPARTMENT_MANAGER,
    UserRoles.CEO,
    UserRoles.ADMIN,
  )
  @Put(':id/pending')
  async pendingTicket(
    @Param('id', ParseIntPipe) ticketId: number,
    @Body() dto: TicketActionDto,
    @CurrentUser() user: AuthenticatedUser,
  ) {
    return this.ticketService.pendingTicket(ticketId, dto, user);
  }
}
