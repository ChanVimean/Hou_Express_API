import {
  ConflictException,
  Injectable,
  InternalServerErrorException,
  UnauthorizedException,
} from '@nestjs/common';
import { JwtService } from '@nestjs/jwt';
import * as bcrypt from 'bcrypt';
import type { StringValue } from 'ms';
import { createHash, randomUUID } from 'node:crypto';
import { PrismaService } from '../../database/prisma.service.js';
import { LoginDto } from './dto/login.dto.js';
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
    const existingUser = await this.prisma.user.findUnique({
      where: { email: dto.email },
    });

    if (existingUser) throw new ConflictException('Email already registered');

    // Find default role
    const defaultRole = await this.prisma.role.findUnique({
      where: { name: 'User' },
    });

    if (!defaultRole) {
      throw new InternalServerErrorException(
        'Default User role has not been configured',
      );
    }

    const hashedPassword = await bcrypt.hash(dto.password, 12);

    const user = await this.prisma.user.create({
      data: {
        name: dto.name,
        email: dto.email,
        hashPassword: hashedPassword,
        role: {
          connect: { id: defaultRole.id },
        },
      },
      select: {
        id: true,
        name: true,
        email: true,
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
  }

  // LOGIN

  async login(dto: LoginDto) {
    const user = await this.prisma.user.findUnique({
      where: { email: dto.email },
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
      },
    });

    if (!user) throw new UnauthorizedException('Invalid email or password');

    if (user.status !== 1)
      throw new UnauthorizedException('Account is inactive');

    const isPasswordValid = await bcrypt.compare(
      dto.password,
      user.hashPassword,
    );

    if (!isPasswordValid)
      throw new UnauthorizedException('Invalid email or password');

    const payload = {
      sub: user.id,
      email: user.email,
      role: user.role.name,
    };

    const sessionId = randomUUID();
    const [accessToken, refreshToken] = await Promise.all([
      this.jwtService.signAsync({ ...payload, sid: sessionId }),
      this.jwtService.signAsync(
        { ...payload, type: 'refresh' },
        {
          secret: process.env.JWT_REFRESH_SECRET,
          expiresIn: '7d',
          jwtid: sessionId,
        },
      ),
    ]);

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
        email: user.email,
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
          },
        },
      },
    });
    if (
      !session ||
      session.revokedAt ||
      session.expiresAt <= new Date() ||
      session.userId !== payload.sub ||
      session.user.status !== 1
    ) {
      throw new UnauthorizedException('Refresh session is invalid');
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
      permissions: user.role.permissions.map(({ permission }) => permission.slug),
    };
  }

  private hashToken(token: string) {
    return createHash('sha256').update(token).digest('hex');
  }
}
