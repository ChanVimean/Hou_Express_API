import {
  ForbiddenException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { PrismaService } from '../../database/prisma.service.js';
import type { AuthenticatedUser } from '../auth/types/authenticated-user.type.js';
import { CreateActivityDto } from './dto/create-activity.dto.js';
import { UpdateActivityDto } from './dto/update-activity.dto.js';

@Injectable()
export class CustomersLeadActivitiesService {
  constructor(private readonly prisma: PrismaService) {}

  async create(dto: CreateActivityDto, user: AuthenticatedUser) {
    // Verify that the lead exists.
    const lead = await this.prisma.customerLead.findUnique({
      where: {
        id: dto.customerLeadId,
      },
      select: {
        id: true,
        code: true,
        shopName: true,
      },
    });

    if (!lead) throw new NotFoundException('Customer lead not found');

    // Create activity and associate it with the authenticated user.
    const activity = await this.prisma.customerLeadActivity.create({
      data: {
        customerLeadId: dto.customerLeadId,
        description: dto.description,
        type: 'NOTE',
        createdById: user.userId,
      },
      include: {
        createdBy: {
          select: {
            id: true,
            name: true,
          },
        },
      },
    });

    return {
      message: 'Lead activity created successfully',
      data: activity,
    };
  }

  async findAll(customerLeadId: string) {
    // Verify that the lead exists.
    const lead = await this.prisma.customerLead.findUnique({
      where: {
        id: customerLeadId,
      },
      select: {
        id: true,
        code: true,
        shopName: true,
      },
    });

    if (!lead) throw new NotFoundException('Customer lead not found');

    const activities = await this.prisma.customerLeadActivity.findMany({
      where: {
        customerLeadId,
      },
      orderBy: {
        createdAt: 'desc',
      },
      include: {
        createdBy: {
          select: {
            id: true,
            name: true,
          },
        },
      },
    });

    return {
      data: activities,
      meta: {
        total: activities.length,
      },
    };
  }

  async update(id: string, dto: UpdateActivityDto, user: AuthenticatedUser) {
    const activity = await this.prisma.customerLeadActivity.findUnique({
      where: { id },
    });

    if (!activity) {
      throw new NotFoundException('Activity not found');
    }

    if (activity.type === 'SYSTEM')
      throw new ForbiddenException('System activities cannot be edited');

    if (activity.createdById !== user.userId)
      throw new ForbiddenException('You can only edit your own activities');

    const updatedActivity = await this.prisma.customerLeadActivity.update({
      where: { id },
      data: {
        description: dto.description,
      },
      include: {
        createdBy: {
          select: {
            id: true,
            name: true,
          },
        },
      },
    });

    return {
      message: 'Activity updated successfully',
      data: updatedActivity,
    };
  }

  async remove(id: string, user: AuthenticatedUser) {
    const activity = await this.prisma.customerLeadActivity.findUnique({
      where: { id },
    });

    if (!activity) throw new NotFoundException('Activity not found');

    if (activity.type === 'SYSTEM')
      throw new ForbiddenException('System activities cannot be deleted');

    if (activity.createdById !== user.userId)
      throw new ForbiddenException('You can only delete your own activities');

    await this.prisma.customerLeadActivity.delete({
      where: { id },
    });

    return {
      message: 'Activity deleted successfully',
    };
  }
}
