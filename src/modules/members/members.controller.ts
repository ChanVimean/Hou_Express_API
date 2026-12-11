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
  create(@Body() createMemberDto: CreateMemberDto) {
    return this.membersService.create(createMemberDto);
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
  ) {
    return this.membersService.update(id, updateMemberDto);
  }

  @Patch(':id/status')
  updateStatus(
    @Param('id', new ParseUUIDPipe()) id: string,
    @Body() dto: UpdateMemberStatusDto,
  ) {
    return this.membersService.updateStatus(id, dto);
  }

  @Delete(':id')
  remove(@Param('id', new ParseUUIDPipe()) id: string) {
    return this.membersService.remove(id);
  }
}
