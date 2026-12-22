import { ForbiddenException, Injectable } from '@nestjs/common';
import { PrismaService } from '../../database/prisma.service.js';
import { OrganizationalChartMemberDto } from './dto/organizational-chart-response.dto.js';
import { UserRoles } from '../../common/constants/role.constants.js';

@Injectable()
export class OrganizationalChartService {
  constructor(private readonly prisma: PrismaService) {}

  async findAll(userId: string): Promise<OrganizationalChartMemberDto[]> {
    const actor = await this.prisma.user.findUnique({
      where: { id: userId },
      select: {
        status: true,
        role: {
          select: { name: true },
        },
      },
    });
    if (!actor || actor.status !== 1) {
      throw new ForbiddenException('An active account is required');
    }
    if (actor.role.name === UserRoles.VISITOR) {
      throw new ForbiddenException(
        'Visitors cannot access organizational information',
      );
    }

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
