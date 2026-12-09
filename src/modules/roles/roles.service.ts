import {
  ConflictException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';

import { PrismaService } from '../../database/prisma.service.js';
import { Prisma } from '../../generated/prisma/client.js';

import { CreateRoleDto } from './dto/create-role.dto.js';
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

  async findAll() {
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

  async findOne(id: string) {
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

    if (!role) {
      throw new NotFoundException('Role not found');
    }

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
}
