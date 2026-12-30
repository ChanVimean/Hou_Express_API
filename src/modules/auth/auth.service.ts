import {
  BadRequestException,
  ConflictException,
  Injectable,
  InternalServerErrorException,
  UnauthorizedException,
} from '@nestjs/common';
import { JwtService } from '@nestjs/jwt';
import * as bcrypt from 'bcrypt';
import type { StringValue } from 'ms';
import { createHash, randomUUID } from 'node:crypto';
import { UserRoles } from '../../common/constants/role.constants.js';
import { PrismaService } from '../../database/prisma.service.js';
import {
  MerchantApprovalStatus,
  Prisma,
} from '../../generated/prisma/client.js';
import { LoginDto } from './dto/login.dto.js';
import { RegisterMerchantDto } from './dto/register-merchant.dto.js';
import { RegisterDto } from './dto/register.dto.js';

const SESSION_ID = /^[\da-f]{8}-[\da-f]{4}-[\da-f]{4}-[\da-f]{4}-[\da-f]{12}$/i;

@Injectable()
export class AuthService {
  private readonly revocationListeners = new Set<(sessionId: string) => void>();

  constructor(
    private readonly prisma: PrismaService,
    private readonly jwtService: JwtService,
  ) {}

  onSessionRevoked(listener: (sessionId: string) => void) {
    this.revocationListeners.add(listener);
    return () => {
      this.revocationListeners.delete(listener);
    };
  }

  async verifySessionAccessToken(token: string) {
    try {
      const { sub, sid, exp } = await this.jwtService.verifyAsync<{
        sub?: unknown;
        sid?: unknown;
        exp?: unknown;
      }>(token);
      if (
        typeof sub === 'string' &&
        sub &&
        typeof sid === 'string' &&
        SESSION_ID.test(sid) &&
        typeof exp === 'number' &&
        Number.isSafeInteger(exp)
      ) {
        return { userId: sub, sessionId: sid, expiresAt: exp * 1_000 };
      }
    } catch {
      return null;
    }
    return null;
  }

  // REGISTER
  async register(dto: RegisterDto) {
    const name = dto.name.trim();
    const email = dto.email.trim().toLowerCase();
    const username = dto.username.trim().toLowerCase();
    const phone = dto.phone.trim();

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
          ? 'Email already registered'
          : 'Username already registered',
      );
    }

    const visitorRole = await this.prisma.role.findUnique({
      where: { name: UserRoles.VISITOR },
      select: { id: true },
    });

    if (!visitorRole) {
      throw new InternalServerErrorException(
        'Visitor role has not been configured',
      );
    }

    const hashedPassword = await bcrypt.hash(dto.password, 12);

    try {
      const user = await this.prisma.user.create({
        data: {
          name,
          username,
          email,
          phone,
          hashPassword: hashedPassword,
          status: 1,
          roleId: visitorRole.id,
        },
        select: {
          id: true,
          name: true,
          username: true,
          email: true,
          phone: true,
          status: true,
          createdAt: true,
          role: {
            select: {
              id: true,
              name: true,
            },
          },
        },
      });

      return {
        message: 'Registration successful',
        data: user,
      };
    } catch (error) {
      if (
        error instanceof Prisma.PrismaClientKnownRequestError &&
        error.code === 'P2002'
      ) {
        throw new ConflictException('Email or username already registered');
      }

      throw error;
    }
  }

  // REGISTER MERCHANT
  async registerMerchant(dto: RegisterMerchantDto) {
    const name = dto.name.trim();
    const username = dto.username.trim().toLowerCase();
    const email = dto.email.trim().toLowerCase();
    const phone = dto.phone.trim();

    // Validate selected business type
    const businessType = await this.prisma.businessType.findUnique({
      where: { id: dto.businessTypeId },
      select: {
        id: true,
        isActive: true,
        isOther: true,
      },
    });

    if (!businessType || !businessType.isActive) {
      throw new BadRequestException('Invalid or inactive business type.');
    }

    // Validate custom business type
    const otherBusinessType = dto.otherBusinessType?.trim();

    if (businessType.isOther && !otherBusinessType) {
      throw new BadRequestException('Please specify your business type.');
    }

    if (!businessType.isOther && otherBusinessType) {
      throw new BadRequestException(
        'Custom business type is only allowed for Other.',
      );
    }

    // Check existing credentials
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
          ? 'Email already registered'
          : 'Username already registered',
      );
    }

    // Resolve merchant role
    const merchantRole = await this.prisma.role.findUnique({
      where: { name: UserRoles.MERCHANT },
      select: { id: true },
    });

    if (!merchantRole) {
      throw new InternalServerErrorException(
        'Merchant role has not been configured',
      );
    }

    // Hash password
    const hashedPassword = await bcrypt.hash(dto.password, 12);

    try {
      const user = await this.prisma.user.create({
        data: {
          name,
          username,
          email,
          phone,
          hashPassword: hashedPassword,
          status: 0,

          role: {
            connect: {
              id: merchantRole.id,
            },
          },

          merchantProfile: {
            create: {
              businessName: dto.businessName.trim(),
              businessLocation: dto.businessLocation.trim(),
              type: {
                connect: { id: businessType.id },
              },
              otherBusinessType: otherBusinessType ?? null,
              approvalStatus: MerchantApprovalStatus.PENDING,
            },
          },
        },

        select: {
          id: true,
          name: true,
          username: true,
          email: true,
          phone: true,
          status: true,
          createdAt: true,

          role: {
            select: {
              id: true,
              name: true,
            },
          },

          merchantProfile: {
            select: {
              id: true,
              businessName: true,
              businessLocation: true,
              businessTypeId: true,
              otherBusinessType: true,
              approvalStatus: true,
              createdAt: true,
              type: {
                select: {
                  id: true,
                  name: true,
                  isOther: true,
                },
              },
            },
          },
        },
      });

      return {
        message:
          'Merchant registration submitted successfully. Your application is pending approval.',
        data: user,
      };
    } catch (error) {
      if (
        error instanceof Prisma.PrismaClientKnownRequestError &&
        error.code === 'P2002'
      ) {
        throw new ConflictException('Email or username already registered');
      }

      throw error;
    }
  }

  // LOGIN
  async login(dto: LoginDto) {
    const identifier = dto.identifier.trim().toLowerCase();

    // Find user by username or email
    const user = await this.prisma.user.findUnique({
      where: identifier.includes('@')
        ? { email: identifier }
        : { username: identifier },
      include: {
        role: {
          include: {
            permissions: {
              include: {
                permission: true,
              },
            },
          },
        },
        merchantProfile: {
          select: {
            approvalStatus: true,
          },
        },
      },
    });

    if (!user) {
      throw new UnauthorizedException('Invalid username, email or password');
    }

    // Verify password
    const isPasswordValid = await bcrypt.compare(
      dto.password,
      user.hashPassword,
    );

    if (!isPasswordValid)
      throw new UnauthorizedException('Invalid username, email or password');

    this.requireAccountAccess(user);

    // JWT payload
    const payload = {
      sub: user.id,
      email: user.email,
      role: user.role.name,
    };

    const sessionId = randomUUID();

    // Generate access and refresh tokens
    const [accessToken, refreshToken] = await Promise.all([
      this.jwtService.signAsync({
        ...payload,
        sid: sessionId,
      }),
      this.jwtService.signAsync(
        { ...payload, type: 'refresh' },
        {
          secret: process.env.JWT_REFRESH_SECRET,
          expiresIn: '7d',
          jwtid: sessionId,
        },
      ),
    ]);

    // Store refresh session
    await this.prisma.refreshSession.create({
      data: {
        id: sessionId,
        userId: user.id,
        tokenHash: this.hashToken(refreshToken),
        expiresAt: new Date(Date.now() + 7 * 24 * 60 * 60 * 1000),
      },
    });

    const permissions = user.role.permissions.map(
      (item) => item.permission.slug,
    );

    return {
      accessToken,
      refreshToken,
      user: {
        id: user.id,
        name: user.name,
        username: user.username,
        email: user.email,
        phone: user.phone,
        role: {
          id: user.role.id,
          name: user.role.name,
        },
        permissions,
      },
    };
  }

  async refresh(refreshToken: string | undefined) {
    if (!refreshToken)
      throw new UnauthorizedException('Refresh token is required');
    let payload: { sub?: string; email?: string; jti?: string; type?: string };
    try {
      payload = await this.jwtService.verifyAsync(refreshToken, {
        secret: process.env.JWT_REFRESH_SECRET,
      });
    } catch {
      throw new UnauthorizedException('Invalid or expired refresh token');
    }
    if (!payload.sub || !payload.jti || payload.type !== 'refresh') {
      throw new UnauthorizedException('Invalid refresh token');
    }
    const session = await this.prisma.refreshSession.findUnique({
      where: { tokenHash: this.hashToken(refreshToken) },
      include: {
        user: {
          include: {
            role: true,
            merchantProfile: {
              select: {
                approvalStatus: true,
              },
            },
          },
        },
      },
    });
    if (
      !session ||
      session.revokedAt ||
      session.expiresAt <= new Date() ||
      session.userId !== payload.sub
    ) {
      throw new UnauthorizedException('Refresh session is invalid');
    }
    try {
      this.requireAccountAccess(session.user);
    } catch (error) {
      if (error instanceof UnauthorizedException) {
        throw new UnauthorizedException('Refresh session is invalid');
      }
      throw error;
    }
    const newSessionId = randomUUID();
    const newRefreshToken = await this.jwtService.signAsync(
      { sub: session.user.id, email: session.user.email, type: 'refresh' },
      {
        secret: process.env.JWT_REFRESH_SECRET,
        expiresIn: '7d',
        jwtid: newSessionId,
      },
    );
    const accessToken = await this.jwtService.signAsync(
      {
        sub: session.user.id,
        email: session.user.email,
        role: session.user.role.name,
        sid: newSessionId,
      },
      {
        expiresIn: (process.env.JWT_ACCESS_EXPIRES_IN ?? '60m') as StringValue,
      },
    );
    const replaced = await this.prisma.refreshSession.updateMany({
      where: { id: session.id, revokedAt: null },
      data: { revokedAt: new Date() },
    });
    if (replaced.count !== 1)
      throw new UnauthorizedException('Refresh token has already been used');
    this.notifySessionRevoked(session.id);
    await this.prisma.refreshSession.create({
      data: {
        id: newSessionId,
        userId: session.user.id,
        tokenHash: this.hashToken(newRefreshToken),
        expiresAt: session.expiresAt,
      },
    });
    return { accessToken, refreshToken: newRefreshToken };
  }

  // LOGOUT
  async logout(refreshToken?: string, accessToken?: string) {
    let sessionId: string | undefined;
    if (refreshToken) {
      const session = await this.prisma.refreshSession.findUnique({
        where: { tokenHash: this.hashToken(refreshToken) },
        select: { id: true },
      });
      sessionId = session?.id;
    }
    const access =
      !sessionId && accessToken
        ? await this.verifySessionAccessToken(accessToken)
        : null;
    const id = sessionId ?? access?.sessionId;
    if (id) {
      await this.prisma.refreshSession.updateMany({
        where: { id, userId: access?.userId, revokedAt: null },
        data: { revokedAt: new Date() },
      });
      this.notifySessionRevoked(id);
    }
    return { message: 'Logout successful.' };
  }

  private notifySessionRevoked(sessionId: string) {
    for (const listener of this.revocationListeners) listener(sessionId);
  }

  // ME
  async getMe(userId: string) {
    const user = await this.prisma.user.findUnique({
      where: { id: userId },
      select: {
        id: true,
        name: true,
        email: true,
        status: true,
        roleId: true,
        role: {
          select: {
            name: true,
            permissions: {
              select: { permission: { select: { slug: true } } },
            },
          },
        },
      },
    });

    if (!user) throw new UnauthorizedException('User not found');

    return {
      id: user.id,
      name: user.name,
      email: user.email,
      status: user.status,
      role: user.role.name,
      roleId: user.roleId,
      permissions: user.role.permissions.map(
        ({ permission }) => permission.slug,
      ),
    };
  }

  private hashToken(token: string) {
    return createHash('sha256').update(token).digest('hex');
  }

  private requireAccountAccess(user: {
    status: number;
    role: { name: string };
    merchantProfile: { approvalStatus: MerchantApprovalStatus } | null;
  }) {
    if (
      user.role.name === UserRoles.MERCHANT &&
      user.merchantProfile?.approvalStatus === MerchantApprovalStatus.PENDING
    ) {
      throw new UnauthorizedException(
        'Your merchant account is currently under review. Please wait for approval.',
      );
    }

    if (
      user.role.name === UserRoles.MERCHANT &&
      user.merchantProfile?.approvalStatus === MerchantApprovalStatus.REJECTED
    ) {
      throw new UnauthorizedException(
        'Your merchant application has been rejected. Please contact support.',
      );
    }

    if (user.status !== 1) {
      throw new UnauthorizedException(
        'Your account is inactive. Please contact support.',
      );
    }
  }
}
