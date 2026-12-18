import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { mkdir, mkdtemp, readdir, rm, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import sharp from 'sharp';
import type { PrismaService } from '../../database/prisma.service.js';
import type { CreateTicketDto } from './dto/create-ticket.dto.js';
import type { TicketsService as TicketsServiceType } from './tickets.service.js';
import 'multer';

describe('TicketsService attachments', () => {
  let storage: string;
  let service: TicketsServiceType;
  let ServiceClass: new (prisma: PrismaService) => TicketsServiceType;
  let tx: any;
  let prisma: any;
  const requester = 'user-1';
  const dto: CreateTicketDto = {
    categoryId: 1,
    description: 'Image test ticket',
    estimateAmount: 12.5,
    priority: undefined,
    deadline: '2027-01-01',
    requestedBy: requester,
  };

  beforeAll(async () => {
    storage = await mkdtemp(join(tmpdir(), 'hou-ticket-images-'));
    process.env.TICKET_STORAGE_DIR = storage;
    const module = await import('./tickets.service.js');
    ServiceClass = module.TicketsService;
  });

  beforeEach(async () => {
    await rm(storage, { recursive: true, force: true });
    await mkdir(storage, { recursive: true });
    tx = {
      ticket: {
        findMany: vi.fn().mockResolvedValue([]),
        create: vi.fn().mockImplementation(async ({ data }: any) => ({
          id: 7,
          ticketNumber: 'TICK-2026-001',
          categoryId: data.categoryId,
          description: data.description,
          estimateAmount: data.estimateAmount,
          priority: data.priority,
          status: data.status,
          deadline: new Date(data.deadline),
          requestedBy: data.requestedBy,
          createdAt: new Date(),
          updatedAt: new Date(),
          category: { id: 1, name: 'General', isActive: true, createdAt: new Date(), updatedAt: new Date() },
          requester: { id: requester, name: 'Test User' },
          attachments: (data.attachments?.create ?? []).map((item: any, index: number) => ({
            id: index + 11, ticketId: 7, ...item, createdAt: new Date(),
          })),
        })),
      },
      ticketStatusHistory: { create: vi.fn().mockResolvedValue({}) },
    };
    prisma = {
      $transaction: vi.fn((callback: (client: unknown) => unknown) => callback(tx)),
      ticketAttachment: { findUnique: vi.fn(), findMany: vi.fn().mockResolvedValue([]) },
    };
    service = new ServiceClass(prisma as PrismaService);
  });

  afterAll(async () => {
    await rm(storage, { recursive: true, force: true });
    delete process.env.TICKET_STORAGE_DIR;
  });

  async function image(mimeType = 'image/png', format: 'png' | 'jpeg' | 'webp' = 'png') {
    const buffer = await sharp({ create: { width: 12, height: 9, channels: 3, background: '#cc3344' } })[format]().toBuffer();
    return { buffer, size: buffer.length, mimetype: mimeType, originalname: '../client-name.png' } as Express.Multer.File;
  }

  it('preserves JSON ticket creation without attachments', async () => {
    const result = await service.createTicket(dto);
    expect(result.ticket.attachments).toEqual([]);
    expect(tx.ticket.create).toHaveBeenCalledOnce();
  });

  it('stores one or multiple validated images as private re-encoded WebP files', async () => {
    const result = await service.createTicket(dto, [await image()]);
    expect(result.ticket.attachments[0]).toMatchObject({ mimeType: 'image/webp', url: '/ticket/attachments/11' });
    expect(result.ticket.attachments[0]).not.toHaveProperty('filePath');
    const names = await readdir(storage);
    expect(names).toHaveLength(1);
    expect(names[0]).toMatch(/^[0-9a-f-]{36}\.webp$/i);
    expect((await stat(join(storage, names[0]))).mode & 0o777).toBe(0o600);

    const multi = await service.createTicket(dto, [await image(), await image('image/jpeg', 'jpeg')]);
    expect(multi.ticket.attachments).toHaveLength(2);
    expect(await readdir(storage)).toHaveLength(3);
  });

  it('rejects corrupt bytes and MIME mismatches', async () => {
    await expect(service.createTicket(dto, [{ buffer: Buffer.from('not an image'), size: 12, mimetype: 'image/png' } as Express.Multer.File])).rejects.toThrow();
    await expect(service.createTicket(dto, [await image('image/jpeg', 'png')])).rejects.toThrow();
    expect(await readdir(storage)).toHaveLength(0);
  });

  it('enforces image count and input byte limits', async () => {
    const tooMany = Array.from({ length: 6 }, () => ({ buffer: Buffer.alloc(0), size: 0, mimetype: 'image/png' } as Express.Multer.File));
    await expect(service.createTicket(dto, tooMany)).rejects.toThrow('A maximum of 5 images is allowed');
    const tooLarge = { buffer: Buffer.alloc(5 * 1024 * 1024 + 1), size: 5 * 1024 * 1024 + 1, mimetype: 'image/png' } as Express.Multer.File;
    await expect(service.createTicket(dto, [tooLarge])).rejects.toThrow('Each image must be 5 MB or smaller');
  });

  it('handles quota exhaustion without blocking JSON tickets', async () => {
    process.env.TICKET_STORAGE_QUOTA_BYTES = '1';
    await expect(service.createTicket(dto, [await image()])).rejects.toThrow('Ticket image storage is full');
    await expect(service.createTicket(dto)).resolves.toMatchObject({ ticket: { attachments: [] } });
    delete process.env.TICKET_STORAGE_QUOTA_BYTES;
  });

  it('removes written files when the database transaction fails', async () => {
    tx.ticketStatusHistory.create.mockRejectedValueOnce(new Error('database failure'));
    await expect(service.createTicket(dto, [await image()])).rejects.toThrow('database failure');
    expect(await readdir(storage)).toHaveLength(0);
  });

  it('authorizes retrieval against the owning ticket and hides private paths', async () => {
    const created = await service.createTicket(dto, [await image()]);
    const filename = (await readdir(storage))[0];
    prisma.ticketAttachment.findUnique.mockResolvedValue({
      id: created.ticket.attachments[0].id,
      fileName: filename,
      ticket: { id: 7, requestedBy: requester },
    });
    const result = await service.getAttachment(created.ticket.attachments[0].id, { userId: requester, role: 'STAFF' } as any);
    expect(result.path).toContain(storage);
    await expect(service.getAttachment(created.ticket.attachments[0].id, { userId: 'other-user', role: 'STAFF' } as any)).rejects.toThrow();
  });

  it('returns actor display names using a batched lookup and searches by actor name', async () => {
    const record = {
      id: 128,
      ticketId: 13,
      action: 'APPROVED',
      actionBy: 'actor-1',
      comment: null,
      createdAt: new Date('2026-12-17T17:23:47.000Z'),
      ticket: {
        ticketNumber: 'TICK-2026-013',
        category: { name: 'Office' },
        requester: { id: 'requester-1', name: 'Test CEO' },
      },
    };
    prisma.ticketStatusHistory = {
      findMany: vi.fn().mockResolvedValue([record]),
      count: vi.fn().mockResolvedValue(1),
    };
    prisma.user = {
      findMany: vi.fn().mockResolvedValue([{ id: 'actor-1', name: 'Test CEO' }]),
    };

    const result = await service.getActionHistory(
      { page: 1, limit: 10, search: 'Test CEO' } as any,
      { userId: 'viewer-1', role: 'ADMIN' } as any,
    );

    expect(prisma.user.findMany).toHaveBeenCalledTimes(2);
    expect(prisma.user.findMany).toHaveBeenLastCalledWith({
      where: { id: { in: ['actor-1'] } },
      select: { id: true, name: true },
    });
    expect(prisma.ticketStatusHistory.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({
          OR: expect.arrayContaining([{ actionBy: { in: ['actor-1'] } }]),
        }),
      }),
    );
    expect(result.data[0]).toMatchObject({
      actionBy: 'actor-1',
      actionByName: 'Test CEO',
    });
  });
});
