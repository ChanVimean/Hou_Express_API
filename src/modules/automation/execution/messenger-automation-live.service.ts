import {
  HttpException,
  Injectable,
  Logger,
  OnModuleDestroy,
  OnModuleInit,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { PrismaService } from '../../../database/prisma.service.js';
import { Prisma } from '../../../generated/prisma/client.js';
import { ChatGateway } from '../../chat/chat.gateway.js';
import { FacebookSendService } from '../../facebook/messaging/facebook-send.service.js';
import { AutomationMediaService } from '../automation-media.service.js';
import { isAutomationDeliveryUrl } from '../automation-draft.js';
import {
  AutomationExecutionService,
  type AutomationScope,
  type AutomationDeliveryAdapter,
  type DeliveryResult,
} from './automation-execution.service.js';

type Delivery = Parameters<AutomationDeliveryAdapter['deliver']>[0];
export type MessengerAutomationPageScope = AutomationScope & {
  metaPageId: string;
};

@Injectable()
export class MessengerAutomationScope {
  constructor(
    private readonly config: ConfigService,
    private readonly prisma: PrismaService,
    private readonly facebook?: FacebookSendService,
  ) {}

  get configured() {
    return this.config.get<string>('MESSENGER_AUTOMATION_ENABLED') === 'true';
  }

  get testMode() {
    return this.config.get<string>('MESSENGER_AUTOMATION_TEST_MODE') === 'true';
  }

  get testPageId() {
    return (
      this.config.get<string>('MESSENGER_AUTOMATION_TEST_PAGE_ID')?.trim() ?? ''
    );
  }

  get testConversationIds() {
    return [
      ...new Set(
        (
          this.config.get<string>(
            'MESSENGER_AUTOMATION_TEST_CONVERSATION_IDS',
          ) ?? ''
        )
          .split(',')
          .map((id) => id.trim())
          .filter(Boolean),
      ),
    ];
  }

  async resolve(
    db: Prisma.TransactionClient = this.prisma,
  ): Promise<MessengerAutomationPageScope[]> {
    if (!this.configured) return [];
    if (this.testMode && (!this.testPageId || !this.testConversationIds.length))
      return [];
    const pages = await db.facebookPage.findMany({
      where: {
        isActive: true,
        connectionStatus: 'APPROVED',
        pageAccessTokenEncrypted: { not: null },
        ...(this.testMode ? { metaPageId: this.testPageId } : {}),
      },
      select: {
        id: true,
        metaPageId: true,
        automationSettings: { select: { enabled: true, pausedAt: true } },
      },
    });
    return pages
      .filter(
        (page) =>
          page.automationSettings?.enabled && !page.automationSettings.pausedAt,
      )
      .map((page) => ({
        pageId: page.id,
        metaPageId: page.metaPageId,
        ...(this.testMode ? { conversationIds: this.testConversationIds } : {}),
      }));
  }

  allows(page: { metaPageId: string }, conversationId: string) {
    return this.skipReason(page, conversationId) === null;
  }

  skipReason(page: { metaPageId: string }, conversationId: string) {
    if (!this.configured) return 'GLOBAL_AUTOMATION_DISABLED';
    if (this.testMode && (!this.testPageId || !this.testConversationIds.length))
      return 'TEST_SCOPE_INCOMPLETE';
    if (this.testMode && page.metaPageId !== this.testPageId)
      return 'TEST_PAGE_EXCLUDED';
    if (this.testMode && !this.testConversationIds.includes(conversationId))
      return 'TEST_CONVERSATION_EXCLUDED';
    return null;
  }

  async readinessThreadOwner(metaPageId: string, customerPsid: string) {
    try {
      return {
        status: (await this.facebook?.ownsMessengerThread(
          metaPageId,
          customerPsid,
        ))
          ? ('MAIN_APP' as const)
          : ('OTHER_APP' as const),
      };
    } catch {
      return { status: 'UNKNOWN' as const };
    }
  }
}

function object(value: unknown): Record<string, unknown> {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
}

export function messengerAutomationMessage(payload: Prisma.InputJsonValue) {
  const { type, text, prompt, mediaType, url, options } = object(payload);
  if (
    type === 'text' &&
    typeof text === 'string' &&
    text.trim() &&
    [...text].length <= 2000
  )
    return { text };
  if (
    type === 'media' &&
    typeof mediaType === 'string' &&
    ['image', 'video', 'audio', 'file'].includes(mediaType) &&
    typeof url === 'string'
  ) {
    return { attachment: { type: mediaType, payload: { url } } };
  }
  if (
    (type !== 'quick-replies' && type !== 'buttons') ||
    typeof prompt !== 'string' ||
    !prompt.trim() ||
    [...prompt].length > (type === 'buttons' ? 640 : 2000) ||
    !Array.isArray(options) ||
    options.length < 1 ||
    options.length > (type === 'buttons' ? 3 : 13)
  )
    return null;
  const choices = options.map(object);
  if (
    choices.some(
      ({ label, payload: action }) =>
        typeof label !== 'string' ||
        !label.trim() ||
        [...label].length > 20 ||
        typeof action !== 'string' ||
        !action ||
        action.length > 1000,
    )
  )
    return null;
  if (type === 'quick-replies') {
    return {
      text: prompt,
      quick_replies: choices.map((choice) => ({
        content_type: 'text',
        title: choice.label,
        payload: choice.payload,
      })),
    };
  }
  return {
    attachment: {
      type: 'template',
      payload: {
        template_type: 'button',
        text: prompt,
        buttons: choices.map((choice) => ({
          type: 'postback',
          title: choice.label,
          payload: choice.payload,
        })),
      },
    },
  };
}

@Injectable()
export class MessengerAutomationDelivery implements AutomationDeliveryAdapter {
  constructor(
    private readonly prisma: PrismaService,
    private readonly scope: MessengerAutomationScope,
    private readonly facebook: FacebookSendService,
    private readonly chat: ChatGateway,
    private readonly media?: AutomationMediaService,
  ) {}

  private async target(pageId: string, conversationId: string) {
    if (!this.scope.configured) return null;
    const page = await this.prisma.facebookPage.findFirst({
      where: {
        id: pageId,
        isActive: true,
        connectionStatus: 'APPROVED',
        pageAccessTokenEncrypted: { not: null },
        automationSettings: { is: { enabled: true, pausedAt: null } },
      },
      select: { id: true, metaPageId: true },
    });
    if (!page) return null;
    const row = await this.prisma.conversation.findFirst({
      where: {
        id: conversationId,
        pageId,
        status: 'OPEN',
        page: { isActive: true, connectionStatus: 'APPROVED' },
      },
      select: {
        customerPsid: true,
        page: { select: { metaPageId: true } },
      },
    });
    return row && this.scope.allows(row.page, conversationId) ? row : null;
  }

  async ownsThread(pageId: string, conversationId: string) {
    const target = await this.target(pageId, conversationId);
    return target
      ? this.facebook
          .ownsMessengerThread(target.page.metaPageId, target.customerPsid)
          .catch(() => false)
      : false;
  }

  async deliver(input: Delivery): Promise<DeliveryResult> {
    const target = await this.target(input.pageId, input.conversationId);
    const payload = object(input.payload);
    let message: object | null = messengerAutomationMessage(input.payload);
    if (!target || !input.dispatch) {
      return { kind: 'not_sent_permanent', code: 'AUTOMATION_SEND_INELIGIBLE' };
    }
    if (
      payload.type === 'media' &&
      payload.mediaType === 'audio' &&
      typeof payload.mediaId === 'string'
    ) {
      if (!this.media)
        return {
          kind: 'not_sent_permanent',
          code: 'AUTOMATION_MEDIA_UNAVAILABLE',
        };
      let audio: Awaited<
        ReturnType<AutomationMediaService['attachmentForMeta']>
      >;
      try {
        audio = await this.media.attachmentForMeta(
          input.pageId,
          payload.mediaId,
          'audio',
        );
      } catch {
        return {
          kind: 'not_sent_permanent',
          code: 'AUTOMATION_MEDIA_UNAVAILABLE',
        };
      }
      try {
        // Uploading an attachment does not send it to the customer. The
        // conversation lock in dispatch still fences the actual Send API call.
        const uploaded = await this.facebook.uploadAttachment({
          pageMetaId: target.page.metaPageId,
          messaging: { messaging_type: 'RESPONSE' },
          buffer: audio.buffer,
          mimeType: audio.mimeType,
          fileName: audio.fileName,
          type: 'audio',
        });
        message = {
          attachment: {
            type: 'audio',
            payload: { attachment_id: uploaded.attachment_id },
          },
        };
      } catch (error) {
        return error instanceof HttpException &&
          error.getStatus() >= 400 &&
          error.getStatus() < 500 &&
          error.getStatus() !== 429
          ? {
              kind: 'not_sent_permanent',
              code: 'FACEBOOK_AUDIO_UPLOAD_REJECTED',
            }
          : {
              kind: 'not_sent_retryable',
              code: 'FACEBOOK_AUDIO_UPLOAD_FAILED',
            };
      }
    } else if (
      payload.type === 'media' &&
      typeof payload.mediaId === 'string'
    ) {
      try {
        const url = await this.media?.deliveryUrl(
          input.pageId,
          payload.mediaId,
          payload.mediaType,
        );
        message = url
          ? messengerAutomationMessage({
              type: 'media',
              mediaType: String(payload.mediaType),
              url,
            })
          : null;
      } catch {
        return {
          kind: 'not_sent_permanent',
          code: 'AUTOMATION_MEDIA_UNAVAILABLE',
        };
      }
    } else if (
      payload.type === 'media' &&
      typeof payload.url === 'string' &&
      isAutomationDeliveryUrl(payload.url)
    ) {
      return {
        kind: 'not_sent_permanent',
        code: 'AUTOMATION_MEDIA_REFERENCE_REQUIRED',
      };
    }
    if (!message) {
      return { kind: 'not_sent_permanent', code: 'AUTOMATION_SEND_INELIGIBLE' };
    }
    const result = await this.facebook.sendAutomationMessage({
      pageMetaId: target.page.metaPageId,
      customerPsid: target.customerPsid,
      message,
      dispatch: input.dispatch,
    });
    switch (result.kind) {
      case 'sent':
        return { kind: 'sent', providerMessageId: result.messageId };
      case 'blocked':
        return {
          kind: 'not_sent_permanent',
          code: 'AUTOMATION_HANDOVER_OR_POLICY_CHANGED',
        };
      case 'retryable':
        return { kind: 'not_sent_retryable', code: 'FACEBOOK_RATE_LIMITED' };
      case 'rejected':
        return {
          kind: 'not_sent_permanent',
          code: 'FACEBOOK_AUTOMATION_REJECTED',
        };
      case 'unknown':
        return { kind: 'unknown', code: 'FACEBOOK_UNCONFIRMED_SEND' };
    }
  }

  async recordSent(
    tx: Prisma.TransactionClient,
    input: Delivery,
    providerMessageId: string,
  ) {
    const page = await tx.facebookPage.findUniqueOrThrow({
      where: { id: input.pageId },
      select: { metaPageId: true },
    });
    const payload = object(input.payload);
    const uploaded =
      payload.type === 'media' && typeof payload.mediaId === 'string'
        ? await tx.automationMedia.findFirstOrThrow({
            where: { id: payload.mediaId, pageId: input.pageId },
            select: { id: true, name: true, mimeType: true, size: true },
          })
        : null;
    const sentAt = new Date();
    const text =
      typeof payload.text === 'string'
        ? payload.text
        : typeof payload.prompt === 'string'
          ? payload.prompt
          : null;
    const attachments =
      payload.type === 'media'
        ? [
            {
              id: providerMessageId,
              type: String(payload.mediaType),
              payload: uploaded
                ? {
                    url: `/api/v1/attachments/${providerMessageId}/download`,
                    automationMediaId: uploaded.id,
                    name: uploaded.name,
                    mimeType: uploaded.mimeType,
                    size: uploaded.size,
                  }
                : { url: String(payload.url) },
            },
          ]
        : Prisma.DbNull;
    const message = await tx.message.create({
      data: {
        conversationId: input.conversationId,
        metaMessageId: providerMessageId,
        senderType: 'AGENT',
        senderId: page.metaPageId,
        text,
        attachments,
        sentAt,
      },
    });
    await tx.conversation.updateMany({
      where: {
        id: input.conversationId,
        pageId: input.pageId,
        OR: [{ lastMessageAt: null }, { lastMessageAt: { lte: sentAt } }],
      },
      data: {
        lastMessageAt: sentAt,
        lastMessage: text ?? `[${String(payload.mediaType)}]`,
      },
    });
    return message.id;
  }

  async notifySent(input: {
    pageId: string;
    conversationId: string;
    messageId: string;
  }) {
    await this.chat.emitNewMessage(input);
    await this.chat.emitConversationUpdated({
      ...input,
      reason: 'COMMUNICATION',
    });
  }
}

@Injectable()
export class MessengerAutomationWorker
  implements OnModuleInit, OnModuleDestroy
{
  private readonly logger = new Logger(MessengerAutomationWorker.name);
  private timer?: ReturnType<typeof setInterval>;
  private pending?: Promise<void>;

  constructor(
    private readonly scope: MessengerAutomationScope,
    private readonly engine: AutomationExecutionService,
  ) {}

  onModuleInit() {
    this.logger.log({
      event: 'messenger.automation.worker.startup',
      enabled: this.scope.configured,
      testMode: this.scope.testMode,
    });
    if (!this.scope.configured) return;
    this.timer = setInterval(() => {
      if (this.pending) return;
      this.pending = this.tick()
        .catch(() =>
          this.logger.warn('Messenger automation worker tick failed'),
        )
        .finally(() => {
          this.pending = undefined;
        });
    }, 1000);
    this.timer.unref();
  }

  async onModuleDestroy() {
    clearInterval(this.timer);
    await this.pending;
  }

  private async tick() {
    const scopes = await this.scope.resolve();
    if (!scopes.length) return;
    for (const scope of scopes) {
      await this.engine.recoverExpiredLeases(new Date(), scope);
      await this.engine.expireIdleSessions(scope);
      await this.engine.runNext(scope);
    }
  }
}
