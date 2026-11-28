import { ConflictException, Injectable, NotFoundException } from '@nestjs/common';
import { Prisma } from '../../generated/prisma/client.js';
import { PrismaService } from '../../database/prisma.service.js';
import { MessagesService } from './messages.service.js';
import { ImageStorageService, UploadedImageFile } from './image-storage.service.js';
import { UploadOperationService } from './upload-operation.service.js';
import { readFile } from 'node:fs/promises';

@Injectable()
export class MediaUploadsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly messages: MessagesService,
    private readonly storage: ImageStorageService,
    private readonly operations: UploadOperationService,
  ) {}

  async create(conversationId: string, files: UploadedImageFile[], type: 'image' | 'file' | 'video' | 'audio', agentId: string, uploadId: string, clientMessageId?: string) {
    const { conversation } = await this.messages.getAuthorizedConversation(conversationId, agentId);
    const operation = this.operations.register(uploadId, agentId, conversation.id, conversation.pageId);
    const expiresAt = new Date(Date.now() + 30 * 60_000);
    const upload = await this.prisma.mediaUpload.create({ data: { uploadId, clientMessageId, conversationId, agentId, status: 'UPLOADING', expiresAt } });
    try {
      this.operations.beginStage(uploadId, 'UPLOADING');
      const stored = await this.storage.storeAll(files, type, operation.controller.signal, uploadId);
      if (operation.controller.signal.aborted) throw new ConflictException('Upload was cancelled');
      await this.prisma.temporaryAttachment.createMany({ data: stored.map((file) => ({ mediaUploadId: upload.id, storageKey: file.fileName, originalName: file.originalName, mimeType: file.mimeType, size: file.size, type: file.type })) });
      const ready = await this.prisma.mediaUpload.update({ where: { id: upload.id }, data: { status: 'READY' }, include: { attachments: true } });
      return { uploadId, status: 'READY', attachments: ready.attachments.map((file) => ({ id: file.id, type: file.type, name: file.originalName, mimeType: file.mimeType, size: file.size, storageKey: file.storageKey })) };
    } catch (error) {
      await this.prisma.mediaUpload.update({ where: { id: upload.id }, data: { status: operation.controller.signal.aborted ? 'CANCELLED' : 'FAILED' } }).catch(() => undefined);
      throw error;
    }
  }

  async cancel(conversationId: string, uploadId: string, agentId: string) {
    await this.messages.getAuthorizedConversation(conversationId, agentId, { allowClosed: true });
    const upload = await this.prisma.mediaUpload.findUnique({ where: { uploadId } });
    if (!upload || upload.conversationId !== conversationId || upload.agentId !== agentId) throw new NotFoundException('Upload not found');
    const result = this.operations.cancel(uploadId, agentId, conversationId);
    if (upload.status === 'READY') {
      await this.prisma.mediaUpload.update({ where: { id: upload.id, status: 'READY' }, data: { status: 'CANCELLED', cancellationRequestedAt: new Date() } });
    } else if (upload.status === 'UPLOADING' || upload.status === 'SENDING') {
      await this.prisma.mediaUpload.updateMany({ where: { id: upload.id, status: upload.status }, data: { status: 'CANCEL_REQUESTED', cancellationRequestedAt: new Date() } });
    }
    return result;
  }

  async status(conversationId: string, uploadId: string, agentId: string) {
    await this.messages.getAuthorizedConversation(conversationId, agentId, { allowClosed: true });
    const upload = await this.prisma.mediaUpload.findUnique({ where: { uploadId }, include: { attachments: true } });
    if (!upload || upload.conversationId !== conversationId || upload.agentId !== agentId) throw new NotFoundException('Upload not found');
    return { uploadId, status: upload.status, final: ['CANCELLED', 'SENT', 'PARTIAL_SUCCESS', 'UNCERTAIN', 'FAILED', 'EXPIRED'].includes(upload.status), attachments: upload.attachments };
  }

  async deliver(conversationId: string, uploadId: string, clientMessageId: string | undefined, caption: string | undefined, agentId: string) {
    await this.messages.getAuthorizedConversation(conversationId, agentId);
    const upload = await this.prisma.mediaUpload.findUnique({ where: { uploadId }, include: { attachments: true } });
    if (!upload || upload.conversationId !== conversationId || upload.agentId !== agentId) throw new NotFoundException('Upload not found');
    if (upload.status === 'SENT' || upload.status === 'PARTIAL_SUCCESS' || upload.status === 'UNCERTAIN') return upload.result;
    if (upload.status !== 'READY') throw new ConflictException(`Upload is not deliverable: ${upload.status}`);
    const claimed = await this.prisma.mediaUpload.updateMany({ where: { id: upload.id, status: 'READY', expiresAt: { gt: new Date() }, cancellationRequestedAt: null }, data: { status: 'SENDING' } });
    if (claimed.count !== 1) throw new ConflictException('Upload was already claimed or cancelled');
    try {
      const files = await Promise.all(upload.attachments.map(async (file) => ({ originalname: file.originalName, mimetype: file.mimeType, size: file.size, buffer: await readFile(storagePath(file.storageKey)) })));
      const result = await this.messages.sendAttachments(conversationId, files, { type: upload.attachments[0]?.type as 'image' | 'file' | 'video' | 'audio', text: caption }, agentId);
      await this.prisma.mediaUpload.update({ where: { id: upload.id }, data: { status: 'SENT', result: result as unknown as Prisma.InputJsonValue } });
      return { uploadId, clientMessageId, ...result };
    } catch (error) {
      await this.prisma.mediaUpload.update({ where: { id: upload.id }, data: { status: 'UNCERTAIN', result: { error: error instanceof Error ? error.message : 'Delivery failed' } } }).catch(() => undefined);
      throw error;
    }
  }
}

function storagePath(storageKey: string) {
  if (storageKey.includes('..') || /[\\/]/.test(storageKey)) throw new ConflictException('Invalid storage key');
  return `${process.cwd()}\\storage\\inbox\\${storageKey}`;
}
