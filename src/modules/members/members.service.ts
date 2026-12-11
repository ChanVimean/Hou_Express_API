
import {
  ConflictException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';

import * as bcrypt from 'bcrypt';

import { PrismaService } from '../../database/prisma.service.js';
import { Prisma } from '../../generated/prisma/client.js';

import { CreateMemberDto } from './dto/create-member.dto.js';
import { FindMembersDto } from './dto/fine-members.dto.js';
import { UpdateMemberDto } from './dto/update-member.dto.js';
import { UpdateMemberStatusDto } from './dto/update-member-status.dto.js';

@Injectable()
export class MembersService {
  constructor(private readonly prisma: PrismaService) {}

  // ===================== CREATE MEMBER =====================

  async create(dto: CreateMemberDto) {
    const email = dto.email.trim().toLowerCase();

    const existingUser = await this.prisma.user.findUnique({
      where: { email },
    });

    if (existingUser) {
      throw new ConflictException('Email already exists');
    }

    const role = await this.prisma.role.findUnique({
      where: { id: dto.roleId },
    });

    if (!role) {
      throw new NotFoundException('Role not found');
    }

    const hashedPassword = await bcrypt.hash(dto.password, 12);

    const member = await this.prisma.user.create({
      data: {
        name: dto.name.trim(),
        email,
        hashPassword: hashedPassword,
        phone: dto.phone,
        roleId: dto.roleId,
        status: dto.status,
      },
      select: {
        id: true,
        name: true,
        email: true,
        phone: true,
        status: true,
        roleId: true,
        role: {
          select: {
            id: true,
            name: true,
          },
        },
        createdAt: true,
        updatedAt: true,
      },
    });

    return {
      success: true,
      message: 'Member created successfully',
      data: member,
    };
  }

  // ===================== FIND ALL MEMBERS =====================

  async findAll(query: FindMembersDto) {
    const page = query.page ?? 1;
    const limit = query.limit ?? 10;
    const skip = (page - 1) * limit;

    const where: Prisma.UserWhereInput = {};

    // Global search.
    if (query.search?.trim()) {
      const search = query.search.trim();

      where.OR = [
        {
          name: {
            contains: search,
          },
        },
        {
          email: {
            contains: search,
          },
        },
        {
          phone: {
            contains: search,
          },
        },
        {
          role: {
            name: {
              contains: search,
            },
          },
        },
      ];
    }

    // Individual filters.
    if (query.name?.trim()) {
      where.name = {
        contains: query.name.trim(),
      };
    }

    if (query.email?.trim()) {
      where.email = {
        contains: query.email.trim(),
      };
    }

    if (query.phone?.trim()) {
      where.phone = {
        contains: query.phone.trim(),
      };
    }

    if (query.role?.trim()) {
      where.role = {
        name: {
          contains: query.role.trim(),
        },
      };
    }

    if (query.status !== undefined) {
      where.status = query.status;
    }

    const [members, total] = await this.prisma.$transaction([
      this.prisma.user.findMany({
        where,
        skip,
        take: limit,
        orderBy: {
          createdAt: 'desc',
        },
        include: {
          role: true,
        },
      }),
      this.prisma.user.count({
        where,
      }),
    ]);

    const totalPage = Math.ceil(total / limit);

    return {
      message: 'Members retrieved successfully',
      data: members.map((member) => ({
        id: member.id,
        name: member.name,
        email: member.email,
        phone: member.phone,
        profile: member.profile,
        status: member.status,
        roleId: member.roleId,
        role: member.role,
        createdAt: member.createdAt,
        updatedAt: member.updatedAt,
      })),
      pagination: {
        page,
        limit,
        total,
        totalPage,
        hasNext: page < totalPage,
        hasPrevious: page > 1 && total > 0,
      },
    };
  }

  // ===================== FIND ONE MEMBER =====================

  async findOne(id: string) {
    const member = await this.prisma.user.findUnique({
      where: { id },
      select: {
        id: true,
        name: true,
        email: true,
        phone: true,
        profile: true,
        status: true,
        roleId: true,
        role: {
          select: {
            id: true,
            name: true,
          },
        },
        createdAt: true,
        updatedAt: true,
      },
    });

    if (!member) {
      throw new NotFoundException('Member not found');
    }

    return {
      success: true,
      data: member,
    };
  }

  // ===================== UPDATE MEMBER =====================

  async update(id: string, dto: UpdateMemberDto) {
    const existingMember = await this.prisma.user.findUnique({
      where: { id },
    });

    if (!existingMember) {
      throw new NotFoundException('Member not found');
    }

    // Check duplicate email.
    if (dto.email !== undefined) {
      const email = dto.email.trim().toLowerCase();

      const duplicateEmail = await this.prisma.user.findUnique({
        where: { email },
      });

      if (duplicateEmail && duplicateEmail.id !== id) {
        throw new ConflictException('Email already exists');
      }
    }

    // Validate new role.
    if (dto.roleId !== undefined) {
      const role = await this.prisma.role.findUnique({
        where: { id: dto.roleId },
      });

      if (!role) {
        throw new NotFoundException('Role not found');
      }
    }

    // Prepare update data.
    const updateData: Prisma.UserUncheckedUpdateInput = {};

    if (dto.name !== undefined) {
      updateData.name = dto.name.trim();
    }

    if (dto.email !== undefined) {
      updateData.email = dto.email.trim().toLowerCase();
    }

    if (dto.phone !== undefined) {
      updateData.phone = dto.phone;
    }

    if (dto.roleId !== undefined) {
      updateData.roleId = dto.roleId;
    }

    if (dto.status !== undefined) {
      updateData.status = dto.status;
    }

    // Only hash password when a new password is provided.
    if (dto.password) {
      updateData.hashPassword = await bcrypt.hash(dto.password, 12);
    }

    try {
      const updatedMember = await this.prisma.user.update({
        where: { id },
        data: updateData,
        select: {
          id: true,
          name: true,
          email: true,
          phone: true,
          profile: true,
          status: true,
          roleId: true,
          role: {
            select: {
              id: true,
              name: true,
            },
          },
          createdAt: true,
          updatedAt: true,
        },
      });

      return {
        success: true,
        message: 'Member updated successfully',
        data: updatedMember,
      };
    } catch (error) {
      this.handlePrismaError(error);
    }
  }

  // ===================== UPDATE MEMBER STATUS =====================

  async updateStatus(id: string, dto: UpdateMemberStatusDto) {
    const member = await this.prisma.user.findUnique({
      where: { id },
    });

    if (!member) {
      throw new NotFoundException('Member not found');
    }

    const updatedMember = await this.prisma.user.update({
      where: { id },
      data: {
        status: dto.status,
      },
      select: {
        id: true,
        name: true,
        email: true,
        phone: true,
        status: true,
        role: {
          select: {
            id: true,
            name: true,
          },
        },
      },
    });

    return {
      success: true,
      message:
        dto.status === 1
          ? 'Member activated successfully'
          : 'Member deactivated successfully',
      data: updatedMember,
    };
  }

  // ===================== DELETE MEMBER =====================

  async remove(id: string) {
    try {
      const member = await this.prisma.user.delete({
        where: { id },
        select: {
          id: true,
          name: true,
          email: true,
        },
      });

      return {
        success: true,
        message: 'Member deleted successfully',
        data: member,
      };
    } catch (error) {
      this.handlePrismaError(error);
    }
  }

  // ===================== ERROR HANDLING =====================

  private handlePrismaError(error: unknown): never {
    if (error instanceof Prisma.PrismaClientKnownRequestError) {
      switch (error.code) {
        case 'P2002':
          throw new ConflictException('Email already exists');

        case 'P2003':
          throw new ConflictException(
            'Cannot delete this member because related records still exist',
          );

        case 'P2025':
          throw new NotFoundException('Member not found');
      }
    }

    throw error;
  }
}
