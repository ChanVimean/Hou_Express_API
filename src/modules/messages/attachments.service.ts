import {
  GoneException,
  Injectable,
  NotFoundException,
  UnsupportedMediaTypeException,
  Optional,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Prisma } from '../../generated/prisma/client.js';
import { PrismaService } from '../../database/prisma.service.js';
import { MessagesService } from './messages.service.js';
import { Readable } from 'node:stream';
import { createReadStream } from 'node:fs';
import { AttachmentType, ImageStorageService } from './image-storage.service.js';
import { fetchTrustedFacebookMedia } from './trusted-facebook-media.js';
import { FacebookPageCredentialService } from '../facebook/pages/facebook-page-credential.service.js';

const IMAGE_TYPES = new Set(['image/jpeg', 'image/png', 'image/gif', 'image/webp']);
const VIDEO_TYPES = new Set(['video/mp4']);
const AUDIO_TYPES = new Set(['audio/mpeg', 'audio/mp4', 'audio/wav', 'audio/webm', 'audio/ogg', 'audio/aac', 'audio/x-m4a']);

@Injectable()
export class AttachmentsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly messages: MessagesService,
    private readonly imageStorage: ImageStorageService,
    @Optional() private readonly pageCredentials?: FacebookPageCredentialService,
    @Optional() private readonly config?: ConfigService,
  ) {}

  async download(attachmentId: string, agentId: string, range?: string) {
    const message = await this.prisma.message.findFirst({
      where: {
        attachments: {
          array_contains: [{ id: attachmentId }],
        },
      },
      select: {
        id: true,
        metaMessageId: true,
        conversationId: true,
        attachments: true,
        conversation: { select: { pageId: true, page: { select: { metaPageId: true } } } },
      },
    });

    if (!message || !Array.isArray(message.attachments)) {
      throw new NotFoundException('Attachment not found');
    }

    const attachmentValue = message.attachments.find(
      (candidate) =>
        this.isStoredAttachment(candidate) && candidate.id === attachmentId,
    );
    const attachment =
      attachmentValue && this.isStoredAttachment(attachmentValue)
        ? attachmentValue
        : undefined;
    if (!attachment) throw new NotFoundException('Attachment not found');
    const url = this.getAttachmentUrl(attachment);
    if (!url) {
      throw new NotFoundException('Attachment URL is unavailable');
    }

    await this.messages.getAuthorizedConversation(
      message.conversationId,
      agentId,
      { allowClosed: true, access: 'view' },
    );

    const mimeType = this.getAttachmentMimeType(attachment);
    const name = this.getAttachmentName(attachment);
    const type = this.attachmentType(attachment);

    if (url === `/api/v1/attachments/${attachmentId}/download`) {
      const metadata = attachment.payload;
      const mediaId = metadata && typeof metadata === 'object' && !Array.isArray(metadata)
        ? metadata.automationMediaId : undefined;
      const media = typeof mediaId === 'string'
        ? await this.prisma.automationMedia.findFirst({
            where: { id: mediaId, pageId: message.conversation.pageId },
            select: { storageId: true },
          })
        : undefined;
      if (media === null) throw new GoneException('Attachment file is no longer available');
      const local = mimeType
        ? await this.imageStorage.open(media?.storageId ?? attachmentId, mimeType, name)
        : null;
      if (!local) throw new GoneException('Attachment file is no longer available');
      return this.streamLocal(local, name, range);
    }

    let remote;
    try {
      remote = await fetchTrustedFacebookMedia(url);
    } catch (error) {
      const recoveredUrl = await this.recoverMessageAttachmentUrl(
        message.metaMessageId,
        message.conversation?.page?.metaPageId,
        type,
      );
      if (!recoveredUrl || recoveredUrl === url) throw error;
      remote = await fetchTrustedFacebookMedia(recoveredUrl);
    }
    if (!this.isAllowedRemoteType(type, remote.contentType)) {
      throw new UnsupportedMediaTypeException('Attachment is not a supported media type');
    }
    const stored = await this.imageStorage.persistFromBytes(remote.buffer, type, name, attachmentId);
    await this.rememberStoredAttachment(message.id, message.attachments, attachmentId, stored);
    const local = await this.imageStorage.open(stored.id, stored.mimeType, stored.originalName);
    if (!local) {
      return this.streamBuffer(remote.buffer, stored.mimeType, stored.originalName, range);
    }
    return this.streamLocal(local, stored.originalName, range);
  }

  private async recoverMessageAttachmentUrl(
    metaMessageId: string,
    metaPageId: string | undefined,
    type: AttachmentType,
  ) {
    try {
      if (!metaPageId) return undefined;
      const accessToken = this.pageCredentials
        ? await this.pageCredentials.resolve(metaPageId)
        : this.config?.get<string>('META_PAGE_ACCESS_TOKEN');
      const version = this.config?.get<string>('FACEBOOK_GRAPH_VERSION') ?? 'v26.0';
      if (!accessToken) return undefined;
      const response = await fetch(
        `https://graph.facebook.com/${encodeURIComponent(version)}/${encodeURIComponent(metaMessageId)}?fields=attachments`,
        { headers: { Authorization: `Bearer ${accessToken}` }, signal: AbortSignal.timeout(10_000) },
      );
      if (!response.ok) return undefined;
      const body = await response.json() as {
        attachments?: { data?: Array<{ type?: string; payload?: { url?: string } }> };
      };
      const candidate = body.attachments?.data?.find((item) =>
        typeof item.payload?.url === 'string' && this.matchesAttachmentType(item.type, type),
      );
      return candidate?.payload?.url;
    } catch {
      return undefined;
    }
  }

  private matchesAttachmentType(value: string | undefined, type: AttachmentType) {
    if (!value) return true;
    const normalized = value.toLowerCase();
    return type === 'audio'
      ? normalized === 'audio' || normalized === 'voice'
      : normalized === type;
  }

  private async rememberStoredAttachment(
    messageId: string,
    attachments: Prisma.JsonValue[],
    attachmentId: string,
    stored: { url: string; originalName: string; mimeType: string; size: number },
  ) {
    const next = attachments.map((candidate) => {
      if (!this.isStoredAttachment(candidate) || candidate.id !== attachmentId) return candidate;
      const payload = candidate.payload && typeof candidate.payload === 'object' && !Array.isArray(candidate.payload)
        ? candidate.payload
        : {};
      return {
        ...candidate,
        payload: {
          ...payload,
          url: stored.url,
          name: stored.originalName,
          mimeType: stored.mimeType,
          size: stored.size,
        },
      };
    });
    await this.prisma.message.update({
      where: { id: messageId },
      data: { attachments: next },
    });
  }

  private streamLocal(
    local: { stream: Readable; path: string; fileName: string; mimeType: string; size: number },
    name: string | undefined,
    range?: string,
  ) {
    const rangeResult = this.parseRange(range, local.size);
    if (range && !rangeResult) {
      return {
        stream: Readable.from([]),
        contentType: local.mimeType,
        fileName: this.safeDownloadName(name, local.fileName),
        contentLength: 0,
        statusCode: 416,
        contentRange: `bytes */${local.size}`,
      };
    }
    const start = rangeResult?.start ?? 0;
    const end = rangeResult?.end ?? local.size - 1;
    return {
      stream: rangeResult ? createReadStream(local.path, { start, end }) : local.stream,
      contentType: local.mimeType,
      fileName: this.safeDownloadName(name, local.fileName),
      contentLength: end - start + 1,
      statusCode: rangeResult ? 206 : 200,
      contentRange: rangeResult ? `bytes ${start}-${end}/${local.size}` : undefined,
    };
  }

  private streamBuffer(buffer: Buffer, mimeType: string, fileName: string, range?: string) {
    const rangeResult = this.parseRange(range, buffer.length);
    if (range && !rangeResult) {
      return {
        stream: Readable.from([]),
        contentType: mimeType,
        fileName,
        contentLength: 0,
        statusCode: 416,
        contentRange: `bytes */${buffer.length}`,
      };
    }
    const start = rangeResult?.start ?? 0;
    const end = rangeResult?.end ?? buffer.length - 1;
    return {
      stream: Readable.from(buffer.subarray(start, end + 1)),
      contentType: mimeType,
      fileName,
      contentLength: end - start + 1,
      statusCode: rangeResult ? 206 : 200,
      contentRange: rangeResult ? `bytes ${start}-${end}/${buffer.length}` : undefined,
    };
  }

  private isStoredAttachment(value: Prisma.JsonValue): value is Prisma.JsonObject {
    return (
      !!value &&
      typeof value === 'object' &&
      !Array.isArray(value) &&
      typeof value.id === 'string'
    );
  }

  private getAttachmentUrl(attachment: Prisma.JsonObject): string | undefined {
    const payload = attachment.payload;
    if (!payload || typeof payload !== 'object' || Array.isArray(payload)) {
      return undefined;
    }
    return typeof payload.url === 'string' ? payload.url : undefined;
  }

  private getAttachmentMimeType(attachment: Prisma.JsonObject): string | undefined {
    const payload = attachment.payload;
    if (!payload || typeof payload !== 'object' || Array.isArray(payload)) return undefined;
    return typeof payload.mimeType === 'string' ? payload.mimeType : undefined;
  }

  private getAttachmentName(attachment: Prisma.JsonObject): string | undefined {
    const payload = attachment.payload;
    if (!payload || typeof payload !== 'object' || Array.isArray(payload)) return undefined;
    return typeof payload.name === 'string' ? payload.name : undefined;
  }

  private attachmentType(attachment: Prisma.JsonObject): AttachmentType {
    const type = typeof attachment.type === 'string' ? attachment.type : 'file';
    if (type === 'image' || type === 'video' || type === 'audio' || type === 'file') return type;
    return 'file';
  }

  private isAllowedRemoteType(type: AttachmentType, contentType: string) {
    if (!contentType) return true;
    if (type === 'image') return IMAGE_TYPES.has(contentType);
    if (type === 'video') return VIDEO_TYPES.has(contentType);
    if (type === 'audio') return AUDIO_TYPES.has(contentType);
    return true;
  }

  private safeDownloadName(originalName: string | undefined, fallback: string) {
    if (!originalName) return fallback;
    const name = originalName.replace(/[\\/\r\n\0]/g, '_').replace(/[^a-zA-Z0-9._ ()-]/g, '_').trim();
    return name || fallback;
  }

  private parseRange(value: string | undefined, size: number) {
    if (!value) return undefined;
    const match = /^bytes=(\d*)-(\d*)$/.exec(value);
    if (!match || (!match[1] && !match[2])) return null;
    let start = match[1] ? Number(match[1]) : Math.max(0, size - Number(match[2]));
    let end = match[2] ? Number(match[2]) : size - 1;
    if (!Number.isInteger(start) || !Number.isInteger(end) || start < 0 || end < start || start >= size) return null;
    end = Math.min(end, size - 1);
    return { start, end };
  }
}
