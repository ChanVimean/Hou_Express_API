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
  findAll() {
    return this.rolesService.findAll();
  }

  @Get('permissions')
  findAllPermissions() {
    return this.rolesService.findAllPermissions();
  }

  @Get('sidebar-menus')
  findAllSidebarMenus() {
    return this.rolesService.findAllSidebarMenus();
  }

  // ===================== ROLE PERMISSIONS =====================

  @Get(':roleId/permissions')
  findRolePermissions(@Param('roleId', new ParseUUIDPipe()) roleId: string) {
    return this.rolesService.findRolePermissions(roleId);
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
  findRoleSidebarMenus(@Param('roleId', new ParseUUIDPipe()) roleId: string) {
    return this.rolesService.findRoleSidebarMenus(roleId);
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
  findOne(@Param('id', new ParseUUIDPipe()) id: string) {
    return this.rolesService.findOne(id);
  }
}
