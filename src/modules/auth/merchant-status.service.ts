import { createHash, randomBytes, randomUUID } from 'node:crypto';
import {
  Injectable,
  ServiceUnavailableException,
  UnauthorizedException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { JwtService } from '@nestjs/jwt';
import * as bcrypt from 'bcrypt';
import { UserRoles } from '../../common/constants/role.constants.js';
import { PrismaService } from '../../database/prisma.service.js';
import type { LoginDto } from './dto/login.dto.js';

export const STATUS_SECONDS = 15 * 60;
const lifetime = 30 * 86400;
const digest = (value: string) =>
  createHash('sha256').update(value).digest('hex');
export interface TrackingTokens {
  token: string;
  refresh: string;
  expiresAt: Date;
}
const issuer = 'hou-express-merchant-status';
const audience = 'merchant-application-tracking';
const purpose = 'merchant-status';
const invalid = 'Invalid username, email or password';

@Injectable()
export class MerchantStatusService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly jwt: JwtService,
    private readonly config: ConfigService,
  ) {}

  private secret() {
    const key = this.config.get<string>('MERCHANT_STATUS_SECRET');
    if (
      !key ||
      key.trim().length < 32 ||
      key === this.config.get<string>('JWT_ACCESS_SECRET') ||
      key === this.config.get<string>('JWT_REFRESH_SECRET')
    ) {
      throw new ServiceUnavailableException('Merchant status unavailable');
    }
    return key;
  }

  async verify(dto: LoginDto) {
    this.secret();
    const identifier = dto.identifier.trim().toLowerCase();
    const user = await this.prisma.user.findUnique({
      where: identifier.includes('@')
        ? { email: identifier }
        : { username: identifier },
      select: { id: true, hashPassword: true },
    });
    if (!user) {
      // Match registration's bcrypt cost even for unknown identifiers.
      await bcrypt.hash(dto.password, 12);
      throw new UnauthorizedException(invalid);
    }
    if (!(await bcrypt.compare(dto.password, user.hashPassword)))
      throw new UnauthorizedException(invalid);
    const result = await this.application(user.id);
    const tokens =
      result.data.approvalStatus === 'PENDING'
        ? await this.start(user.id)
        : null;
    return { tokens, result };
  }

  private async issue(
    userId: string,
    sid: string,
    expiresAt: Date,
  ): Promise<TrackingTokens> {
    const token = await this.jwt.signAsync(
      { sub: userId, sid, purpose },
      {
        secret: this.secret(),
        algorithm: 'HS256',
        issuer,
        audience,
        expiresIn: STATUS_SECONDS,
      },
    );
    return { token, refresh: randomBytes(32).toString('hex'), expiresAt };
  }

  async start(userId: string) {
    const id = randomUUID();
    const expiresAt = new Date(
      (Math.floor(Date.now() / 1000) + lifetime) * 1000,
    );
    const tokens = await this.issue(userId, id, expiresAt);
    await this.prisma.merchantStatusSession.create({
      data: { id, userId, tokenHash: digest(tokens.refresh), expiresAt },
    });
    return tokens;
  }

  private async identity(token: unknown) {
    if (typeof token !== 'string' || !token) throw new UnauthorizedException();
    const secret = this.secret();
    let claims: {
      sid?: unknown;
      sub?: unknown;
      purpose?: unknown;
      exp?: unknown;
    };
    try {
      claims = await this.jwt.verifyAsync(token, {
        secret,
        algorithms: ['HS256'],
        issuer,
        audience,
        maxAge: STATUS_SECONDS,
      });
    } catch {
      throw new UnauthorizedException();
    }
    if (
      claims.purpose !== purpose ||
      typeof claims.exp !== 'number' ||
      typeof claims.sub !== 'string' ||
      !claims.sub ||
      typeof claims.sid !== 'string' ||
      !claims.sid
    )
      throw new UnauthorizedException();
    return { id: claims.sid, userId: claims.sub };
  }

  async current(token: unknown) {
    const identity = await this.identity(token);
    const session = await this.prisma.merchantStatusSession.findUnique({
      where: { ...identity, revokedAt: null, expiresAt: { gt: new Date() } },
      select: { id: true },
    });
    if (!session) throw new UnauthorizedException();
    const result = await this.application(identity.userId);
    if (result.data.approvalStatus !== 'PENDING') await this.consume(identity);
    return result;
  }

  async refresh(value: unknown) {
    if (typeof value !== 'string' || !value) throw new UnauthorizedException();
    this.secret();
    const tokenHash = digest(value);
    const session = await this.prisma.merchantStatusSession.findUnique({
      where: { tokenHash, revokedAt: null, expiresAt: { gt: new Date() } },
    });
    if (!session) throw new UnauthorizedException();
    const { id, userId, expiresAt } = session;
    const result = await this.application(userId);
    const tokens =
      result.data.approvalStatus === 'PENDING'
        ? await this.issue(userId, id, expiresAt)
        : null;
    await this.consume({ id, userId, tokenHash }, tokens);
    return { tokens, result };
  }

  // Only one request may spend the current hash. Losing responses set no cookies.
  private async consume(
    identity: { id: string; userId: string; tokenHash?: string },
    tokens?: TrackingTokens | null,
  ) {
    const now = new Date();
    const { count } = await this.prisma.merchantStatusSession.updateMany({
      where: { ...identity, revokedAt: null, expiresAt: { gt: now } },
      data: tokens ? { tokenHash: digest(tokens.refresh) } : { revokedAt: now },
    });
    if (!count) throw new UnauthorizedException();
  }

  async logout(token: unknown, refresh: unknown) {
    const identity = await this.identity(token).catch((error: unknown) => {
      if (error instanceof UnauthorizedException) return null;
      throw error;
    });
    const filters = identity
      ? [identity]
      : ([] as Array<{ id: string; userId: string } | { tokenHash: string }>);
    if (typeof refresh === 'string' && refresh)
      filters.push({ tokenHash: digest(refresh) });
    if (filters.length)
      await this.prisma.merchantStatusSession.updateMany({
        where: { OR: filters, revokedAt: null },
        data: { revokedAt: new Date() },
      });
  }

  private async application(userId: string) {
    const profile = await this.prisma.merchantProfile.findUnique({
      where: { userId, user: { role: { name: UserRoles.MERCHANT } } },
      select: {
        id: true,
        businessName: true,
        businessLocation: true,
        businessTypeId: true,
        otherBusinessType: true,
        type: { select: { id: true, name: true, isOther: true } },
        approvalStatus: true,
        createdAt: true,
        reviewedAt: true,
        rejectionReason: true,
        user: {
          select: { name: true, username: true, email: true, phone: true },
        },
      },
    });
    if (!profile) throw new UnauthorizedException(invalid);
    const {
      id,
      businessName,
      businessLocation,
      businessTypeId,
      otherBusinessType,
      type,
      approvalStatus,
      createdAt,
      reviewedAt,
      user,
    } = profile;
    return {
      message: 'Merchant application retrieved successfully.',
      data: {
        id,
        businessName,
        businessLocation,
        businessTypeId,
        otherBusinessType,
        type: { id: type.id, name: type.name, isOther: type.isOther },
        approvalStatus,
        createdAt,
        reviewedAt,
        rejectionReason:
          approvalStatus === 'REJECTED' ? profile.rejectionReason : null,
        user: {
          name: user.name,
          username: user.username,
          email: user.email,
          phone: user.phone,
        },
      },
    };
  }
}
