import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';

import { PrismaService } from '../../database/prisma.service.js';
import { Prisma } from '../../generated/prisma/client.js';
import { UserRoles } from '../../common/constants/role.constants.js';
import {
  INBOX_REPLY_PERMISSION_SLUGS,
  INBOX_VIEW_PERMISSION,
} from '../messages/inbox-reply-permission.js';

import { CreateRoleDto } from './dto/create-role.dto.js';
import { UpdateRolePermissionsDto } from './dto/update-role-permissions.dto.js';
import { UpdateRoleSidebarMenusDto } from './dto/update-role-sidebar-menus.dto.js';
import { UpdateRoleDto } from './dto/update-role.dto.js';

@Injectable()
export class RolesService {
  constructor(private readonly prisma: PrismaService) {}

  async create(createRoleDto: CreateRoleDto) {
    try {
      const role = await this.prisma.role.create({
        data: {
          name: createRoleDto.name.toUpperCase(),
          description: createRoleDto.description,
        },
        include: {
          _count: {
            select: {
              users: true,
            },
          },
        },
      });

      return {
        ...role,
        totalMembers: role._count.users,
        _count: undefined,
      };
    } catch (error) {
      this.handlePrismaError(error);
    }
  }

  async findAll(userId: string) {
    await this.requireInternalConfigurationAccess(userId);
    const roles = await this.prisma.role.findMany({
      orderBy: {
        createdAt: 'desc',
      },
      include: {
        _count: {
          select: {
            users: true,
          },
        },
      },
    });

    return roles.map((role) => ({
      ...role,
      totalMembers: role._count.users,
      _count: undefined,
    }));
  }

  async findOne(id: string, userId: string) {
    await this.requireInternalConfigurationAccess(userId);
    const role = await this.prisma.role.findUnique({
      where: { id },
      include: {
        _count: {
          select: {
            users: true,
          },
        },
      },
    });

    if (!role) throw new NotFoundException('Role not found');

    return {
      ...role,
      totalMembers: role._count.users,
      _count: undefined,
    };
  }

  async update(id: string, updateRoleDto: UpdateRoleDto) {
    try {
      const role = await this.prisma.role.update({
        where: { id },
        data: {
          ...updateRoleDto,
          ...(updateRoleDto.name !== undefined
            ? { name: updateRoleDto.name.toUpperCase() }
            : {}),
        },
        include: {
          _count: {
            select: {
              users: true,
            },
          },
        },
      });

      return {
        ...role,
        totalMembers: role._count.users,
        _count: undefined,
      };
    } catch (error) {
      this.handlePrismaError(error);
    }
  }

  async remove(id: string) {
    try {
      return await this.prisma.role.delete({
        where: { id },
      });
    } catch (error) {
      this.handlePrismaError(error);
    }
  }

  async findAllPermissions(userId: string) {
    await this.requireInternalConfigurationAccess(userId);
    return this.prisma.permission.findMany({
      orderBy: {
        name: 'asc',
      },
    });
  }

  async findRolePermissions(roleId: string, userId: string) {
    await this.requireInternalConfigurationAccess(userId);
    const role = await this.prisma.role.findUnique({
      where: { id: roleId },
      select: { id: true },
    });

    if (!role) throw new NotFoundException('Role not found');

    const assignments = await this.prisma.rolePermission.findMany({
      where: { roleId },
      select: {
        permissionId: true,
      },
    });

    return {
      roleId,
      permissionIds: assignments.map((assignment) => assignment.permissionId),
    };
  }

  async updateRolePermissions(roleId: string, dto: UpdateRolePermissionsDto) {
    return this.prisma.$transaction(async (tx) => {
      const role = await tx.role.findUnique({
        where: { id: roleId },
        select: { id: true },
      });

      if (!role) throw new NotFoundException('Role not found');

      const permissions = await tx.permission.findMany({
        where: {
          id: {
            in: dto.permissionIds,
          },
        },
        select: { slug: true },
      });

      if (permissions.length !== dto.permissionIds.length)
        throw new NotFoundException('One or more permissions were not found');

      const slugs = new Set(permissions.map(({ slug }) => slug));
      if (!slugs.has(INBOX_VIEW_PERMISSION) && INBOX_REPLY_PERMISSION_SLUGS.some(slug => slugs.has(slug))) {
        throw new BadRequestException({
          code: 'INBOX_VIEW_REQUIRED',
          message: 'Inbox reply permissions require Inbox view',
        });
      }

      await tx.rolePermission.deleteMany({
        where: { roleId },
      });

      if (dto.permissionIds.length > 0)
        await tx.rolePermission.createMany({
          data: dto.permissionIds.map((permissionId) => ({
            roleId,
            permissionId,
          })),
        });

      return {
        roleId,
        permissionIds: dto.permissionIds,
      };
    });
  }

  async findAllSidebarMenus(userId: string) {
    const actor = await this.requireActiveAccount(userId);
    if (actor.role.name === UserRoles.VISITOR) {
      throw new ForbiddenException(
        'Internal configuration is not available to this account',
      );
    }
    return this.prisma.sideBarMenu.findMany({
      where: {
        isActive: true,
      },
      orderBy: [{ sortOrder: 'asc' }, { label: 'asc' }],
      select: {
        id: true,
        key: true,
        label: true,
        parentId: true,
        sortOrder: true,
        isActive: true,
      },
    });
  }

  async findRoleSidebarMenus(roleId: string, userId: string) {
    const actor = await this.requireActiveAccount(userId);
    if (
      actor.role.name === UserRoles.VISITOR ||
      (actor.role.name !== UserRoles.CEO && actor.roleId !== roleId)
    ) {
      throw new ForbiddenException('You cannot view this role sidebar');
    }

    const role = await this.prisma.role.findUnique({
      where: { id: roleId },
      select: { id: true },
    });

    if (!role) throw new NotFoundException('Role not found');

    const assignments = await this.prisma.roleSideBarMenu.findMany({
      where: { roleId },
      select: {
        menuId: true,
      },
    });

    return {
      roleId,
      menuIds: assignments.map((assignment) => assignment.menuId),
    };
  }

  async updateRoleSidebarMenus(roleId: string, dto: UpdateRoleSidebarMenusDto) {
    return this.prisma.$transaction(async (tx) => {
      const role = await tx.role.findUnique({
        where: { id: roleId },
        select: { id: true },
      });

      if (!role) throw new NotFoundException('Role not found');

      const menuCount = await tx.sideBarMenu.count({
        where: {
          id: {
            in: dto.menuIds,
          },
          isActive: true,
        },
      });

      if (menuCount !== dto.menuIds.length) {
        throw new NotFoundException(
          'One or more sidebar menus were not found or are inactive',
        );
      }

      await tx.roleSideBarMenu.deleteMany({
        where: { roleId },
      });

      if (dto.menuIds.length > 0) {
        await tx.roleSideBarMenu.createMany({
          data: dto.menuIds.map((menuId) => ({
            roleId,
            menuId,
          })),
          skipDuplicates: true,
        });
      }

      return {
        roleId,
        menuIds: dto.menuIds,
      };
    });
  }

  // ===================== HELPER =====================

  private handlePrismaError(error: unknown): never {
    if (error instanceof Prisma.PrismaClientKnownRequestError) {
      switch (error.code) {
        case 'P2002':
          throw new ConflictException('Role name already exists');

        case 'P2003':
          throw new ConflictException(
            'Cannot delete this role because it is assigned to members',
          );

        case 'P2025':
          throw new NotFoundException('Role not found');
      }
    }

    throw error;
  }

  private async requireInternalConfigurationAccess(userId: string) {
    const actor = await this.requireActiveAccount(userId);
    if (
      actor.role.name === UserRoles.VISITOR ||
      actor.role.name === UserRoles.MERCHANT
    ) {
      throw new ForbiddenException(
        'Internal configuration is not available to this account',
      );
    }
    return actor;
  }

  private async requireActiveAccount(userId: string) {
    const actor = await this.prisma.user.findUnique({
      where: { id: userId },
      select: {
        status: true,
        roleId: true,
        role: {
          select: { name: true },
        },
      },
    });
    if (!actor || actor.status !== 1) {
      throw new ForbiddenException('An active account is required');
    }
    return actor;
  }
}
