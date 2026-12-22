import { ForbiddenException, Injectable } from '@nestjs/common';
import { CreateProductDto } from './dto/create-product.dto.js';
import { UpdateProductDto } from './dto/update-product.dto.js';
import { GetProductsQueryDto } from './dto/get-products-query.dto.js';
import { PrismaService } from '../../database/prisma.service.js';
import { Prisma } from '../../generated/prisma/client.js';
import { UserRoles } from '../../common/constants/role.constants.js';

@Injectable()
export class ProductsService {
  constructor(private readonly prisma: PrismaService) {}

  async create(createProductDto: CreateProductDto, userId: string) {
    await this.requireProductManagementAccess(userId);
    return 'This action adds a new product';
  }

  async findAll(query: GetProductsQueryDto) {
    const { page = 1, limit = 10, search, categoryId, status } = query;

    const where: Prisma.ProductWhereInput = {
      ...(search && {
        title: {
          contains: search,
        },
      }),
      ...(categoryId && { categoryId }),
      ...(status && { status }),
    };

    const [products, total] = await this.prisma.$transaction([
      this.prisma.product.findMany({
        where,
        skip: (page - 1) * limit,
        take: limit,
        orderBy: {
          createdAt: 'desc',
        },
        include: {
          category: true,
          images: {
            where: {
              variantId: null,
              isPrimary: true,
            },
            take: 1,
          },
          variants: {
            select: {
              id: true,
              sku: true,
              price: true,
              salePrice: true,
              status: true,
            },
          },
        },
      }),

      this.prisma.product.count({ where }),
    ]);

    return {
      data: products,
      meta: {
        total,
        page,
        limit,
        totalPages: Math.ceil(total / limit),
      },
    };
  }

  findOne(id: number) {
    return `This action returns a #${id} product`;
  }

  async update(id: number, updateProductDto: UpdateProductDto, userId: string) {
    await this.requireProductManagementAccess(userId);
    return `This action updates a #${id} product`;
  }

  async remove(id: number, userId: string) {
    await this.requireProductManagementAccess(userId);
    return `This action removes a #${id} product`;
  }

  private async requireProductManagementAccess(userId: string) {
    const user = await this.prisma.user.findUnique({
      where: { id: userId },
      select: {
        status: true,
        role: {
          select: { name: true },
        },
      },
    });

    if (!user || user.status !== 1) {
      throw new ForbiddenException('An active account is required');
    }

    if (user.role.name === UserRoles.VISITOR) {
      throw new ForbiddenException('Visitors cannot manage products');
    }

    if (
      user.role.name !== UserRoles.CEO &&
      user.role.name !== UserRoles.ADMIN
    ) {
      throw new ForbiddenException(
        'Only the CEO and ADMIN can manage products',
      );
    }
  }
}
