import { Injectable } from '@nestjs/common';
import { PrismaService } from '../../database/prisma.service.js';
import { OrganizationalChartMemberDto } from './dto/organizational-chart-response.dto.js';

@Injectable()
export class OrganizationalChartService {
  constructor(private readonly prisma: PrismaService) {}

  async findAll(): Promise<OrganizationalChartMemberDto[]> {
    return this.prisma.user.findMany({
      where: {
        status: 1,
      },
      select: {
        id: true,
        name: true,
        profile: true,
        role: {
          select: {
            id: true,
            name: true,
          },
        },
      },
    });
  }
}
