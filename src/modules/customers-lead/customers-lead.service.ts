import {
  ForbiddenException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { PrismaService } from '../../database/prisma.service.js';
import { Prisma } from '../../generated/prisma/client.js';
import type { AuthenticatedUser } from '../auth/types/authenticated-user.type.js';
import { CreateCustomerLeadDto } from './dto/create-customer-lead.dto.js';
import { GetCustomersLeadQueryDto } from './dto/get-customers-lead-query.dto.js';
import { UpdateCustomerLeadDto } from './dto/update-customer-lead.dto.js';

@Injectable()
export class CustomersLeadService {
  constructor(private readonly prisma: PrismaService) {}

  async findAll(query: GetCustomersLeadQueryDto) {
    const {
      search,
      status,
      responsibleSalespersonId,
      page = 1,
      limit = 10,
    } = query;

    const skip = (page - 1) * limit;

    // Build database filters dynamically.
    const where: Prisma.CustomerLeadWhereInput = {
      ...(status && { status }),

      ...(responsibleSalespersonId && {
        responsibleSalespersonId,
      }),

      ...(search?.trim() && {
        OR: [
          {
            shopName: {
              contains: search.trim(),
            },
          },
          {
            phone: {
              contains: search.trim(),
            },
          },
          {
            area: {
              contains: search.trim(),
            },
          },
          {
            code: {
              contains: search.trim(),
            },
          },
        ],
      }),
    };

    // Fetch records and total count together.
    const [data, total] = await this.prisma.$transaction([
      this.prisma.customerLead.findMany({
        where,
        skip,
        take: limit,
        orderBy: {
          createdAt: 'desc',
        },
        include: {
          responsibleSalesperson: {
            select: {
              id: true,
              name: true,
            },
          },
          createdBy: {
            select: {
              id: true,
              name: true,
            },
          },
        },
      }),

      this.prisma.customerLead.count({
        where,
      }),
    ]);

    return {
      data,
      meta: {
        total,
        page,
        limit,
        totalPages: Math.ceil(total / limit),
      },
    };
  }

  async findOne(id: string) {
    const lead = await this.prisma.customerLead.findUnique({
      where: {
        id,
      },
      include: {
        responsibleSalesperson: {
          select: {
            id: true,
            name: true,
            email: true,
            phone: true,
          },
        },
        createdBy: {
          select: {
            id: true,
            name: true,
            email: true,
          },
        },
      },
    });

    if (!lead) throw new NotFoundException('Customer lead not found');

    return {
      data: lead,
    };
  }

  async create(dto: CreateCustomerLeadDto, user: AuthenticatedUser) {
    const salespersonId = dto.responsibleSalespersonId ?? user.userId;

    // Verify the salesperson exists and is active.
    const salesperson = await this.prisma.user.findUnique({
      where: { id: salespersonId },
      select: {
        id: true,
        status: true,
      },
    });

    if (!salesperson || salesperson.status !== 1) {
      throw new NotFoundException('Salesperson not found or inactive');
    }

    // Only users with assignment permission can assign
    // a lead to someone other than themselves.
    if (salespersonId !== user.userId) {
      const creator = await this.prisma.user.findUnique({
        where: { id: user.userId },
        select: {
          role: {
            select: {
              permissions: {
                select: {
                  permission: {
                    select: {
                      slug: true,
                    },
                  },
                },
              },
            },
          },
        },
      });

      const canAssign = creator?.role.permissions.some(
        (item) => item.permission.slug === 'customers-lead.assign',
      );

      if (!canAssign) {
        throw new ForbiddenException(
          'You do not have permission to assign leads',
        );
      }
    }

    return this.prisma.$transaction(async (tx) => {
      // Generate the next unique lead number.
      const sequence = await tx.customerLeadSequence.upsert({
        where: {
          key: 'customer-lead',
        },
        create: {
          key: 'customer-lead',
          value: 1,
        },
        update: {
          value: {
            increment: 1,
          },
        },
      });

      const code = `LD-${String(sequence.value).padStart(4, '0')}`;

      // Create the lead and its initial activity together.
      const lead = await tx.customerLead.create({
        data: {
          code,
          shopName: dto.shopName,
          phone: dto.phone,
          area: dto.area,
          productType: dto.productType,
          estimatedDailyParcels: dto.estimatedDailyParcels,
          currentCourier: dto.currentCourier,
          status: 'NEW',

          responsibleSalespersonId: salespersonId,
          createdById: user.userId,

          activities: {
            create: {
              description: 'Create lead',
              type: 'SYSTEM',
              createdById: user.userId,
            },
          },
        },
        include: {
          responsibleSalesperson: {
            select: {
              id: true,
              name: true,
            },
          },
          createdBy: {
            select: {
              id: true,
              name: true,
            },
          },
          activities: true,
        },
      });

      return {
        message: 'Customer lead created successfully',
        data: lead,
      };
    });
  }

  async update(
    id: string,
    dto: UpdateCustomerLeadDto,
    user: AuthenticatedUser,
  ) {
    // Check whether the lead exists.
    const existingLead = await this.prisma.customerLead.findUnique({
      where: { id },
      select: {
        id: true,
        responsibleSalespersonId: true,
      },
    });

    if (!existingLead) {
      throw new NotFoundException('Customer lead not found');
    }

    // Check salesperson reassignment, if requested.
    const salespersonId =
      dto.responsibleSalespersonId ?? existingLead.responsibleSalespersonId;

    if (dto.responsibleSalespersonId) {
      const salesperson = await this.prisma.user.findUnique({
        where: { id: salespersonId },
        select: {
          id: true,
          status: true,
        },
      });

      if (!salesperson || salesperson.status !== 1) {
        throw new NotFoundException('Salesperson not found or inactive');
      }
    }

    // Reassignment requires the additional assignment permission.
    if (salespersonId !== existingLead.responsibleSalespersonId) {
      const creator = await this.prisma.user.findUnique({
        where: { id: user.userId },
        select: {
          role: {
            select: {
              permissions: {
                select: {
                  permission: {
                    select: {
                      slug: true,
                    },
                  },
                },
              },
            },
          },
        },
      });

      const canAssign = creator?.role.permissions.some(
        (item) => item.permission.slug === 'customers-lead.assign',
      );

      if (!canAssign) {
        throw new ForbiddenException(
          'You do not have permission to reassign leads',
        );
      }
    }

    // Update only the fields provided in the request.
    const updatedLead = await this.prisma.customerLead.update({
      where: { id },
      data: {
        ...dto,
      },
      include: {
        responsibleSalesperson: {
          select: {
            id: true,
            name: true,
            email: true,
          },
        },
        createdBy: {
          select: {
            id: true,
            name: true,
          },
        },
      },
    });

    return {
      message: 'Customer lead updated successfully',
      data: updatedLead,
    };
  }

  async remove(id: string) {
    const existingLead = await this.prisma.customerLead.findUnique({
      where: { id },
      select: {
        id: true,
        code: true,
        shopName: true,
      },
    });

    if (!existingLead) throw new NotFoundException('Customer lead not found');

    await this.prisma.customerLead.delete({ where: { id } });

    return {
      message: 'Customer lead deleted successfully',
      data: existingLead,
    };
  }
}
