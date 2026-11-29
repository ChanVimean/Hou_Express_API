import {
  BadGatewayException,
  GatewayTimeoutException,
  GoneException,
  Injectable,
  NotFoundException,
  PayloadTooLargeException,
  UnsupportedMediaTypeException,
} from '@nestjs/common';
import { Prisma } from '../../generated/prisma/client.js';
import { PrismaService } from '../../database/prisma.service.js';
import { MessagesService } from './messages.service.js';
import { Readable, Transform } from 'node:stream';
import { createReadStream } from 'node:fs';
import { ImageStorageService } from './image-storage.service.js';

const MAX_ATTACHMENT_BYTES = 10 * 1024 * 1024;
const MAX_REDIRECTS = 3;
const IMAGE_TYPES = new Set([
  'image/jpeg',
  'image/png',
  'image/gif',
  'image/webp',
]);

@Injectable()
export class AttachmentsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly messages: MessagesService,
    private readonly imageStorage: ImageStorageService,
  ) {}

  async download(attachmentId: string, agentId: string, range?: string) {
    const message = await this.prisma.message.findFirst({
      where: {
        attachments: {
          array_contains: [{ id: attachmentId }],
        },
      },
      select: { conversationId: true, attachments: true },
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
      { allowClosed: true },
    );

    if (url === `/api/v1/attachments/${attachmentId}/download`) {
      const mimeType = this.getAttachmentMimeType(attachment);
      const name = this.getAttachmentName(attachment);
      const local = mimeType
        ? await this.imageStorage.open(attachmentId, mimeType, name)
        : null;
      if (!local) throw new GoneException('Attachment file is no longer available');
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

    const response = await this.fetchTrustedImage(url);
    const contentType = response.headers.get('content-type')?.split(';')[0].toLowerCase();
    if (!contentType || !IMAGE_TYPES.has(contentType)) {
      throw new UnsupportedMediaTypeException('Attachment is not a supported image');
    }

    const contentLength = Number(response.headers.get('content-length'));
    if (Number.isFinite(contentLength) && contentLength > MAX_ATTACHMENT_BYTES) {
      throw new PayloadTooLargeException('Attachment exceeds the 10 MB limit');
    }
    if (!response.body) {
      throw new BadGatewayException('Attachment provider returned an empty response');
    }

    return {
      stream: Readable.fromWeb(response.body as never).pipe(
        this.createSizeLimitStream(),
      ),
      contentType,
      fileName: `attachment-${attachmentId}.${this.extensionFor(contentType)}`,
      contentLength: Number.isFinite(contentLength) ? contentLength : undefined,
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

  private async fetchTrustedImage(initialUrl: string): Promise<Response> {
    let url = this.parseTrustedUrl(initialUrl);

    for (let redirectCount = 0; redirectCount <= MAX_REDIRECTS; redirectCount++) {
      let response: Response;
      try {
        response = await fetch(url, {
          method: 'GET',
          redirect: 'manual',
          signal: AbortSignal.timeout(10_000),
        });
      } catch (error) {
        if (error instanceof DOMException && error.name === 'TimeoutError') {
          throw new GatewayTimeoutException('Attachment provider request timed out');
        }
        throw new BadGatewayException('Unable to retrieve attachment');
      }

      if ([301, 302, 303, 307, 308].includes(response.status)) {
        const location = response.headers.get('location');
        if (!location) throw new BadGatewayException('Attachment redirect is invalid');
        if (redirectCount === MAX_REDIRECTS) {
          throw new BadGatewayException('Attachment redirect limit exceeded');
        }
        url = this.parseTrustedUrl(location, url);
        continue;
      }

      if ([401, 403, 404, 410].includes(response.status)) {
        throw new GoneException('Attachment URL has expired or is no longer available');
      }
      if (!response.ok) {
        throw new BadGatewayException('Attachment provider returned an error');
      }
      return response;
    }

    throw new BadGatewayException('Unable to retrieve attachment');
  }

  private parseTrustedUrl(value: string, base?: URL): URL {
    let url: URL;
    try {
      url = new URL(value, base);
    } catch {
      throw new BadGatewayException('Attachment URL is invalid');
    }
    const host = url.hostname.toLowerCase();
    const isFacebookCdn =
      host === 'lookaside.fbsbx.com' ||
      (host.startsWith('scontent') && host.endsWith('.fbcdn.net'));
    if (
      url.protocol !== 'https:' ||
      url.username ||
      url.password ||
      !isFacebookCdn
    ) {
      throw new BadGatewayException('Attachment provider is not trusted');
    }
    return url;
  }

  private createSizeLimitStream() {
    let bytes = 0;
    return new Transform({
      transform(chunk: Buffer, _encoding, callback) {
        bytes += chunk.length;
        if (bytes > MAX_ATTACHMENT_BYTES) {
          callback(new PayloadTooLargeException('Attachment exceeds the 10 MB limit'));
          return;
        }
        callback(null, chunk);
      },
    });
  }

  private extensionFor(contentType: string) {
    return { 'image/jpeg': 'jpg', 'image/png': 'png', 'image/gif': 'gif', 'image/webp': 'webp' }[contentType];
  }
}
