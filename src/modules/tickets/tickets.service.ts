import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  HttpException,
  Injectable,
  NotFoundException,
  PayloadTooLargeException,
  UnsupportedMediaTypeException,
} from '@nestjs/common';
import { chmod, mkdir, readdir, stat, unlink, writeFile } from 'node:fs/promises';
import { join, resolve, sep } from 'node:path';
import { randomUUID } from 'node:crypto';
import sharp from 'sharp';
import { PrismaService } from '../../database/prisma.service.js';
import { CreateTicketDto } from './dto/create-ticket.dto.js';
import { UpdateTicketStatusDto } from './dto/update-ticket-status.dto.js';
import {
  Prisma,
  TicketHistoryAction,
  TicketPriority,
  TicketStatus,
} from '../../generated/prisma/client.js';
import { GetTicketsQueryDto } from './dto/get-tickets-query.dto.js';
import type { AuthenticatedUser } from '../auth/types/authenticated-user.type.js';
import { UserRoles } from '../../common/constants/role.constants.js';
import { TicketActionDto } from './dto/ticket-action-dto.js';
import { GetActionHistoryQueryDto } from './dto/get-action-history-query.dto.js';
import type { Express } from 'express';
import 'multer';

const MAX_FILES = 5;
const MAX_FILE_BYTES = 5 * 1024 * 1024;
const MAX_INPUT_TOTAL = 25 * 1024 * 1024;
const MAX_PIXELS = 40_000_000;
const DEFAULT_STORAGE_BYTES = 20 * 1024 * 1024 * 1024;
const SAFE_MIME_TYPES = new Set(['image/jpeg', 'image/png', 'image/webp']);

function ticketStorageDirectory() {
  return process.env.TICKET_STORAGE_DIR || join(process.cwd(), 'storage', 'tickets');
}

function ticketStorageQuotaBytes() {
  const configured = Number(process.env.TICKET_STORAGE_QUOTA_BYTES ?? DEFAULT_STORAGE_BYTES);
  return Number.isSafeInteger(configured) && configured > 0 ? configured : DEFAULT_STORAGE_BYTES;
}

type ProcessedImage = { buffer: Buffer; fileName: string; fileSize: number };
let activeImageJobs = 0;
const imageJobQueue: Array<() => void> = [];

async function withImageSlot<T>(operation: () => Promise<T>): Promise<T> {
  if (activeImageJobs >= 2) await new Promise<void>((resolve) => imageJobQueue.push(resolve));
  activeImageJobs += 1;
  try { return await operation(); }
  finally {
    activeImageJobs -= 1;
    imageJobQueue.shift()?.();
  }
}

@Injectable()
export class TicketsService {
  constructor(private prisma: PrismaService) {}

  private quotaQueue: Promise<void> = Promise.resolve();

  // --- Paginated Get All Tickets ---
  async findAllTickets(query: GetTicketsQueryDto, user: AuthenticatedUser) {
    const page = query.page ?? 1;
    const limit = query.limit ?? 10;
    const skip = (page - 1) * limit;

    const where: Prisma.TicketWhereInput = {};

    // Access control based on role
    switch (user.role) {
      case UserRoles.STAFF:
        // Staff can only view tickets they submitted
        where.requestedBy = user.userId;
        break;

      case UserRoles.SUPERVISOR:
      case UserRoles.DEPARTMENT_MANAGER:
      case UserRoles.CEO:
      case UserRoles.ADMIN:
        // Higher roles can view all tickets
        break;

      default:
        throw new ForbiddenException(
          'You do not have permission to view tickets',
        );
    }

    // Open tab: only Submitted or Pending tickets
    const openStatuses = [TicketStatus.SUBMITTED, TicketStatus.PENDING];

    where.status = query.status
      ? {
          in: openStatuses.filter((status) => status === query.status),
        }
      : {
          in: openStatuses,
        };

    // Filter by priority
    if (query.priority) where.priority = query.priority;

    // Filter by category
    if (query.categoryId) where.categoryId = query.categoryId;

    // Filter by estimate amount
    if (query.estimateMin !== undefined || query.estimateMax !== undefined)
      where.estimateAmount = {
        ...(query.estimateMin !== undefined && {
          gte: query.estimateMin,
        }),
        ...(query.estimateMax !== undefined && {
          lte: query.estimateMax,
        }),
      };

    // Search
    if (query.search?.trim()) {
      const search = query.search.trim();

      where.OR = [
        {
          ticketNumber: {
            contains: search,
          },
        },
        {
          description: {
            contains: search,
          },
        },
        {
          requester: {
            is: {
              name: {
                contains: search,
              },
            },
          },
        },
        {
          category: {
            is: {
              name: {
                contains: search,
              },
            },
          },
        },
      ];
    }

    const [tickets, total] = await Promise.all([
      this.prisma.ticket.findMany({
        where,
        skip,
        take: limit,
        include: {
          category: true,
          requester: {
            select: {
              id: true,
              name: true,
            },
          },
          payment: true,
          attachments: { orderBy: { id: 'asc' } },
        },
        orderBy: {
          createdAt: 'desc',
        },
      }),

      this.prisma.ticket.count({ where }),
    ]);

    return {
      data: tickets.map((ticket) => this.publicTicket(ticket)),
      meta: {
        total,
        page,
        limit,
        totalPages: Math.ceil(total / limit),
      },
    };
  }

  // --- Create new ticket ---
  async createTicket(dto: CreateTicketDto, files: Express.Multer.File[] = []) {
    if (files.length > MAX_FILES) throw new BadRequestException('A maximum of 5 images is allowed');
    if (files.some((file) => file.size > MAX_FILE_BYTES)) throw new PayloadTooLargeException('Each image must be 5 MB or smaller');
    if (files.reduce((sum, file) => sum + file.size, 0) > MAX_INPUT_TOTAL) throw new PayloadTooLargeException('Combined image payload must be 25 MB or smaller');
    const processed = await this.processImages(files);
    const writtenFiles: string[] = [];
    const storageDirectory = ticketStorageDirectory();
    try {
      const result = await this.withStorageQuota(async () => {
        await mkdir(storageDirectory, { recursive: true, mode: 0o700 });
        const privateRoot = resolve(storageDirectory);
        const publicUploads = resolve(process.cwd(), 'uploads');
        if (privateRoot === publicUploads || privateRoot.startsWith(`${publicUploads}${sep}`)) {
          throw new Error('TICKET_STORAGE_DIR must be outside the public uploads directory');
        }
        await chmod(storageDirectory, 0o700);
        await this.cleanupOrphanFiles();
        const existing = await this.storageSize();
        const needed = processed.reduce((sum, image) => sum + image.fileSize, 0);
        if (processed.length > 0 && existing + needed > ticketStorageQuotaBytes()) {
          throw new HttpException('Ticket image storage is full. Contact an administrator.', 507);
        }
        for (const image of processed) {
          await writeFile(join(storageDirectory, image.fileName), image.buffer, { flag: 'wx', mode: 0o600 });
          writtenFiles.push(join(storageDirectory, image.fileName));
        }
        return this.prisma.$transaction(async (tx) => {
      const year = new Date().getFullYear();
      const prefix = `TICK-${year}-`;

      // Find existing ticket numbers for the current year
      const existingTickets = await tx.ticket.findMany({
        where: {
          ticketNumber: {
            startsWith: prefix,
          },
        },
        select: {
          ticketNumber: true,
        },
      });

      // Find the highest existing sequence number
      const highestSequence = existingTickets.reduce((highest, ticket) => {
        const match = ticket.ticketNumber.match(/^TICK-\d{4}-(\d+)$/);

        if (!match) return highest;

        return Math.max(highest, Number(match[1]));
      }, 0);

      const nextSequence = highestSequence + 1;
      const ticketNumber = `${prefix}${String(nextSequence).padStart(3, '0')}`;

      // Create ticket
      const ticket = await tx.ticket.create({
        data: {
          ticketNumber,
          categoryId: Number(dto.categoryId),
          description: dto.description,
          estimateAmount: dto.estimateAmount,
          priority: dto.priority || TicketPriority.NORMAL,
          status: TicketStatus.PENDING,
          deadline: new Date(dto.deadline),
          requestedBy: dto.requestedBy,
          attachments: files.length ? {
            create: processed.map((image) => ({
              fileName: image.fileName,
              filePath: image.fileName,
              mimeType: 'image/webp',
              fileSize: image.fileSize,
            })),
          } : undefined,
        },
        include: {
          attachments: { orderBy: { id: 'asc' } },
          category: true,
          requester: { select: { id: true, name: true } },
        },
      });

      // Record initial submission in status history
      await tx.ticketStatusHistory.create({
        data: {
          ticketId: ticket.id,
          action: TicketHistoryAction.SUBMITTED,
          actionBy: dto.requestedBy,
          comment: 'Ticket initially submitted.',
        },
      });

      return {
        message: 'Ticket created successfully',
        ticket: this.publicTicket(ticket),
      };
      });
      });
      return result;
    } catch (error) {
      await Promise.all(writtenFiles.map((path) => unlink(path).catch(() => undefined)));
      throw error;
    }
  }

  async getAttachment(attachmentId: number, user: AuthenticatedUser) {
    const attachment = await this.prisma.ticketAttachment.findUnique({
      where: { id: attachmentId },
      include: { ticket: { select: { id: true, requestedBy: true } } },
    });
    if (!attachment) throw new NotFoundException('Attachment not found');
    const privilegedRoles: string[] = [UserRoles.SUPERVISOR, UserRoles.DEPARTMENT_MANAGER, UserRoles.CEO, UserRoles.ADMIN];
    const privileged = privilegedRoles.includes(user.role);
    if (!privileged && (user.role !== UserRoles.STAFF || attachment.ticket.requestedBy !== user.userId)) {
      throw new NotFoundException('Attachment not found');
    }
    if (!attachment.fileName || !/^[0-9a-f-]{36}\.webp$/i.test(attachment.fileName)) throw new NotFoundException('Attachment not found');
    const path = join(ticketStorageDirectory(), attachment.fileName);
    const info = await stat(path).catch(() => null);
    if (!info?.isFile()) throw new NotFoundException('Attachment not found');
    return { path, fileName: attachment.fileName, size: info.size };
  }

  private publicTicket<T extends { attachments?: Array<{ id: number; ticketId: number; fileName: string; mimeType: string | null; fileSize: number | null; createdAt: Date }> }>(ticket: T) {
    return {
      ...ticket,
      attachments: (ticket.attachments ?? []).map(({ id, ticketId, mimeType, fileSize, createdAt }) => ({
        id, ticketId, fileName: `ticket-${ticketId}-${id}.webp`, mimeType, fileSize, createdAt,
        url: `/ticket/attachments/${id}`,
      })),
    };
  }

  private async processImages(files: Express.Multer.File[]): Promise<ProcessedImage[]> {
    const results: ProcessedImage[] = [];
    for (let start = 0; start < files.length; start += 2) {
      const pair = await Promise.all(files.slice(start, start + 2).map((file) => withImageSlot(async () => {
        if (!file.buffer?.length || file.size !== file.buffer.length) throw new BadRequestException('Invalid image upload');
        const metadata = await sharp(file.buffer, { limitInputPixels: MAX_PIXELS, failOn: 'error' }).metadata().catch(() => null);
        if (!metadata || !metadata.format || !SAFE_MIME_TYPES.has(file.mimetype) ||
          (file.mimetype === 'image/jpeg' && metadata.format !== 'jpeg') ||
          (file.mimetype === 'image/png' && metadata.format !== 'png') ||
          (file.mimetype === 'image/webp' && metadata.format !== 'webp')) {
          throw new UnsupportedMediaTypeException('Only valid JPEG, PNG, and WebP images are supported');
        }
        if (!metadata.width || !metadata.height || metadata.width * metadata.height > MAX_PIXELS) {
          throw new BadRequestException('Image exceeds the 40 megapixel limit');
        }
        const buffer = await sharp(file.buffer, { limitInputPixels: MAX_PIXELS, failOn: 'error' })
          .rotate().resize({ width: 2560, height: 2560, fit: 'inside', withoutEnlargement: true })
          .webp({ quality: 85 }).toBuffer().catch(() => { throw new BadRequestException('Image could not be processed'); });
        if (buffer.length > MAX_FILE_BYTES) throw new PayloadTooLargeException('Processed image exceeds 5 MB');
        return { buffer, fileName: `${randomUUID()}.webp`, fileSize: buffer.length };
      })));
      results.push(...pair);
    }
    return results;
  }

  private async storageSize() {
    const directory = ticketStorageDirectory();
    const names = await readdir(directory).catch(() => []);
    let total = 0;
    for (const name of names) {
      if (!/^[0-9a-f-]{36}\.webp$/i.test(name)) continue;
      const info = await stat(join(directory, name)).catch(() => null);
      if (info?.isFile()) total += info.size;
    }
    return total;
  }

  private async cleanupOrphanFiles() {
    const references = await this.prisma.ticketAttachment.findMany({ select: { fileName: true } });
    const referenced = new Set(references.map((attachment) => attachment.fileName));
    const staleBefore = Date.now() - 24 * 60 * 60 * 1000;
    const directory = ticketStorageDirectory();
    const names = await readdir(directory).catch(() => []);
    for (const name of names) {
      if (!/^[0-9a-f-]{36}\.webp$/i.test(name) || referenced.has(name)) continue;
      const path = join(directory, name);
      const info = await stat(path).catch(() => null);
      if (info?.isFile() && info.mtimeMs < staleBefore) {
        await unlink(path).catch(() => undefined);
      }
    }
  }

  private async withStorageQuota<T>(operation: () => Promise<T>): Promise<T> {
    const previous = this.quotaQueue;
    let release!: () => void;
    this.quotaQueue = new Promise<void>((resolve) => { release = resolve; });
    await previous;
    try { return await operation(); } finally { release(); }
  }

  // --- Update ticket Status ---
  async updateStatus(id: number, _dto: UpdateTicketStatusDto) {
    // TODO: Implement status update / pop-up action logic
    return { message: `Update status shell stub for ticket ${id}` };
  }

  // --- Find all Category ---
  async findAllCategory() {
    return this.prisma.ticketCategory.findMany({
      where: { isActive: true },
      orderBy: { name: 'asc' },
    });
  }

  // --- Approve status ---
  async approveTicket(
    ticketId: number,
    dto: TicketActionDto,
    user: AuthenticatedUser,
  ) {
    return this.prisma.$transaction(async (tx) => {
      const ticket = await tx.ticket.findUnique({
        where: { id: ticketId },
      });

      if (!ticket) throw new NotFoundException('Ticket not found');

      if (ticket.status !== TicketStatus.PENDING)
        throw new ConflictException('Only pending tickets can be approved');

      const updated = await tx.ticket.updateMany({
        where: {
          id: ticketId,
          status: TicketStatus.PENDING,
        },
        data: {
          status: TicketStatus.APPROVED,
        },
      });

      if (updated.count === 0)
        throw new ConflictException(
          'Ticket status has changed. Please refresh and try again.',
        );

      await tx.ticketStatusHistory.create({
        data: {
          ticketId,
          action: TicketHistoryAction.APPROVED,
          actionBy: user.userId,
          comment: dto.comment?.trim() || null,
        },
      });

      return tx.ticket.findUnique({
        where: { id: ticketId },
      });
    });
  }

  // --- Reject status ---
  async rejectTicket(
    ticketId: number,
    dto: TicketActionDto,
    user: AuthenticatedUser,
  ) {
    // Comment is required when rejecting
    const comment = dto.comment?.trim();

    if (!comment)
      throw new BadRequestException(
        'A comment is required when rejecting a ticket',
      );

    return this.prisma.$transaction(async (tx) => {
      const ticket = await tx.ticket.findUnique({
        where: { id: ticketId },
      });

      if (!ticket) throw new NotFoundException('Ticket not found');

      if (ticket.status !== TicketStatus.PENDING)
        throw new ConflictException('Only pending tickets can be rejected');

      const updated = await tx.ticket.updateMany({
        where: {
          id: ticketId,
          status: TicketStatus.PENDING,
        },
        data: {
          status: TicketStatus.REJECTED,
        },
      });

      if (updated.count === 0)
        throw new ConflictException(
          'Ticket status has changed. Please refresh and try again.',
        );

      await tx.ticketStatusHistory.create({
        data: {
          ticketId,
          action: TicketHistoryAction.REJECTED,
          actionBy: user.userId,
          comment,
        },
      });

      return tx.ticket.findUnique({
        where: { id: ticketId },
      });
    });
  }

  // --- Mark ticket as Pending / On Hold ---
  async pendingTicket(
    ticketId: number,
    dto: TicketActionDto,
    user: AuthenticatedUser,
  ) {
    // Comment is required when marking pending
    const comment = dto.comment?.trim();

    if (!comment)
      throw new BadRequestException(
        'A comment is required when marking a ticket as pending',
      );

    return this.prisma.$transaction(async (tx) => {
      const ticket = await tx.ticket.findUnique({
        where: { id: ticketId },
      });

      if (!ticket) throw new NotFoundException('Ticket not found');

      if (ticket.status !== TicketStatus.PENDING)
        throw new ConflictException(
          'Only pending tickets can be marked as pending',
        );

      // Only create history; ticket status does NOT change
      await tx.ticketStatusHistory.create({
        data: {
          ticketId,
          action: TicketHistoryAction.PENDING,
          actionBy: user.userId,
          comment,
        },
      });

      return tx.ticket.findUnique({
        where: { id: ticketId },
      });
    });
  }

  async getTicketMetrics(user: AuthenticatedUser) {
    const where: Prisma.TicketWhereInput = {};

    // Staff can only see metrics for their own tickets
    switch (user.role) {
      case UserRoles.STAFF:
        where.requestedBy = user.userId;
        break;

      // These roles can see all tickets
      case UserRoles.SUPERVISOR:
      case UserRoles.DEPARTMENT_MANAGER:
      case UserRoles.CEO:
      case UserRoles.ADMIN:
        break;

      default:
        throw new ForbiddenException(
          'You do not have permission to view ticket metrics',
        );
    }

    const [total, pending, approved, rejected] = await Promise.all([
      this.prisma.ticket.count({
        where,
      }),

      this.prisma.ticket.count({
        where: {
          ...where,
          status: TicketStatus.PENDING,
        },
      }),

      this.prisma.ticket.count({
        where: {
          ...where,
          status: TicketStatus.APPROVED,
        },
      }),

      this.prisma.ticket.count({
        where: {
          ...where,
          status: TicketStatus.REJECTED,
        },
      }),
    ]);

    return {
      total,
      pending,
      approved,
      rejected,
    };
  }

  async getActionHistory(
    query: GetActionHistoryQueryDto,
    user: AuthenticatedUser,
  ) {
    const page = query.page ?? 1;
    const limit = query.limit ?? 10;
    const skip = (page - 1) * limit;

    // Action history excludes SUBMITTED records
    const actionStatuses = [
      TicketHistoryAction.PENDING,
      TicketHistoryAction.APPROVED,
      TicketHistoryAction.REJECTED,
    ];

    const where: Prisma.TicketStatusHistoryWhereInput = {
      action: query.action
        ? {
            in: actionStatuses.filter((action) => action === query.action),
          }
        : {
            in: actionStatuses,
          },
    };

    // Access control
    switch (user.role) {
      case UserRoles.STAFF:
        where.ticket = {
          requestedBy: user.userId,
        };
        break;

      case UserRoles.SUPERVISOR:
      case UserRoles.DEPARTMENT_MANAGER:
      case UserRoles.CEO:
      case UserRoles.ADMIN:
        // Higher roles can view all action history
        break;

      default:
        throw new ForbiddenException(
          'You do not have permission to view action history',
        );
    }

    const search = query.search?.trim();
    if (search) {
      const matchingActors = await this.prisma.user.findMany({
        where: { name: { contains: search } },
        select: { id: true },
      });

      where.OR = [
        { actionBy: { in: matchingActors.map((actor) => actor.id) } },
        { ticket: { is: { ticketNumber: { contains: search } } } },
        { ticket: { is: { description: { contains: search } } } },
        { ticket: { is: { requester: { is: { name: { contains: search } } } } } },
        { ticket: { is: { category: { is: { name: { contains: search } } } } } },
      ];
    }

    const [history, total] = await Promise.all([
      this.prisma.ticketStatusHistory.findMany({
        where,
        skip,
        take: limit,
        orderBy: {
          createdAt: 'desc',
        },
        include: {
          ticket: {
            include: {
              category: true,
              requester: {
                select: {
                  id: true,
                  name: true,
                },
              },
            },
          },
        },
      }),

      this.prisma.ticketStatusHistory.count({ where }),
    ]);

    const actorIds = [...new Set(history.map((record) => record.actionBy))];
    const actors = actorIds.length
      ? await this.prisma.user.findMany({
          where: { id: { in: actorIds } },
          select: { id: true, name: true },
        })
      : [];
    const actorNames = new Map(actors.map((actor) => [actor.id, actor.name]));

    return {
      data: history.map((record) => ({
        ...record,
        actionByName: actorNames.get(record.actionBy) ?? null,
      })),
      meta: {
        total,
        page,
        limit,
        totalPages: Math.ceil(total / limit),
      },
    };
  }
}
