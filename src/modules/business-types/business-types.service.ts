import {
  BadRequestException,
  ConflictException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { PrismaService } from '../../database/prisma.service.js';
import { Prisma } from '../../generated/prisma/client.js';
import { CreateBusinessTypeDto } from './dto/create-business-type.dto.js';
import { UpdateBusinessTypeDto } from './dto/update-business-type.dto.js';

@Injectable()
export class BusinessTypesService {
  constructor(private readonly prisma: PrismaService) {}

  // Create business type
  async create(dto: CreateBusinessTypeDto) {
    try {
      return await this.prisma.businessType.create({
        data: {
          name: dto.name.trim(),
          isActive: dto.isActive ?? true,
          isOther: false,
        },
      });
    } catch (error) {
      this.handleDatabaseError(error);
    }
  }

  // Management list
  async findAll() {
    return this.prisma.businessType.findMany({
      orderBy: [{ isOther: 'asc' }, { name: 'asc' }],
      include: {
        _count: {
          select: {
            merchantProfiles: true,
          },
        },
      },
    });
  }

  // Public registration dropdown
  async findPublic() {
    return this.prisma.businessType.findMany({
      where: {
        isActive: true,
      },
      select: {
        id: true,
        name: true,
        isOther: true,
      },
      orderBy: [{ isOther: 'asc' }, { name: 'asc' }],
    });
  }

  // Find by ID
  async findOne(id: number) {
    const businessType = await this.prisma.businessType.findUnique({
      where: { id },
    });

    if (!businessType) {
      throw new NotFoundException('Business type not found.');
    }

    return businessType;
  }

  // Update business type
  async update(id: number, dto: UpdateBusinessTypeDto) {
    const businessType = await this.findOne(id);

    if (businessType.isOther) {
      throw new BadRequestException(
        'The Other business type cannot be modified.',
      );
    }

    if (dto.name == null && dto.isActive == null) {
      throw new BadRequestException('No changes provided.');
    }

    try {
      return await this.prisma.businessType.update({
        where: { id },
        data: {
          name: dto.name?.trim(),
          isActive: dto.isActive ?? undefined,
        },
      });
    } catch (error) {
      this.handleDatabaseError(error);
    }
  }

  // Delete business type
  async remove(id: number) {
    const businessType = await this.findOne(id);

    if (businessType.isOther) {
      throw new BadRequestException(
        'The Other business type cannot be deleted.',
      );
    }

    try {
      return await this.prisma.businessType.delete({
        where: { id },
      });
    } catch (error) {
      this.handleDatabaseError(error);
    }
  }

  // Handle Prisma errors
  private handleDatabaseError(error: unknown): never {
    if (error instanceof Prisma.PrismaClientKnownRequestError) {
      switch (error.code) {
        case 'P2002':
          throw new ConflictException('Business type already exists.');

        case 'P2003':
          throw new ConflictException(
            'Business type is in use. Deactivate it instead.',
          );

        case 'P2025':
          throw new NotFoundException('Business type not found.');
      }
    }

    throw error;
  }
}
