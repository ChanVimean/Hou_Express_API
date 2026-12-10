import {
  Body,
  Controller,
  Get,
  Param,
  ParseUUIDPipe,
  Put,
  Query,
  UseGuards,
} from '@nestjs/common';

import { JwtAuthGuard } from '../../common/guards/jwt-auth.guard.js';

import { UpdateRolePermissionsDto } from './dto/update-role-permissions.dto.js';
import { PermissionTemplatesService } from './permission-templates.service.js';

@Controller('permission-templates')
@UseGuards(JwtAuthGuard)
export class PermissionTemplatesController {
  constructor(
    private readonly permissionTemplatesService: PermissionTemplatesService,
  ) {}

  @Get('permissions')
  @UseGuards(JwtAuthGuard)
  findAllPermissions(@Query('search') search?: string) {
    return this.permissionTemplatesService.findAllPermissions(search);
  }

  @Get()
  findAll(@Query('search') search?: string) {
    return this.permissionTemplatesService.findAll(search);
  }

  @Get(':roleId')
  findOne(@Param('roleId', new ParseUUIDPipe()) roleId: string) {
    return this.permissionTemplatesService.findOne(roleId);
  }

  @Put(':roleId')
  update(
    @Param('roleId', new ParseUUIDPipe()) roleId: string,
    @Body() updateDto: UpdateRolePermissionsDto,
  ) {
    return this.permissionTemplatesService.update(roleId, updateDto);
  }
}
