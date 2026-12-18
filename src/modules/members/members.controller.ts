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

import { UserRoles } from '../../common/constants/role.constants.js';
import { CurrentUser } from '../../common/decorators/current-user.decorator.js';
import { Roles } from '../../common/decorators/role.decorator.js';
import { JwtAuthGuard } from '../../common/guards/jwt-auth.guard.js';
import { RolesGuard } from '../../common/guards/role.guard.js';

import { CreateMemberDto } from './dto/create-member.dto.js';
import { FindMembersDto } from './dto/fine-members.dto.js';
import { UpdateMemberStatusDto } from './dto/update-member-status.dto.js';
import { UpdateMemberDto } from './dto/update-member.dto.js';
import { MembersService } from './members.service.js';

@Controller('members')
@UseGuards(JwtAuthGuard, RolesGuard)
@Roles(
  UserRoles.SUPERVISOR,
  UserRoles.DEPARTMENT_MANAGER,
  UserRoles.CEO,
  UserRoles.ADMIN,
)
export class MembersController {
  constructor(private readonly membersService: MembersService) {}

  @Post('/new')
  create(@Body() createMemberDto: CreateMemberDto, @CurrentUser() user: { userId: string }) {
    return this.membersService.create(createMemberDto, user.userId);
  }

  @Get()
  findAll(@Query() query: FindMembersDto) {
    return this.membersService.findAll(query);
  }

  @Get(':id')
  findOne(@Param('id', new ParseUUIDPipe()) id: string) {
    return this.membersService.findOne(id);
  }

  @Patch(':id')
  update(
    @Param('id', new ParseUUIDPipe()) id: string,
    @Body() updateMemberDto: UpdateMemberDto,
    @CurrentUser() user: { userId: string },
  ) {
    return this.membersService.update(id, updateMemberDto, user.userId);
  }

  @Patch(':id/status')
  updateStatus(
    @Param('id', new ParseUUIDPipe()) id: string,
    @Body() dto: UpdateMemberStatusDto,
    @CurrentUser() user: { userId: string },
  ) {
    return this.membersService.updateStatus(id, dto, user.userId);
  }

  @Delete(':id')
  remove(@Param('id', new ParseUUIDPipe()) id: string, @CurrentUser() user: { userId: string }) {
    return this.membersService.remove(id, user.userId);
  }
}
