import { Injectable } from '@nestjs/common';
import { PrismaService } from '../../database/prisma.service.js';
import { CreateMemberDto } from './dto/create-member.dto.js';
import { FindMembersDto } from './dto/fine-members.dto.js';
import { UpdateMemberDto } from './dto/update-member.dto.js';

@Injectable()
export class MembersService {
  constructor(private readonly prisma: PrismaService) {}

  create(createMemberDto: CreateMemberDto) {
    return 'This action adds a new member';
  }

  async findAll(query: FindMembersDto) {
    const page = query.page ?? 1;
    const limit = query.limit ?? 10;
    const skip = (page - 1) * limit;

    const where: any = {
      // Members module is for internal team accounts.
      // Add your customer exclusion rule here if your schema
      // distinguishes customer accounts.
    };

    // Global search across name, email, phone, and role name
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

    // Individual filters
    if (query.name?.trim())
      where.name = {
        contains: query.name.trim(),
      };

    if (query.email?.trim())
      where.email = {
        contains: query.email.trim(),
      };

    if (query.phone?.trim())
      where.phone = {
        contains: query.phone.trim(),
      };

    if (query.role?.trim())
      where.role = {
        name: {
          contains: query.role.trim(),
        },
      };

    if (query.status !== undefined) where.status = query.status;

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

  findOne(id: number) {
    return `This action returns a #${id} member`;
  }

  update(id: number, updateMemberDto: UpdateMemberDto) {
    return `This action updates a #${id} member`;
  }

  remove(id: number) {
    return `This action removes a #${id} member`;
  }
}
