import {
  Body,
  Controller,
  Delete,
  Get,
  Param,
  ParseUUIDPipe,
  Post,
  Put,
  UseGuards,
} from '@nestjs/common';

import { JwtAuthGuard } from '../../common/guards/jwt-auth.guard.js';
import { CeoGuard } from '../../common/guards/ceo.guard.js';
import { CurrentUser } from '../../common/decorators/current-user.decorator.js';
import { RolesService } from './roles.service.js';

import { CreateRoleDto } from './dto/create-role.dto.js';
import { UpdateRolePermissionsDto } from './dto/update-role-permissions.dto.js';
import { UpdateRoleSidebarMenusDto } from './dto/update-role-sidebar-menus.dto.js';
import { UpdateRoleDto } from './dto/update-role.dto.js';

@Controller('roles')
@UseGuards(JwtAuthGuard)
export class RolesController {
  constructor(private readonly rolesService: RolesService) {}

  // ===================== ROLE CRUD =====================

  @Post()
  @UseGuards(CeoGuard)
  create(@Body() dto: CreateRoleDto) {
    return this.rolesService.create(dto);
  }

  @Get()
  findAll(@CurrentUser() user: { userId: string }) {
    return this.rolesService.findAll(user.userId);
  }

  @Get('permissions')
  findAllPermissions(@CurrentUser() user: { userId: string }) {
    return this.rolesService.findAllPermissions(user.userId);
  }

  @Get('sidebar-menus')
  findAllSidebarMenus(@CurrentUser() user: { userId: string }) {
    return this.rolesService.findAllSidebarMenus(user.userId);
  }

  // ===================== ROLE PERMISSIONS =====================

  @Get(':roleId/permissions')
  findRolePermissions(
    @Param('roleId', new ParseUUIDPipe()) roleId: string,
    @CurrentUser() user: { userId: string },
  ) {
    return this.rolesService.findRolePermissions(roleId, user.userId);
  }

  @Put(':roleId/permissions')
  @UseGuards(CeoGuard)
  updateRolePermissions(
    @Param('roleId', new ParseUUIDPipe()) roleId: string,
    @Body() dto: UpdateRolePermissionsDto,
  ) {
    return this.rolesService.updateRolePermissions(roleId, dto);
  }

  // ===================== ROLE SIDEBAR MENUS =====================

  @Get(':roleId/sidebar-menus')
  findRoleSidebarMenus(
    @Param('roleId', new ParseUUIDPipe()) roleId: string,
    @CurrentUser() user: { userId: string },
  ) {
    return this.rolesService.findRoleSidebarMenus(roleId, user.userId);
  }

  @Put(':roleId/sidebar-menus')
  @UseGuards(CeoGuard)
  updateRoleSidebarMenus(
    @Param('roleId', new ParseUUIDPipe()) roleId: string,
    @Body() dto: UpdateRoleSidebarMenusDto,
  ) {
    return this.rolesService.updateRoleSidebarMenus(roleId, dto);
  }

  // ===================== ROLE UPDATE / DELETE =====================

  @Put(':id')
  @UseGuards(CeoGuard)
  update(
    @Param('id', new ParseUUIDPipe()) id: string,
    @Body() dto: UpdateRoleDto,
  ) {
    return this.rolesService.update(id, dto);
  }

  @Delete(':id')
  @UseGuards(CeoGuard)
  remove(@Param('id', new ParseUUIDPipe()) id: string) {
    return this.rolesService.remove(id);
  }

  // Keep dynamic GET route last
  @Get(':id')
  findOne(
    @Param('id', new ParseUUIDPipe()) id: string,
    @CurrentUser() user: { userId: string },
  ) {
    return this.rolesService.findOne(id, user.userId);
  }
}
