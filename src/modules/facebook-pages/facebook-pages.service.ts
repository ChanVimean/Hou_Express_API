import { Injectable } from '@nestjs/common';
import { PrismaService } from '../../database/prisma.service.js';

@Injectable()
export class FacebookPagesService { 
 constructor(private readonly prisma: PrismaService) {}
  async findAll() {
    return this.prisma.facebookPage.findMany({
      where: {
        isActive: true,
      },

      select: {
        id: true,
        metaPageId: true,
        name: true,
        isActive: true,
      },

      orderBy: {
        name: 'asc',
      },
    });
  }}
