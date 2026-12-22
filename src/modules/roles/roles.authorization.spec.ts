import type { INestApplication } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { JwtModule, JwtService } from '@nestjs/jwt';
import { PassportModule } from '@nestjs/passport';
import { Test } from '@nestjs/testing';
import cookieParser from 'cookie-parser';
import request from 'supertest';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { CeoGuard } from '../../common/guards/ceo.guard.js';
import { JwtStrategy } from '../../common/strategies/jwt.strategy.js';
import { PrismaService } from '../../database/prisma.service.js';
import { OrganizationalChartController } from '../organizational-chart/organizational-chart.controller.js';
import { OrganizationalChartService } from '../organizational-chart/organizational-chart.service.js';
import { RolesController } from './roles.controller.js';
import { RolesService } from './roles.service.js';

describe('Roles and organizational chart authorization', () => {
  const prisma = {
    user: {
      findUnique: vi.fn(),
      findFirst: vi.fn(),
      findMany: vi.fn().mockResolvedValue([]),
    },
    role: {
      findMany: vi.fn().mockResolvedValue([]),
      findUnique: vi.fn().mockResolvedValue({ id: 'requested-role' }),
      create: vi.fn().mockResolvedValue({
        id: 'created-role',
        name: 'NEW ROLE',
        description: null,
        _count: { users: 0 },
      }),
    },
    permission: { findMany: vi.fn().mockResolvedValue([]) },
    rolePermission: { findMany: vi.fn().mockResolvedValue([]) },
    sideBarMenu: { findMany: vi.fn().mockResolvedValue([]) },
    roleSideBarMenu: { findMany: vi.fn().mockResolvedValue([]) },
  };
  let app: INestApplication;
  let jwtService: JwtService;

  beforeAll(async () => {
    const moduleRef = await Test.createTestingModule({
      imports: [
        PassportModule.register({ defaultStrategy: 'jwt' }),
        JwtModule.register({ secret: 'roles-test-secret' }),
      ],
      controllers: [RolesController, OrganizationalChartController],
      providers: [
        RolesService,
        OrganizationalChartService,
        CeoGuard,
        JwtStrategy,
        {
          provide: ConfigService,
          useValue: { getOrThrow: () => 'roles-test-secret' },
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
    prisma.user.findFirst.mockReset();
    prisma.user.findMany.mockResolvedValue([]);
    prisma.role.findMany.mockResolvedValue([]);
    prisma.role.findUnique.mockResolvedValue({ id: 'requested-role' });
    prisma.role.create.mockClear();
    prisma.permission.findMany.mockResolvedValue([]);
    prisma.rolePermission.findMany.mockResolvedValue([]);
    prisma.sideBarMenu.findMany.mockResolvedValue([]);
    prisma.roleSideBarMenu.findMany.mockResolvedValue([]);
  });

  afterAll(async () => {
    await app.close();
  });

  function setCurrentAccount(
    role: string,
    status = 1,
    userId = 'current-user',
    roleId = 'current-role',
  ) {
    const account = {
      id: userId,
      status,
      roleId,
      role: { name: role },
    };
    prisma.user.findUnique.mockResolvedValue(account);
    prisma.user.findFirst.mockResolvedValue(account);
  }

  async function accessCookie(role: string) {
    const token = await jwtService.signAsync({
      sub: 'current-user',
      email: 'current@example.com',
      role,
    });
    return `access_token=${token}`;
  }

  it('denies unauthenticated role configuration and organizational chart access', async () => {
    await request(app.getHttpServer()).get('/roles').expect(401);
    await request(app.getHttpServer()).get('/organizational-chart').expect(401);
  });

  it('denies Visitors role configuration access even with a stale internal JWT role', async () => {
    const roleId = '00000000-0000-4000-8000-000000000003';
    setCurrentAccount('VISITOR');
    const cookie = await accessCookie('ADMIN');

    await request(app.getHttpServer())
      .get('/roles')
      .set('Cookie', cookie)
      .expect(403);
    await request(app.getHttpServer())
      .get('/roles/permissions')
      .set('Cookie', cookie)
      .expect(403);
    await request(app.getHttpServer())
      .get('/roles/sidebar-menus')
      .set('Cookie', cookie)
      .expect(403);
    await request(app.getHttpServer())
      .get(`/roles/${roleId}/permissions`)
      .set('Cookie', cookie)
      .expect(403);
    await request(app.getHttpServer())
      .get(`/roles/${roleId}/sidebar-menus`)
      .set('Cookie', cookie)
      .expect(403);
    await request(app.getHttpServer())
      .get(`/roles/${roleId}`)
      .set('Cookie', cookie)
      .expect(403);
  });

  it('denies Visitors organizational chart access based on the current database role', async () => {
    setCurrentAccount('VISITOR');
    const cookie = await accessCookie('CEO');

    await request(app.getHttpServer())
      .get('/organizational-chart')
      .set('Cookie', cookie)
      .expect(403);
    expect(prisma.user.findMany).not.toHaveBeenCalled();
  });

  it('denies inactive accounts even when the token role is authorized', async () => {
    setCurrentAccount('ADMIN', 0);
    const cookie = await accessCookie('ADMIN');

    await request(app.getHttpServer())
      .get('/roles')
      .set('Cookie', cookie)
      .expect(403);
    await request(app.getHttpServer())
      .get('/organizational-chart')
      .set('Cookie', cookie)
      .expect(403);
  });

  it('preserves active internal role and organizational chart reads', async () => {
    setCurrentAccount('ADMIN');
    const cookie = await accessCookie('VISITOR');

    await request(app.getHttpServer())
      .get('/roles')
      .set('Cookie', cookie)
      .expect(200);
    await request(app.getHttpServer())
      .get('/organizational-chart')
      .set('Cookie', cookie)
      .expect(200);
  });

  it('preserves Merchant access to its own sidebar assignment only', async () => {
    const merchantRoleId = '00000000-0000-4000-8000-000000000001';
    const otherRoleId = '00000000-0000-4000-8000-000000000002';
    setCurrentAccount('MERCHANT', 1, 'current-user', merchantRoleId);
    const cookie = await accessCookie('MERCHANT');

    await request(app.getHttpServer())
      .get('/roles/sidebar-menus')
      .set('Cookie', cookie)
      .expect(200);
    await request(app.getHttpServer())
      .get(`/roles/${merchantRoleId}/sidebar-menus`)
      .set('Cookie', cookie)
      .expect(200)
      .expect({ roleId: merchantRoleId, menuIds: [] });
    await request(app.getHttpServer())
      .get(`/roles/${otherRoleId}/sidebar-menus`)
      .set('Cookie', cookie)
      .expect(403);
    await request(app.getHttpServer())
      .get('/roles')
      .set('Cookie', cookie)
      .expect(403);
  });

  it('limits non-CEO internal accounts to their own sidebar assignments', async () => {
    const ownRoleId = '00000000-0000-4000-8000-000000000004';
    const otherRoleId = '00000000-0000-4000-8000-000000000005';
    setCurrentAccount('ADMIN', 1, 'current-user', ownRoleId);
    const cookie = await accessCookie('ADMIN');

    await request(app.getHttpServer())
      .get(`/roles/${ownRoleId}/sidebar-menus`)
      .set('Cookie', cookie)
      .expect(200);
    await request(app.getHttpServer())
      .get(`/roles/${otherRoleId}/sidebar-menus`)
      .set('Cookie', cookie)
      .expect(403);
  });

  it('preserves CEO-only role management access using the current database role', async () => {
    setCurrentAccount('CEO');
    const cookie = await accessCookie('VISITOR');

    await request(app.getHttpServer())
      .post('/roles')
      .set('Cookie', cookie)
      .send({ name: 'New Role' })
      .expect(201);
    expect(prisma.role.create).toHaveBeenCalledOnce();
  });
});
