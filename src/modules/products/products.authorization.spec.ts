import { ConfigService } from '@nestjs/config';
import { JwtModule, JwtService } from '@nestjs/jwt';
import { Test } from '@nestjs/testing';
import cookieParser from 'cookie-parser';
import type { INestApplication } from '@nestjs/common';
import request from 'supertest';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { PassportModule } from '@nestjs/passport';
import { PrismaService } from '../../database/prisma.service.js';
import { JwtStrategy } from '../../common/strategies/jwt.strategy.js';
import { ProductsController } from './products.controller.js';
import { ProductsService } from './products.service.js';

describe('ProductsController authorization', () => {
  const prisma = {
    user: {
      findUnique: vi.fn(),
    },
    product: {
      findMany: vi.fn().mockResolvedValue([]),
      count: vi.fn().mockResolvedValue(0),
    },
    $transaction: vi.fn().mockResolvedValue([[], 0]),
  };
  let app: INestApplication;
  let jwtService: JwtService;

  beforeAll(async () => {
    const moduleRef = await Test.createTestingModule({
      imports: [
        PassportModule.register({ defaultStrategy: 'jwt' }),
        JwtModule.register({ secret: 'products-test-secret' }),
      ],
      controllers: [ProductsController],
      providers: [
        ProductsService,
        JwtStrategy,
        {
          provide: ConfigService,
          useValue: { getOrThrow: () => 'products-test-secret' },
        },
        { provide: PrismaService, useValue: prisma },
      ],
    }).compile();

    app = moduleRef.createNestApplication();
    app.use(cookieParser());
    await app.init();
    jwtService = moduleRef.get(JwtService);
  });

  beforeEach(() => {
    prisma.user.findUnique.mockReset();
    prisma.$transaction.mockClear();
  });

  afterAll(async () => {
    await app.close();
  });

  async function accessCookie(role: string, status = 1) {
    prisma.user.findUnique.mockResolvedValue({ status, role: { name: role } });
    const token = await jwtService.signAsync({
      sub: 'test-user',
      email: 'test@example.com',
      role,
    });
    return `access_token=${token}`;
  }

  it('keeps product listing and detail public', async () => {
    await request(app.getHttpServer()).get('/products').expect(200);
    await request(app.getHttpServer()).get('/products/7').expect(200);

    expect(prisma.user.findUnique).not.toHaveBeenCalled();
  });

  it('denies unauthenticated product mutations', async () => {
    await request(app.getHttpServer()).post('/products').send({}).expect(401);
    await request(app.getHttpServer())
      .patch('/products/7')
      .send({})
      .expect(401);
    await request(app.getHttpServer()).delete('/products/7').expect(401);
  });

  it('denies Visitor mutations even when the token role says ADMIN', async () => {
    const cookie = await accessCookie('ADMIN');
    prisma.user.findUnique.mockResolvedValue({
      status: 1,
      role: { name: 'VISITOR' },
    });

    await request(app.getHttpServer())
      .post('/products')
      .set('Cookie', cookie)
      .send({})
      .expect(403);
  });

  it('denies mutations for inactive accounts', async () => {
    const cookie = await accessCookie('ADMIN', 0);

    await request(app.getHttpServer())
      .patch('/products/7')
      .set('Cookie', cookie)
      .send({})
      .expect(403);
  });

  it.each(['CEO', 'ADMIN'])('allows active %s product management', async (role) => {
    const cookie = await accessCookie(role);

    const server = request(app.getHttpServer());
    await server
      .post('/products')
      .set('Cookie', cookie)
      .send({})
      .expect(201);
    await server
      .patch('/products/7')
      .set('Cookie', cookie)
      .send({})
      .expect(200);
    await server.delete('/products/7').set('Cookie', cookie).expect(200);
    expect(prisma.user.findUnique).toHaveBeenCalledWith({
      where: { id: 'test-user' },
      select: { status: true, role: { select: { name: true } } },
    });
  });
});
