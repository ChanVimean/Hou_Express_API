import { AutomationPermissions } from '../../common/constants/permission.constants.js';
import {
  BadRequestException,
  Injectable,
  NotFoundException,
  PayloadTooLargeException,
  ServiceUnavailableException,
  UnsupportedMediaTypeException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { createHmac, timingSafeEqual } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { PrismaService } from '../../database/prisma.service.js';
import type { Prisma } from '../../generated/prisma/client.js';
import {
  ImageStorageService,
  MAX_IMAGE_BYTES,
  type AttachmentType,
  type UploadedImageFile,
} from '../messages/image-storage.service.js';
import { isAutomationDeliveryUrl, publicHttpsUrl } from './automation-draft.js';
import {
  automationMediaFormat,
  automationMediaIdPattern,
  automationMediaTypes,
} from './automation-media-format.js';
import { withAutomationPage } from './automation-page-access.js';
import { normalizeAutomationAudio } from './automation-audio-normalizer.js';

const linkLifetimeSeconds = 900;
type MediaDatabase = Pick<Prisma.TransactionClient, 'automationMedia'>;
type MediaGraph = {
  nodes: Array<{
    type: string;
    data?: { mediaId?: unknown; mediaType?: unknown; url?: unknown };
  }>;
};

function uploadedNodes(graph: Prisma.InputJsonValue) {
  return (graph as MediaGraph).nodes.flatMap((node) => {
    const data = node.data;
    if (
      node.type === 'media' &&
      typeof data?.url === 'string' &&
      isAutomationDeliveryUrl(data.url)
    )
      throw new BadRequestException(
        'Save an uploaded mediaId instead of its temporary delivery URL',
      );
    if (node.type !== 'media' || data?.mediaId === undefined) return [];
    if (
      typeof data.mediaId !== 'string' ||
      !automationMediaIdPattern.test(data.mediaId) ||
      !automationMediaTypes.some((type) => type === data.mediaType) ||
      data.url !== undefined
    )
      throw new BadRequestException(
        'Invalid uploaded automation media reference',
      );
    return [{ data, id: data.mediaId, type: data.mediaType }];
  });
}

export function addsAutomationMedia(
  graph: Prisma.InputJsonValue,
  previous: Prisma.InputJsonValue,
) {
  const known = new Set(uploadedNodes(previous).map(({ id }) => id));
  return uploadedNodes(graph).some(({ id }) => !known.has(id));
}

export async function assertAutomationMedia(
  db: MediaDatabase,
  graph: Prisma.InputJsonValue,
  pageId: string | null,
  previous?: Prisma.InputJsonValue,
) {
  const refs = uploadedNodes(graph);
  if (!refs.length) return;
  const retained =
    pageId === null && previous
      ? new Set(uploadedNodes(previous).map(({ id }) => id))
      : new Set<string>();
  const rows = await db.automationMedia.findMany({
    where: { id: { in: [...new Set(refs.map(({ id }) => id))] } },
    select: { id: true, pageId: true, mediaType: true },
  });
  const allowed = new Map(
    rows
      .filter((row) => (pageId ? row.pageId === pageId : retained.has(row.id)))
      .map((row) => [row.id, row.mediaType]),
  );
  if (refs.some(({ id, type }) => allowed.get(id) !== type))
    throw new BadRequestException(
      'Uploaded media is unavailable for this Page or node type',
    );
}

// The caller has authorized the target Page and locked the source template.
export async function copyAutomationMedia(
  db: MediaDatabase,
  graph: Prisma.InputJsonValue,
  pageId: string,
): Promise<Prisma.InputJsonValue> {
  const copiedGraph = structuredClone(graph);
  const refs = uploadedNodes(copiedGraph);
  const copies = new Map<string, { id: string; mediaType: string }>();
  for (const { id, data, type } of refs) {
    let copy = copies.get(id);
    if (!copy) {
      const media = await db.automationMedia.findUnique({ where: { id } });
      if (!media || media.mediaType !== type)
        throw new BadRequestException('Template media is unavailable');
      const { storageId, mediaType, mimeType, name, size } = media;
      copy = await db.automationMedia.create({
        data: { pageId, storageId, mediaType, mimeType, name, size },
        select: { id: true, mediaType: true },
      });
      copies.set(id, copy);
    }
    if (copy.mediaType !== type)
      throw new BadRequestException('Template media type does not match');
    data.mediaId = copy.id;
  }
  return copiedGraph;
}

export function automationMediaPreviewUrl(id: string) {
  return `/automation/media/${id}`;
}

@Injectable()
export class AutomationMediaService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly storage: ImageStorageService,
    private readonly config: ConfigService,
  ) {}

  async upload(
    pageId: string,
    userId: string,
    mediaType: unknown,
    file?: UploadedImageFile,
  ) {
    const type = automationMediaTypes.find((entry) => entry === mediaType);
    if (!file?.buffer.length || !type)
      throw new BadRequestException(
        'A file and supported mediaType are required',
      );
    if (file.buffer.length > MAX_IMAGE_BYTES)
      throw new PayloadTooLargeException('Media exceeds 10 MB');
    const signer = this.signer();
    // Conversion can take longer than the Page transaction timeout. Check
    // access first, then check it again when persisting the normalized asset.
    if (type === 'audio')
      await withAutomationPage(
        this.prisma,
        pageId,
        userId,
        AutomationPermissions.update,
        'read',
        async () => undefined,
      );
    const normalized =
      type === 'audio'
        ? await normalizeAutomationAudio(file.buffer, file.mimetype)
        : null;
    const bytes = normalized?.buffer ?? file.buffer;
    const format = normalized ?? automationMediaFormat(bytes, type);
    const mime = file.mimetype.split(';')[0].trim().toLowerCase();
    if (
      !format ||
      (type !== 'audio' &&
        mime !== format.mimeType &&
        !(format.mimeType === 'audio/mp4' && mime === 'audio/x-m4a') &&
        mime !== 'application/octet-stream')
    )
      throw new UnsupportedMediaTypeException(
        'Unsupported or mismatched Messenger media',
      );
    const stem =
      file.originalname
        .split(/[\\/]/)
        .at(-1)
        ?.replace(/\.[^.]+$/, '')
        .replace(/[^\p{L}\p{N} _-]/gu, '_')
        .trim()
        .slice(0, 120) || 'media';
    const name = `${stem}.${format.extension}`;
    return withAutomationPage(
      this.prisma,
      pageId,
      userId,
      AutomationPermissions.update,
      'read',
      async (tx) => {
        const page = await tx.facebookPage.findUniqueOrThrow({
          where: { id: pageId },
          select: { id: true },
        });
        const [stored] = await this.storage.storeAll(
          [
            {
              originalname: name,
              mimetype: format.mimeType,
              size: bytes.length,
              buffer: bytes,
            },
          ],
          type,
        );
        const media = await tx.automationMedia.create({
          data: {
            pageId: page.id,
            storageId: stored.id,
            mediaType: type,
            mimeType: stored.mimeType,
            name,
            size: stored.size,
          },
        });
        return {
          mediaId: media.id,
          mediaType: type,
          mimeType: media.mimeType,
          name,
          size: media.size,
          ...(normalized
            ? { durationSeconds: normalized.durationSeconds }
            : {}),
          previewUrl: automationMediaPreviewUrl(media.id),
          ...signer.link(media.id),
        };
      },
    );
  }

  async preview(id: string, userId: string) {
    const media = await this.find(id);
    if (!media.pageId)
      throw new NotFoundException('Automation media not found');
    await withAutomationPage(
      this.prisma, media.pageId, userId, AutomationPermissions.view, 'read',
      async () => undefined,
    );
    return this.open(media);
  }

  async deliver(id: string, expires: unknown, signature: unknown) {
    if (
      !automationMediaIdPattern.test(id) ||
      typeof expires !== 'string' ||
      !/^\d{10,11}$/.test(expires) ||
      typeof signature !== 'string' ||
      !/^[a-f0-9]{64}$/.test(signature)
    )
      throw new NotFoundException('Automation media not found');
    const now = Math.floor(Date.now() / 1000);
    if (Number(expires) <= now || Number(expires) > now + linkLifetimeSeconds)
      throw new NotFoundException('Automation media not found');
    const signed = this.signer().signature(id, Number(expires));
    if (
      !timingSafeEqual(
        Buffer.from(signature, 'hex'),
        Buffer.from(signed, 'hex'),
      )
    )
      throw new NotFoundException('Automation media not found');
    return this.open(await this.find(id));
  }

  async deliveryUrl(pageId: string, id: string, mediaType: unknown) {
    const media = await this.find(id);
    if (media.pageId !== pageId || media.mediaType !== mediaType)
      throw new NotFoundException('Automation media not found');
    // Confirm storage is reachable before attempting a Send API request.
    const file = await this.open(media);
    file.stream.destroy();
    return this.signer().link(id).deliveryUrl;
  }

  async attachmentForMeta(pageId: string, id: string, mediaType: unknown) {
    const media = await this.find(id);
    if (media.pageId !== pageId || media.mediaType !== mediaType)
      throw new NotFoundException('Automation media not found');
    const file = await this.open(media);
    file.stream.destroy();
    const buffer = await readFile(file.path);
    if (
      buffer.length !== media.size ||
      automationMediaFormat(buffer, media.mediaType as AttachmentType)
        ?.mimeType !== media.mimeType
    )
      throw new NotFoundException('Automation media not found');
    return { buffer, mimeType: media.mimeType, fileName: media.name };
  }

  private async find(id: string) {
    const media = automationMediaIdPattern.test(id)
      ? await this.prisma.automationMedia.findUnique({ where: { id } })
      : null;
    if (!media) throw new NotFoundException('Automation media not found');
    return media;
  }

  private async open(media: {
    storageId: string;
    mimeType: string;
    name: string;
    size: number;
  }) {
    const file = await this.storage.open(
      media.storageId,
      media.mimeType,
      media.name,
    );
    if (!file || file.size !== media.size) {
      file?.stream.destroy();
      throw new NotFoundException('Automation media not found');
    }
    return file;
  }

  private signer() {
    const origin = this.config.get<string>('AUTOMATION_MEDIA_PUBLIC_ORIGIN');
    const secret = Buffer.from(
      this.config.get<string>('FACEBOOK_TOKEN_ENCRYPTION_KEY') ?? '',
      'base64',
    );
    if (
      !publicHttpsUrl(origin) ||
      secret.length !== 32 ||
      new URL(origin).href !== new URL(origin).origin + '/'
    )
      throw new ServiceUnavailableException(
        'Automation media delivery is not configured',
      );
    const signature = (id: string, expires: number) =>
      createHmac('sha256', secret)
        .update(`automation-media-delivery:v1:${id}:${expires}`)
        .digest('hex');
    return {
      signature,
      link(id: string) {
        const expires = Math.floor(Date.now() / 1000) + linkLifetimeSeconds;
        const url = new URL(
          `${automationMediaPreviewUrl(id)}/delivery`,
          origin,
        );
        url.searchParams.set('expires', String(expires));
        url.searchParams.set('signature', signature(id, expires));
        return {
          deliveryUrl: url.href,
          deliveryUrlExpiresAt: new Date(expires * 1000).toISOString(),
        };
      },
    };
  }
}
