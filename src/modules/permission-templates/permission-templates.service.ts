import {
  BadRequestException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';

import { PrismaService } from '../../database/prisma.service.js';
import { UpdateRolePermissionsDto } from './dto/update-role-permissions.dto.js';

@Injectable()
export class PermissionTemplatesService {
  constructor(private readonly prisma: PrismaService) {}

  // Get all role templates
  async findAll(search?: string) {
    const keyword = search?.trim();

    const roles = await this.prisma.role.findMany({
      where: keyword
        ? {
            OR: [
              { name: { contains: keyword } },
              { description: { contains: keyword } },
            ],
          }
        : undefined,

      orderBy: {
        name: 'asc',
      },

      include: {
        _count: {
          select: {
            users: true,
            permissions: true,
          },
        },
      },
    });

    return roles.map(({ _count, ...role }) => ({
      ...role,
      totalMembers: _count.users,
      totalPermissions: _count.permissions,
    }));
  }

  // Get available permissions
  async findAllPermissions(search?: string) {
    const keyword = search?.trim();

    return this.prisma.permission.findMany({
      where: keyword
        ? {
            OR: [
              { name: { contains: keyword } },
              { slug: { contains: keyword } },
              { description: { contains: keyword } },
            ],
          }
        : undefined,

      orderBy: {
        name: 'asc',
      },
    });
  }

  // Get permissions assigned to one role
  async findOne(roleId: string) {
    const role = await this.prisma.role.findUnique({
      where: { id: roleId },
      select: { id: true },
    });

    if (!role) {
      throw new NotFoundException('Role not found');
    }

    const assignments = await this.prisma.rolePermission.findMany({
      where: { roleId },
      select: {
        permissionId: true,
      },
    });

    return assignments.map((assignment) => assignment.permissionId);
  }

  // Replace role permission assignments
  async update(roleId: string, updateDto: UpdateRolePermissionsDto) {
    const { permissionIds } = updateDto;

    return this.prisma.$transaction(async (tx) => {
      // Verify role
      const role = await tx.role.findUnique({
        where: { id: roleId },
        select: { id: true },
      });

      if (!role) {
        throw new NotFoundException('Role not found');
      }

      // Verify all submitted permissions exist
      if (permissionIds.length > 0) {
        const existingCount = await tx.permission.count({
          where: {
            id: {
              in: permissionIds,
            },
          },
        });

        if (existingCount !== permissionIds.length) {
          throw new BadRequestException('One or more permissions do not exist');
        }
      }

      // Remove previous assignments
      await tx.rolePermission.deleteMany({
        where: { roleId },
      });

      // Insert new assignments
      if (permissionIds.length > 0) {
        await tx.rolePermission.createMany({
          data: permissionIds.map((permissionId) => ({
            roleId,
            permissionId,
          })),
        });
      }

      return {
        roleId,
        permissionIds,
      };
    });
  }
}
