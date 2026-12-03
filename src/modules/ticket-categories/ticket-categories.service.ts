import {
  ConflictException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { PrismaService } from '../../database/prisma.service.js';
import { Prisma } from '../../generated/prisma/client.js';
import { CreateTicketCategoryDto } from './dto/create-ticket-category.dto.js';
import { GetTicketCategoriesQuery } from './dto/get-ticket-categories-query.dto.js';
import { UpdateTicketCategoryDto } from './dto/update-ticket-category.dto.js';

@Injectable()
export class TicketCategoriesService {
  constructor(private readonly prisma: PrismaService) {}

  // Create category
  async create(dto: CreateTicketCategoryDto) {
    const name = dto.name.trim();

    try {
      return await this.prisma.ticketCategory.create({
        data: { name },
      });
    } catch (error) {
      if (
        error instanceof Prisma.PrismaClientKnownRequestError &&
        error.code === 'P2002'
      ) {
        throw new ConflictException(
          'A ticket category with this name already exists',
        );
      }

      throw error;
    }
  }

  // Get all categories
  async findAll(query: GetTicketCategoriesQuery) {
    const where: Prisma.TicketCategoryWhereInput = {};

    if (query.search?.trim())
      where.name = {
        contains: query.search.trim(),
      };

    if (query.isActive !== undefined) where.isActive = query.isActive;

    return this.prisma.ticketCategory.findMany({
      where,
      orderBy: {
        name: 'asc',
      },
    });
  }

  // Get category by ID
  async findOne(id: number) {
    const category = await this.prisma.ticketCategory.findUnique({
      where: { id },
    });

    if (!category) throw new NotFoundException('Ticket category not found');

    return category;
  }

  // Update category
  async update(id: number, dto: UpdateTicketCategoryDto) {
    await this.findOne(id);

    const name = dto.name?.trim();

    try {
      return await this.prisma.ticketCategory.update({
        where: { id },
        data: {
          ...(name !== undefined && { name }),
          ...(dto.isActive !== undefined && {
            isActive: dto.isActive,
          }),
        },
      });
    } catch (error) {
      if (
        error instanceof Prisma.PrismaClientKnownRequestError &&
        error.code === 'P2002'
      ) {
        throw new ConflictException(
          'A ticket category with this name already exists',
        );
      }

      throw error;
    }
  }

  // Permanently delete category
  async remove(id: number) {
    await this.findOne(id);

    try {
      return await this.prisma.ticketCategory.delete({
        where: { id },
      });
    } catch (error) {
      if (
        error instanceof Prisma.PrismaClientKnownRequestError &&
        error.code === 'P2003'
      ) {
        throw new ConflictException(
          'This category is assigned to existing tickets and cannot be deleted. Deactivate it instead.',
        );
      }

      throw error;
    }
  }
}
