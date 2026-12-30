import { AuthController } from './auth.controller.js';
import {
  UnauthorizedException,
  ServiceUnavailableException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { JwtService } from '@nestjs/jwt';
import * as bcrypt from 'bcrypt';
import type { Request, Response } from 'express';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { PrismaService } from '../../database/prisma.service.js';
import { AuthService } from './auth.service.js';
import { MerchantStatusController } from './merchant-status.controller.js';
import { MerchantStatusService } from './merchant-status.service.js';

const access = 'a'.repeat(40);
const refresh = 'b'.repeat(40);
const secret = 'c'.repeat(40);
const dto = { identifier: ' Nico ', password: 'example-password' };
const hashPassword = bcrypt.hashSync(dto.password, 4);
afterEach(() => {
  vi.unstubAllEnvs();
  vi.useRealTimers();
});

function setup(approvalStatus = 'PENDING', role = 'MERCHANT', key = secret) {
  vi.stubEnv('JWT_REFRESH_SECRET', refresh);
  const jwt = new JwtService({ secret: access });
  const config = new ConfigService({
    JWT_ACCESS_SECRET: access,
    JWT_REFRESH_SECRET: refresh,
    MERCHANT_STATUS_SECRET: key,
  });
  const user = {
    id: 'owner',
    name: 'Nico',
    username: 'nico',
    email: 'nico@example.com',
    phone: null,
    hashPassword,
    role: { name: role, permissions: [] },
    status: approvalStatus === 'APPROVED' ? 1 : 0,
    merchantProfile: { approvalStatus },
  };
  const profile = {
    id: 'profile',
    businessName: 'ABC',
    businessLocation: 'Phnom Penh',
    businessTypeId: 2,
    otherBusinessType: null,
    type: { id: 2, name: 'Electronics', isOther: false },
    approvalStatus,
    createdAt: new Date(),
    reviewedAt: approvalStatus === 'PENDING' ? null : new Date(),
    rejectionReason: 'Missing documents',
    reviewNote: 'secret',
    reviewedById: 'ceo',
    reviewedBy: { name: 'private' },
    user,
  };
  type Row = {
    id: string;
    userId: string;
    tokenHash: string;
    expiresAt: Date;
    revokedAt: Date | null;
  };
  let row: Row | undefined;
  type Filter = Partial<Omit<Row, 'expiresAt'>> & {
    expiresAt?: { gt: Date };
    OR?: Filter[];
  };
  function matches(where: Filter): boolean {
    return (
      !!row &&
      (!where.OR || where.OR.some(matches)) &&
      (!where.expiresAt || row.expiresAt > where.expiresAt.gt) &&
      (['id', 'userId', 'tokenHash', 'revokedAt'] as const).every(
        (k) => !(k in where) || row?.[k] === where[k],
      )
    );
  }
  const prisma = {
    merchantStatusSession: {
      create: vi.fn(async ({ data }: { data: Row }) => {
        row = { ...data, revokedAt: null };
      }),
      findUnique: vi.fn(async ({ where }: { where: Filter }) =>
        matches(where) ? { ...row } : null,
      ),
      updateMany: vi.fn(
        async ({ where, data }: { where: Filter; data: Partial<Row> }) => {
          if (!row || !matches(where)) return { count: 0 };
          Object.assign(row, data);
          return { count: 1 };
        },
      ),
    },
    user: { findUnique: vi.fn().mockResolvedValue(user) },
    merchantProfile: {
      findUnique: vi.fn(({ where }) =>
        Promise.resolve(
          where.userId === user.id && where.user.role.name === role
            ? profile
            : null,
        ),
      ),
    },
    refreshSession: {
      create: vi.fn(),
      findUnique: vi.fn().mockResolvedValue({
        id: 'session',
        userId: user.id,
        user,
        expiresAt: new Date(Date.now() + 60000),
      }),
      updateMany: vi.fn().mockResolvedValue({ count: 1 }),
    },
  };
  const db = prisma as unknown as PrismaService;
  const service = new MerchantStatusService(db, jwt, config);
  const controller = new MerchantStatusController(service);
  const response = { cookie: vi.fn(), clearCookie: vi.fn() };
  return {
    prisma,
    user,
    profile,
    jwt,
    service,
    controller,
    auth: new AuthService(db, jwt),
    response,
    res: response as unknown as Response,
  };
}

describe('merchant status', () => {
  it.each(['PENDING', 'APPROVED', 'REJECTED'])(
    'returns only public %s fields',
    async (status) => {
      const { controller, res, response, prisma, profile } = setup(status);
      const result = await controller.verify('local', dto, res);
      expect(prisma.user.findUnique).toHaveBeenCalledWith(
        expect.objectContaining({ where: { username: 'nico' } }),
      );
      expect(result.data).toEqual({
        id: 'profile',
        businessName: 'ABC',
        businessLocation: 'Phnom Penh',
        businessTypeId: 2,
        otherBusinessType: null,
        type: profile.type,
        approvalStatus: status,
        createdAt: profile.createdAt,
        reviewedAt: profile.reviewedAt,
        rejectionReason: status === 'REJECTED' ? 'Missing documents' : null,
        user: {
          name: 'Nico',
          username: 'nico',
          email: 'nico@example.com',
          phone: null,
        },
      });
      expect(response.cookie).toHaveBeenCalledTimes(
        status === 'PENDING' ? 2 : 0,
      );
      if (status === 'PENDING')
        expect(response.cookie).toHaveBeenCalledWith(
          'merchant_status_token',
          expect.any(String),
          {
            path: '/auth/register/merchant/status',
            httpOnly: true,
            secure: process.env.NODE_ENV === 'production',
            sameSite: 'lax',
            maxAge: 900000,
          },
        );
      expect(prisma.refreshSession.create).not.toHaveBeenCalled();
    },
  );

  it('polls by session identity and reflects current review', async () => {
    const { service, profile, controller, prisma, res } = setup();
    const { tokens } = await service.verify({
      ...dto,
      identifier: ' NICO@Example.com ',
    });
    expect(prisma.user.findUnique).toHaveBeenCalledWith(
      expect.objectContaining({ where: { email: 'nico@example.com' } }),
    );
    profile.approvalStatus = 'REJECTED';
    const request = {
      cookies: { merchant_status_token: tokens!.token },
      query: { userId: 'other', applicationId: 'other' },
    } as unknown as Request;
    expect((await controller.current(request, res)).data).toMatchObject({
      id: 'profile',
      approvalStatus: 'REJECTED',
      rejectionReason: 'Missing documents',
    });
    prisma.merchantProfile.findUnique.mockResolvedValueOnce(null);
    await expect(controller.current(request, res)).rejects.toThrow(
      UnauthorizedException,
    );
  });

  it.each(['password', 'unknown', 'role', 'profile'])(
    'uses generic errors for %s',
    async (reason) => {
      const { prisma, service } = setup(
        'PENDING',
        reason === 'role' ? 'CEO' : 'MERCHANT',
      );
      if (reason === 'unknown')
        prisma.user.findUnique.mockResolvedValueOnce(null);
      if (reason === 'profile')
        prisma.merchantProfile.findUnique.mockResolvedValueOnce(null);
      await expect(
        service.verify(
          reason === 'password' ? { ...dto, password: 'wrong-password' } : dto,
        ),
      ).rejects.toThrow('Invalid username, email or password');
      if (reason === 'password' || reason === 'unknown')
        expect(prisma.merchantProfile.findUnique).not.toHaveBeenCalled();
    },
  );

  it('rejects absent, malformed, expired and incorrectly scoped tokens', async () => {
    const { jwt, service, prisma } = setup();
    const claims = {
      sub: 'owner',
      purpose: 'merchant-status',
      iss: 'hou-express-merchant-status',
      aud: 'merchant-application-tracking',
      exp: Math.floor(Date.now() / 1000) + 60,
    };
    for (const token of [
      undefined,
      'bad',
      jwt.sign(
        {
          sub: claims.sub,
          purpose: claims.purpose,
          iss: claims.iss,
          aud: claims.aud,
        },
        { secret },
      ),
      ...[
        { exp: 1 },
        { iss: 'other' },
        { aud: 'other' },
        { purpose: 'other' },
      ].map((change) => jwt.sign({ ...claims, ...change }, { secret })),
    ]) {
      await expect(service.current(token)).rejects.toThrow(
        UnauthorizedException,
      );
    }
    expect(prisma.merchantProfile.findUnique).not.toHaveBeenCalled();
  });

  it.each(['', access, refresh])(
    'fails closed for missing or reused key %#',
    async (key) => {
      const { service } = setup('PENDING', 'MERCHANT', key);
      await expect(service.verify(dto)).rejects.toThrow(
        ServiceUnavailableException,
      );
    },
  );

  it('keeps normal login and refresh separate', async () => {
    const { auth, jwt, service, prisma } = setup('APPROVED');
    const normal = await auth.login(dto);
    const { token } = await service.start('owner');
    expect(() => jwt.verify(token)).toThrow();
    await expect(auth.refresh(token)).rejects.toThrow(UnauthorizedException);
    await expect(service.current(normal.accessToken)).rejects.toThrow(
      UnauthorizedException,
    );
    await expect(service.current(normal.refreshToken)).rejects.toThrow(
      UnauthorizedException,
    );
    const rotated = await auth.refresh(normal.refreshToken);
    expect(jwt.verify(rotated.accessToken)).toMatchObject({ sub: 'owner' });
    expect(prisma.refreshSession.create).toHaveBeenCalledTimes(2);
  });

  it.each(['PENDING', 'REJECTED', 'APPROVED'])(
    'keeps inactive %s login blocked',
    async (status) => {
      const { auth, user } = setup(status);
      user.status = 0;
      await expect(auth.login(dto)).rejects.toThrow(UnauthorizedException);
    },
  );

  const request = (refresh: string, token?: string) =>
    ({
      cookies: {
        merchant_status_refresh: refresh,
        merchant_status_token: token,
      },
    }) as unknown as Request;

  it('registers without changing the response or establishing dashboard auth', async () => {
    const { auth, service, res, response, prisma } = setup();
    const result = { data: { id: 'owner' } };
    vi.spyOn(auth, 'registerMerchant').mockResolvedValue(
      result as Awaited<ReturnType<AuthService['registerMerchant']>>,
    );
    expect(
      await new AuthController(auth, service).registerMerchant(
        {} as never,
        res,
      ),
    ).toBe(result);
    expect(response.cookie.mock.calls.map(([name]) => name)).toEqual([
      'merchant_status_token',
      'merchant_status_refresh',
    ]);
    expect(prisma.refreshSession.create).not.toHaveBeenCalled();
  });

  it('renews automatically after 15 minutes, keeping the original 30 day deadline', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    const { service, controller, response, res, prisma } = setup();
    const first = await service.start('owner');
    expect(first.expiresAt.getTime()).toBe(
      (Math.floor(Date.now() / 1000) + 30 * 86400) * 1000,
    );
    expect(
      prisma.merchantStatusSession.create.mock.calls[0][0].data.tokenHash,
    ).not.toBe(first.refresh);
    vi.setSystemTime(Date.now() + 900000);
    await expect(service.current(first.token)).rejects.toThrow(
      UnauthorizedException,
    );
    await controller.current(request(first.refresh, first.token), res);
    const next = response.cookie.mock.calls[1][1];
    expect(next).not.toBe(first.refresh);
    expect(response.cookie).toHaveBeenCalledWith(
      'merchant_status_refresh',
      next,
      expect.objectContaining({ httpOnly: true, expires: first.expiresAt }),
    );
    vi.setSystemTime(first.expiresAt.getTime() - 60000);
    const { tokens } = await service.refresh(next);
    expect(tokens!.expiresAt).toEqual(first.expiresAt);
    vi.setSystemTime(first.expiresAt);
    await expect(service.current(tokens!.token)).rejects.toThrow(
      UnauthorizedException,
    );
    await expect(service.refresh(tokens!.refresh)).rejects.toThrow(
      UnauthorizedException,
    );
  });

  it('allows one concurrent rotation and rejects replay without clearing the winning cookies', async () => {
    const { service, controller, response, res } = setup();
    const first = await service.start('owner');
    const results = await Promise.allSettled(
      [1, 2].map(() => controller.refresh(request(first.refresh), res)),
    );
    expect(results.map((r) => r.status).sort()).toEqual([
      'fulfilled',
      'rejected',
    ]);
    expect(response.clearCookie).not.toHaveBeenCalled();
    expect(response.cookie).toHaveBeenCalledTimes(2);
    await expect(service.refresh(first.refresh)).rejects.toThrow(
      UnauthorizedException,
    );
    await service.refresh(response.cookie.mock.calls[1][1]);
  });

  it.each(['APPROVED', 'REJECTED'])(
    'returns %s once after browser reopen and supports reverification',
    async (status) => {
      const { service, controller, profile, response, res } = setup();
      const first = await service.start('owner');
      profile.approvalStatus = status;
      const result = await controller.current(request(first.refresh), res);
      expect(result.data.approvalStatus).toBe(status);
      expect(result.data.rejectionReason).toBe(
        status === 'REJECTED' ? profile.rejectionReason : null,
      );
      expect(JSON.stringify(result)).not.toMatch(
        /reviewNote|reviewedBy|secret|private/,
      );
      expect(response.cookie).not.toHaveBeenCalled();
      expect(response.clearCookie).toHaveBeenCalledTimes(2);
      await expect(service.refresh(first.refresh)).rejects.toThrow(
        UnauthorizedException,
      );
      expect(await service.verify(dto)).toEqual({ result, tokens: null });
    },
  );

  it.each([true, false])(
    'revokes both credentials on logout with access present = %s',
    async (present) => {
      const { service, controller, res, response } = setup();
      const first = await service.start('owner');
      await controller.logout(
        request(first.refresh, present ? first.token : undefined),
        res,
      );
      expect(response.clearCookie.mock.calls.map(([name]) => name)).toEqual([
        'merchant_status_token',
        'merchant_status_refresh',
      ]);
      await expect(service.current(first.token)).rejects.toThrow(
        UnauthorizedException,
      );
      await expect(service.refresh(first.refresh)).rejects.toThrow(
        UnauthorizedException,
      );
    },
  );

  it('limits repeated verification attempts', async () => {
    const { controller, res } = setup();
    for (let i = 0; i < 10; i++) await controller.verify('local', dto, res);
    await expect(controller.verify('local', dto, res)).rejects.toMatchObject({
      status: 429,
    });
  });
});
