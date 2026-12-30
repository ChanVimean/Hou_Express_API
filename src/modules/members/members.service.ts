import {
  ConflictException,
  ForbiddenException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';

import * as bcrypt from 'bcrypt';
import {
  AutomationPermissions,
  FacebookPagePermissions,
} from '../../common/constants/permission.constants.js';
import { UserRoles } from '../../common/constants/role.constants.js';

import { PrismaService } from '../../database/prisma.service.js';
import {
  MerchantApprovalStatus,
  Prisma,
} from '../../generated/prisma/client.js';

import { CreateMemberDto } from './dto/create-member.dto.js';
import { FindMerchantApplicationsDto } from './dto/find-merchant-applications.dto.js';
import { FindMembersDto } from './dto/fine-members.dto.js';
import { RejectMerchantDto } from './dto/reject-merchant.dto.js';
import { UpdateMemberStatusDto } from './dto/update-member-status.dto.js';
import { UpdateMemberDto } from './dto/update-member.dto.js';

@Injectable()
export class MembersService {
  constructor(private readonly prisma: PrismaService) {}

  // ===================== CREATE MEMBER =====================

  async create(dto: CreateMemberDto, actorId: string) {
    await this.requireMemberMutationAccess(actorId, [dto.roleId]);
    const email = dto.email.trim().toLowerCase();
    const username = dto.username.trim().toLowerCase();

    const existingUser = await this.prisma.user.findFirst({
      where: {
        OR: [{ email }, { username }],
      },
      select: {
        email: true,
        username: true,
      },
    });

    if (existingUser) {
      throw new ConflictException(
        existingUser.email.toLowerCase() === email
          ? 'Email already exists'
          : 'Username already exists',
      );
    }

    const role = await this.prisma.role.findUnique({
      where: { id: dto.roleId },
    });

    if (!role) throw new NotFoundException('Role not found');

    if (role.name === UserRoles.MERCHANT) {
      throw new ForbiddenException(
        'Merchant accounts must be created through merchant registration',
      );
    }

    const hashedPassword = await bcrypt.hash(dto.password, 12);

    try {
      const member = await this.prisma.user.create({
        data: {
          name: dto.name.trim(),
          username,
          email,
          hashPassword: hashedPassword,
          phone: dto.phone,
          roleId: dto.roleId,
          status: dto.status,
        },
        select: {
          id: true,
          name: true,
          username: true,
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
    } catch (error) {
      this.handlePrismaError(error);
    }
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
          username: {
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
        username: member.username,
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
        username: true,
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

  async update(id: string, dto: UpdateMemberDto, actorId: string) {
    const existingMember = await this.prisma.user.findUnique({
      where: { id },
      include: {
        role: {
          select: {
            name: true,
          },
        },
        merchantProfile: {
          select: {
            approvalStatus: true,
          },
        },
      },
    });

    if (!existingMember) {
      throw new NotFoundException('Member not found');
    }

    await this.requireMemberMutationAccess(actorId, [
      existingMember.roleId,
      dto.roleId ?? existingMember.roleId,
    ]);

    this.validateMerchantActivation(existingMember.merchantProfile, dto.status);

    // Validate new role
    if (dto.roleId !== undefined && dto.roleId !== existingMember.roleId) {
      const role = await this.prisma.role.findUnique({
        where: { id: dto.roleId },
        select: {
          id: true,
          name: true,
        },
      });

      if (!role) throw new NotFoundException('Role not found');

      if (role.name === UserRoles.MERCHANT) {
        throw new ForbiddenException(
          'Merchant accounts must be created through merchant registration',
        );
      }

      if (
        existingMember.role.name === UserRoles.MERCHANT ||
        existingMember.merchantProfile
      ) {
        throw new ForbiddenException(
          'Merchant roles cannot be changed through member management',
        );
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
        where: { id, roleId: existingMember.roleId },
        data: updateData,
        select: {
          id: true,
          name: true,
          username: true,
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

  async updateStatus(id: string, dto: UpdateMemberStatusDto, actorId: string) {
    const member = await this.prisma.user.findUnique({
      where: { id },
      include: {
        merchantProfile: {
          select: {
            approvalStatus: true,
          },
        },
      },
    });

    if (!member) {
      throw new NotFoundException('Member not found');
    }

    await this.requireMemberMutationAccess(actorId, [member.roleId]);

    this.validateMerchantActivation(member.merchantProfile, dto.status);

    const updatedMember = await this.prisma.user.update({
      where: {
        id,
        roleId: member.roleId,
      },
      data: {
        status: dto.status,
      },
      select: {
        id: true,
        name: true,
        username: true,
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

  async remove(id: string, actorId: string) {
    const target = await this.prisma.user.findUnique({
      where: { id },
      select: { roleId: true },
    });
    if (!target) throw new NotFoundException('Member not found');
    await this.requireMemberMutationAccess(actorId, [target.roleId]);
    try {
      const member = await this.prisma.user.delete({
        where: { id, roleId: target.roleId },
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

  // APPROVE MERCHANT APPLICATION
  async approveMerchant(id: string, actorId: string) {
    return this.prisma.$transaction(async (tx) => {
      await this.requireMerchantReviewer(actorId, tx);

      const merchant = await tx.merchantProfile.findUnique({
        where: { id },
        select: {
          id: true,
          userId: true,
          approvalStatus: true,
          user: {
            select: {
              role: {
                select: { name: true },
              },
            },
          },
        },
      });

      if (!merchant) {
        throw new NotFoundException('Merchant application not found');
      }

      if (merchant.user.role.name !== UserRoles.MERCHANT) {
        throw new ConflictException('Account is no longer a merchant');
      }

      if (merchant.approvalStatus !== MerchantApprovalStatus.PENDING) {
        throw new ConflictException(
          'Merchant application has already been reviewed',
        );
      }

      // Approve pending application
      const result = await tx.merchantProfile.updateMany({
        where: {
          id,
          approvalStatus: MerchantApprovalStatus.PENDING,
        },
        data: {
          approvalStatus: MerchantApprovalStatus.APPROVED,
          reviewedById: actorId,
          reviewedAt: new Date(),
          reviewNote: null,
        },
      });

      if (result.count !== 1) {
        throw new ConflictException(
          'Merchant application has already been reviewed',
        );
      }

      // Activate merchant account
      const activation = await tx.user.updateMany({
        where: {
          id: merchant.userId,
          status: 0,
          role: {
            is: { name: UserRoles.MERCHANT },
          },
        },
        data: {
          status: 1,
        },
      });

      if (activation.count !== 1) {
        throw new ConflictException('Merchant account cannot be activated');
      }

      const application = await tx.merchantProfile.findUniqueOrThrow({
        where: { id },
        select: {
          id: true,
          businessName: true,
          approvalStatus: true,
          reviewedAt: true,
          reviewedBy: {
            select: {
              id: true,
              name: true,
            },
          },
          user: {
            select: {
              id: true,
              name: true,
              username: true,
              email: true,
              status: true,
            },
          },
        },
      });

      return {
        success: true,
        message: 'Merchant application approved successfully',
        data: application,
      };
    });
  }

  // REJECT MERCHANT APPLICATION
  async rejectMerchant(id: string, dto: RejectMerchantDto, actorId: string) {
    return this.prisma.$transaction(async (tx) => {
      await this.requireMerchantReviewer(actorId, tx);

      const merchant = await tx.merchantProfile.findUnique({
        where: { id },
        select: {
          id: true,
          userId: true,
          approvalStatus: true,
          user: {
            select: {
              status: true,
              role: {
                select: { name: true },
              },
            },
          },
        },
      });

      if (!merchant) {
        throw new NotFoundException('Merchant application not found');
      }

      if (merchant.user.role.name !== UserRoles.MERCHANT) {
        throw new ConflictException('Account is no longer a merchant');
      }

      if (merchant.approvalStatus !== MerchantApprovalStatus.PENDING) {
        throw new ConflictException(
          'Merchant application has already been reviewed',
        );
      }

      // Reject pending application
      const result = await tx.merchantProfile.updateMany({
        where: {
          id,
          approvalStatus: MerchantApprovalStatus.PENDING,
          user: {
            is: {
              status: 0,
              role: {
                is: { name: UserRoles.MERCHANT },
              },
            },
          },
        },
        data: {
          approvalStatus: MerchantApprovalStatus.REJECTED,
          reviewedById: actorId,
          reviewedAt: new Date(),
          rejectionReason: dto.rejectionReason.trim(),
          reviewNote: dto.reviewNote?.trim() || null,
        },
      });

      if (result.count !== 1) {
        throw new ConflictException(
          'Merchant application is no longer eligible for rejection',
        );
      }

      const application = await tx.merchantProfile.findUniqueOrThrow({
        where: { id },
        select: {
          id: true,
          businessName: true,
          approvalStatus: true,
          reviewedAt: true,
          reviewNote: true,
          rejectionReason: true,
          reviewedBy: {
            select: {
              id: true,
              name: true,
            },
          },
          user: {
            select: {
              id: true,
              name: true,
              username: true,
              email: true,
              status: true,
            },
          },
        },
      });

      return {
        success: true,
        message: 'Merchant application rejected successfully',
        data: application,
      };
    });
  }

  // FIND MERCHANT APPLICATIONS
  async findMerchantApplications(
    query: FindMerchantApplicationsDto,
    actorId: string,
  ) {
    await this.requireMerchantReviewer(actorId);

    const page = query.page ?? 1;
    const limit = query.limit ?? 10;
    const skip = (page - 1) * limit;

    const where: Prisma.MerchantProfileWhereInput = {};

    // Global search
    if (query.search?.trim()) {
      const search = query.search.trim();

      where.OR = [
        { businessName: { contains: search } },
        { businessLocation: { contains: search } },
        { otherBusinessType: { contains: search } },
        {
          type: {
            is: {
              name: { contains: search },
            },
          },
        },
        {
          user: {
            is: {
              OR: [
                { name: { contains: search } },
                { username: { contains: search } },
                { email: { contains: search } },
                { phone: { contains: search } },
              ],
            },
          },
        },
      ];
    }
    // Approval status filter
    if (query.approvalStatus) where.approvalStatus = query.approvalStatus;

    // Business type filter
    if (query.businessTypeId !== undefined)
      where.businessTypeId = query.businessTypeId;

    // Business location filter
    if (query.businessLocation?.trim())
      where.businessLocation = query.businessLocation.trim();

    const [applications, total] = await this.prisma.$transaction([
      this.prisma.merchantProfile.findMany({
        where,
        skip,
        take: limit,

        orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],

        select: {
          id: true,
          userId: true,

          // Business information
          businessName: true,
          businessLocation: true,
          businessTypeId: true,
          otherBusinessType: true,

          type: {
            select: {
              id: true,
              name: true,
              isOther: true,
            },
          },

          // Approval information
          approvalStatus: true,
          reviewedAt: true,
          reviewNote: true,

          // Contact information
          user: {
            select: {
              id: true,
              name: true,
              username: true,
              email: true,
              phone: true,
              profile: true,
              status: true,
            },
          },

          // Reviewer information
          reviewedBy: {
            select: {
              id: true,
              name: true,
              profile: true,
            },
          },

          createdAt: true,
          updatedAt: true,
        },
      }),

      this.prisma.merchantProfile.count({
        where,
      }),
    ]);

    const totalPage = Math.ceil(total / limit);

    return {
      message: 'Merchant applications retrieved successfully',
      data: applications,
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

  // ===================== ERROR HANDLING =====================

  private async requireMemberMutationAccess(
    actorId: string,
    roleIds: string[],
  ) {
    const actor = await this.prisma.user.findFirst({
      where: { id: actorId, status: 1 },
      select: {
        role: {
          select: {
            name: true,
            permissions: {
              where: { permission: { slug: FacebookPagePermissions.view } },
              select: { permissionId: true },
            },
          },
        },
      },
    });
    if (actor?.role.name === UserRoles.CEO) return;
    if (
      !actor ||
      ![
        UserRoles.ADMIN,
        UserRoles.SUPERVISOR,
        UserRoles.DEPARTMENT_MANAGER,
      ].some((role) => role === actor.role.name)
    ) {
      throw new ForbiddenException('Member management is not authorized');
    }
    const protectedPermissions = [
      ...Object.values(AutomationPermissions),
      ...Object.values(FacebookPagePermissions),
    ].filter(
      (slug) =>
        slug !== FacebookPagePermissions.view || !actor.role.permissions.length,
    );
    const protectedRole = await this.prisma.role.findFirst({
      where: {
        id: { in: roleIds },
        OR: [
          { name: { in: [UserRoles.CEO, UserRoles.MERCHANT] } },
          {
            permissions: {
              some: { permission: { slug: { in: protectedPermissions } } },
            },
          },
        ],
      },
      select: { id: true },
    });
    if (protectedRole)
      throw new ForbiddenException(
        'Only the CEO can manage members with this role',
      );
  }

  private handlePrismaError(error: unknown): never {
    if (error instanceof Prisma.PrismaClientKnownRequestError) {
      switch (error.code) {
        case 'P2002':
          throw new ConflictException('Email or username already exists');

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

  private async requireMerchantReviewer(
    actorId: string,
    db: Prisma.TransactionClient = this.prisma,
  ) {
    const actor = await db.user.findUnique({
      where: { id: actorId },
      select: {
        status: true,
        role: {
          select: { name: true },
        },
      },
    });

    if (!actor || actor.status !== 1 || actor.role.name !== UserRoles.CEO) {
      throw new ForbiddenException(
        'Only the CEO can manage merchant applications',
      );
    }
  }

  private validateMerchantActivation(
    merchantProfile: {
      approvalStatus: MerchantApprovalStatus;
    } | null,
    status?: number,
  ) {
    if (status !== 1 || !merchantProfile) {
      return;
    }

    if (merchantProfile.approvalStatus !== MerchantApprovalStatus.APPROVED) {
      throw new ForbiddenException(
        'Merchant application must be approved before activation',
      );
    }
  }
}
