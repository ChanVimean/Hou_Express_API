import { ConfigService } from '@nestjs/config';
import { JwtModule, JwtService } from '@nestjs/jwt';
import { Test } from '@nestjs/testing';
import type { INestApplication } from '@nestjs/common';
import cookieParser from 'cookie-parser';
import { PassportModule } from '@nestjs/passport';
import request from 'supertest';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { JwtStrategy } from '../../common/strategies/jwt.strategy.js';
import { PrismaService } from '../../database/prisma.service.js';
import { CustomersLeadActivitiesController } from './customer-lead-activities.controller.js';
import { CustomersLeadActivitiesService } from './customer-lead-activities.service.js';
import { CustomersLeadController } from './customers-lead.controller.js';
import { CustomersLeadService } from './customers-lead.service.js';

describe('Customer and lead authorization', () => {
  const prisma = {
    user: { findUnique: vi.fn() },
    customerLeadActivity: { findUnique: vi.fn(), update: vi.fn(), delete: vi.fn() },
  };
  const leadService = {
    findAll: vi.fn().mockResolvedValue({ data: [], meta: { total: 0 } }),
    findOne: vi.fn().mockResolvedValue({ data: {} }),
    create: vi.fn().mockResolvedValue({}),
    update: vi.fn().mockResolvedValue({}),
    remove: vi.fn().mockResolvedValue({}),
  };
  const activityService = {
    create: vi.fn().mockResolvedValue({}),
    findAll: vi.fn().mockResolvedValue({ data: [], meta: { total: 0 } }),
    update: vi.fn().mockResolvedValue({}),
    remove: vi.fn().mockResolvedValue({}),
  };
  let app: INestApplication;
  let jwtService: JwtService;

  beforeAll(async () => {
    const moduleRef = await Test.createTestingModule({
      imports: [
        PassportModule.register({ defaultStrategy: 'jwt' }),
        JwtModule.register({ secret: 'customers-lead-test-secret' }),
      ],
      controllers: [CustomersLeadController, CustomersLeadActivitiesController],
      providers: [
        JwtStrategy,
        {
          provide: ConfigService,
          useValue: { getOrThrow: () => 'customers-lead-test-secret' },
        },
        { provide: PrismaService, useValue: prisma },
        { provide: CustomersLeadService, useValue: leadService },
        { provide: CustomersLeadActivitiesService, useValue: activityService },
      ],
    }).compile();

    app = moduleRef.createNestApplication();
    app.use(cookieParser());
    await app.init();
    jwtService = moduleRef.get(JwtService);
  });

  beforeEach(() => {
    prisma.user.findUnique.mockReset();
    for (const method of Object.values(leadService)) method.mockClear();
    for (const method of Object.values(activityService)) method.mockClear();
  });

  afterAll(async () => app?.close());

  async function authCookie(
    tokenRole: string,
    currentRole: string,
    permissions: string[],
    status = 1,
  ) {
    prisma.user.findUnique.mockResolvedValue({
      status,
      role: {
        name: currentRole,
        permissions: permissions.map((slug) => ({ permission: { slug } })),
      },
    });
    const token = await jwtService.signAsync({
      sub: 'actor-id',
      email: 'actor@example.com',
      role: tokenRole,
    });
    return `access_token=${token}`;
  }

  it('rejects unauthenticated customer and activity requests', async () => {
    await request(app.getHttpServer()).get('/customers-lead').expect(401);
    await request(app.getHttpServer()).get('/customers-lead-activities').query({ customerLeadId: 'not-a-uuid' }).expect(401);
  });

  it.each(['VISITOR', 'MERCHANT'] as const)('denies current %s accounts', async (role) => {
    const cookie = await authCookie('CEO', role, ['customers-lead.view']);
    await request(app.getHttpServer())
      .get('/customers-lead')
      .set('Cookie', cookie)
      .expect(403);
    expect(leadService.findAll).not.toHaveBeenCalled();
  });

  it('denies inactive accounts', async () => {
    const cookie = await authCookie('CEO', 'CEO', ['customers-lead.view'], 0);
    await request(app.getHttpServer())
      .get('/customers-lead')
      .set('Cookie', cookie)
      .expect(403);
  });

  it('denies a stale internal JWT when the current role is Visitor', async () => {
    const cookie = await authCookie('ADMIN', 'VISITOR', ['customers-lead.view']);
    await request(app.getHttpServer())
      .get('/customers-lead')
      .set('Cookie', cookie)
      .expect(403);
  });

  it('preserves authorized internal access and rejects missing permissions', async () => {
    const allowed = await authCookie('CEO', 'CEO', ['customers-lead.view']);
    await request(app.getHttpServer())
      .get('/customers-lead')
      .set('Cookie', allowed)
      .expect(200);
    expect(leadService.findAll).toHaveBeenCalled();

    const denied = await authCookie('STAFF', 'STAFF', []);
    await request(app.getHttpServer())
      .get('/customers-lead')
      .set('Cookie', denied)
      .expect(403);
  });

  it('requires existing permissions for activity edits and deletes', async () => {
    const noUpdate = await authCookie('CEO', 'CEO', ['customers-lead.view']);
    await request(app.getHttpServer())
      .patch('/customers-lead-activities/00000000-0000-4000-8000-000000000001')
      .set('Cookie', noUpdate)
      .send({ description: 'Updated' })
      .expect(403);

    const noDelete = await authCookie('CEO', 'CEO', ['customers-lead.view']);
    await request(app.getHttpServer())
      .delete('/customers-lead-activities/00000000-0000-4000-8000-000000000001')
      .set('Cookie', noDelete)
      .expect(403);
    expect(activityService.update).not.toHaveBeenCalled();
    expect(activityService.remove).not.toHaveBeenCalled();
  });

  it('retains the existing creator ownership checks in the activity service', async () => {
    prisma.customerLeadActivity.findUnique.mockResolvedValue({
      id: 'activity-id',
      type: 'NOTE',
      createdById: 'another-user',
    });
    const service = new CustomersLeadActivitiesService(prisma as never);
    await expect(
      service.update('activity-id', { description: 'Changed' }, {
        userId: 'actor-id', email: 'actor@example.com', role: 'CEO',
      }),
    ).rejects.toThrow('You can only edit your own activities');
    await expect(
      service.remove('activity-id', {
        userId: 'actor-id', email: 'actor@example.com', role: 'CEO',
      }),
    ).rejects.toThrow('You can only delete your own activities');
    expect(prisma.customerLeadActivity.update).not.toHaveBeenCalled();
    expect(prisma.customerLeadActivity.delete).not.toHaveBeenCalled();
  });
});
