import type { INestApplication } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { JwtModule, JwtService } from '@nestjs/jwt';
import { PassportModule } from '@nestjs/passport';
import { Test } from '@nestjs/testing';
import cookieParser from 'cookie-parser';
import request from 'supertest';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { JwtStrategy } from '../../common/strategies/jwt.strategy.js';
import { PrismaService } from '../../database/prisma.service.js';
import { TicketCategoriesController } from '../ticket-categories/ticket-categories.controller.js';
import { TicketCategoriesService } from '../ticket-categories/ticket-categories.service.js';
import { TicketAccountGuard } from './ticket-account.guard.js';
import {
  TicketUploadConcurrencyInterceptor,
  TicketUploadCsrfGuard,
  TicketUploadRateLimitGuard,
} from './ticket-upload-security.js';
import { TicketsController } from './tickets.controller.js';
import { TicketsService } from './tickets.service.js';

describe('Ticket access authorization', () => {
  const prisma = { user: { findUnique: vi.fn() } };
  const ticketsService = {
    findAllTickets: vi.fn().mockResolvedValue({ data: [], meta: {} }),
    createTicket: vi.fn(),
    getAttachment: vi.fn(),
    findAllCategory: vi.fn().mockResolvedValue([]),
    getTicketMetrics: vi.fn().mockResolvedValue({}),
    getActionHistory: vi.fn().mockResolvedValue({ data: [], meta: {} }),
    approveTicket: vi.fn().mockResolvedValue({ id: 1 }),
    rejectTicket: vi.fn().mockResolvedValue({ id: 1 }),
    pendingTicket: vi.fn().mockResolvedValue({ id: 1 }),
  };
  const ticketCategoriesService = {
    create: vi.fn().mockResolvedValue({ id: 1 }),
    findAll: vi.fn().mockResolvedValue([]),
    findOne: vi.fn().mockResolvedValue({ id: 1 }),
    update: vi.fn().mockResolvedValue({ id: 1 }),
    remove: vi.fn().mockResolvedValue({ id: 1 }),
  };
  let app: INestApplication;
  let jwtService: JwtService;

  beforeAll(async () => {
    const moduleRef = await Test.createTestingModule({
      imports: [
        PassportModule.register({ defaultStrategy: 'jwt' }),
        JwtModule.register({ secret: 'ticket-test-secret' }),
      ],
      controllers: [TicketsController, TicketCategoriesController],
      providers: [
        TicketAccountGuard,
        JwtStrategy,
        TicketUploadConcurrencyInterceptor,
        TicketUploadCsrfGuard,
        TicketUploadRateLimitGuard,
        {
          provide: ConfigService,
          useValue: { getOrThrow: () => 'ticket-test-secret' },
        },
        { provide: PrismaService, useValue: prisma },
        { provide: TicketsService, useValue: ticketsService },
        { provide: TicketCategoriesService, useValue: ticketCategoriesService },
      ],
    }).compile();

    app = moduleRef.createNestApplication();
    app.use(cookieParser());
    await app.init();
    jwtService = moduleRef.get(JwtService);
  });

  beforeEach(() => {
    prisma.user.findUnique.mockReset();
    vi.clearAllMocks();
  });

  afterAll(async () => {
    await app.close();
  });

  function setAccount(role: string, status = 1) {
    prisma.user.findUnique.mockResolvedValue({
      status,
      role: { name: role },
    });
  }

  async function accessCookie(role: string) {
    const token = await jwtService.signAsync({
      sub: 'ticket-user',
      email: 'ticket@example.com',
      role,
    });
    return `access_token=${token}`;
  }

  it('denies unauthenticated ticket and ticket-category access', async () => {
    await request(app.getHttpServer()).get('/ticket/tickets').expect(401);
    await request(app.getHttpServer()).get('/ticket/category').expect(401);
    await request(app.getHttpServer()).get('/ticket-categories').expect(401);
    await request(app.getHttpServer())
      .post('/ticket/create')
      .send({})
      .expect(401);
  });

  it('denies Visitors on ticket operations regardless of a stale internal JWT role', async () => {
    setAccount('VISITOR');
    const cookie = await accessCookie('ADMIN');

    await request(app.getHttpServer())
      .get('/ticket/tickets')
      .set('Cookie', cookie)
      .expect(403);
    await request(app.getHttpServer())
      .get('/ticket/category')
      .set('Cookie', cookie)
      .expect(403);
    await request(app.getHttpServer())
      .post('/ticket/create')
      .set('Cookie', cookie)
      .send({})
      .expect(403);
    await request(app.getHttpServer())
      .get('/ticket-categories')
      .set('Cookie', cookie)
      .expect(403);
    await request(app.getHttpServer())
      .put('/ticket/1/approve')
      .set('Cookie', cookie)
      .send({})
      .expect(403);
  });

  it('denies inactive accounts before ticket service access', async () => {
    setAccount('ADMIN', 0);
    const cookie = await accessCookie('ADMIN');

    await request(app.getHttpServer())
      .get('/ticket/tickets')
      .set('Cookie', cookie)
      .expect(403);
    await request(app.getHttpServer())
      .get('/ticket-categories')
      .set('Cookie', cookie)
      .expect(403);
    expect(ticketsService.findAllTickets).not.toHaveBeenCalled();
    expect(ticketCategoriesService.findAll).not.toHaveBeenCalled();
  });

  it('preserves active internal ticket and category reads using the database role', async () => {
    setAccount('ADMIN');
    const cookie = await accessCookie('VISITOR');

    await request(app.getHttpServer())
      .get('/ticket/tickets')
      .set('Cookie', cookie)
      .expect(200);
    await request(app.getHttpServer())
      .get('/ticket-categories')
      .set('Cookie', cookie)
      .expect(200);

    expect(ticketsService.findAllTickets).toHaveBeenCalledWith(
      expect.any(Object),
      expect.objectContaining({ role: 'ADMIN', userId: 'ticket-user' }),
    );
  });

  it('preserves existing Merchant access to authenticated ticket categories', async () => {
    setAccount('MERCHANT');
    const cookie = await accessCookie('MERCHANT');

    await request(app.getHttpServer())
      .get('/ticket/category')
      .set('Cookie', cookie)
      .expect(200);
    expect(ticketsService.findAllCategory).toHaveBeenCalledOnce();
  });

  it('uses the current database role for approval authorization', async () => {
    setAccount('STAFF');
    const staleAdminCookie = await accessCookie('ADMIN');
    await request(app.getHttpServer())
      .put('/ticket/1/approve')
      .set('Cookie', staleAdminCookie)
      .send({})
      .expect(403);

    setAccount('ADMIN');
    const staleStaffCookie = await accessCookie('STAFF');
    await request(app.getHttpServer())
      .put('/ticket/1/approve')
      .set('Cookie', staleStaffCookie)
      .send({})
      .expect(200);
    expect(ticketsService.approveTicket).toHaveBeenCalledOnce();
  });
});
