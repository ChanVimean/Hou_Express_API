import {
  BadRequestException,
  BadGatewayException,
  ConflictException,
  ForbiddenException,
  Injectable,
  InternalServerErrorException,
  Logger,
  NotFoundException,
  ServiceUnavailableException,
  GatewayTimeoutException,
} from '@nestjs/common';
import { PrismaService } from '../../database/prisma.service.js';
import { FacebookProfileService } from '../facebook/profile/facebook-profile.service.js';
import {
  canAccessPage,
  isPageChatEnabled,
  pageAccessSelect,
} from '../facebook/pages/facebook-page-access.js';
import { IncomingMessage } from './types/incoming-message.type.js';
import { Prisma } from '../../generated/prisma/client.js';
import { ChatGateway } from '../chat/chat.gateway.js';
import {
  FacebookRequestAbortedError,
  FacebookSendService,
} from '../facebook/messaging/facebook-send.service.js';
import { MessagingPolicyService } from '../facebook/messaging/messaging-policy.service.js';
import { SendMessageDto } from './dto/send-message.dto.js';
import { createHash, randomUUID } from 'node:crypto';
import {
  AutomationExecutionService,
  type IntakeResult,
} from '../automation/execution/automation-execution.service.js';
import { MessengerAutomationScope } from '../automation/execution/messenger-automation-live.service.js';
import {
  ImageStorageService,
  StoredImage,
  UploadedImageFile,
} from './image-storage.service.js';
import { SendAttachmentsDto } from './dto/send-attachments.dto.js';
import { UploadOperationService } from './upload-operation.service.js';
import { uploadDiagnostic } from './upload-diagnostic.js';
import { prepareAudioForFacebookUpload } from './audio-facebook-prepare.js';
import { agentCanReplyInInbox, INBOX_VIEW_PERMISSION } from './inbox-reply-permission.js';
import { fetchTrustedFacebookMedia } from './trusted-facebook-media.js';
import type { AttachmentType } from './image-storage.service.js';

class MessengerAutomationIntakeError extends Error {}

@Injectable()
export class MessagesService {
  private readonly logger = new Logger(MessagesService.name);
  constructor(
    private readonly prisma: PrismaService,
    private readonly chatGetway: ChatGateway,
    private readonly facebookProfile: FacebookProfileService,
    private readonly facebookSend: FacebookSendService,
    private readonly imageStorage: ImageStorageService,
    private readonly uploadOperations: UploadOperationService,
    private readonly messagingPolicy: MessagingPolicyService,
    private readonly automation?: AutomationExecutionService,
    private readonly automationScope?: MessengerAutomationScope,
  ) {}

  async getAuthorizedConversation(
    conversationId: string,
    agentId: string,
    options: { allowClosed?: boolean; db?: Prisma.TransactionClient; access?: 'view' | 'reply' } = {},
  ) {
    if (typeof agentId !== 'string' || !agentId.trim()) {
      throw new ForbiddenException('Active agent account is required');
    }
    const db = options.db ?? this.prisma;
    const agent = await db.user.findUnique({
      where: { id: agentId },
      select: {
        name: true,
        id: true,
        status: true,
        role: {
          select: {
            name: true,
            permissions: { select: { permission: { select: { slug: true } } } },
          },
        },
      },
    });

    if (!agent || agent.status !== 1) {
      throw new ForbiddenException('Active agent account is required');
    }

    const conversation = await db.conversation.findUnique({
      where: { id: conversationId },
      include: { page: true },
    });
    if (
      !conversation ||
      !canAccessPage({ id: agent.id, role: agent.role.name }, conversation.page)
    ) {
      throw new NotFoundException('Conversation not found');
    }
    const permissionSlugs = agent.role.permissions.map(
      ({ permission }) => permission.slug,
    );
    if (!permissionSlugs.includes(INBOX_VIEW_PERMISSION) ||
        (options.access !== 'view' && !agentCanReplyInInbox(permissionSlugs))) {
      throw new ForbiddenException('Insufficient Inbox permissions');
    }
    if (!options.allowClosed && conversation.status === 'CLOSED') {
      throw new ConflictException('Cannot reply to a closed conversation');
    }

    return { agent, conversation };
  }

  /**
   * Sends through Meta before opening the database transaction. If persistence
   * fails after Meta accepts the request, callers must not retry automatically:
   * the customer may already have received the message.
   */
  async sendMessage(
    conversationId: string,
    dto: SendMessageDto,
    agentId: string,
  ) {
    const text = dto.text.trim();
    if (!text) {
      throw new BadRequestException('Message text cannot be empty');
    }

    const { agent, conversation } = await this.getAuthorizedConversation(
      conversationId,
      agentId,
    );
    const messaging = await this.manualMessaging(conversation.id, agent.id);

    const facebookResult = await this.facebookSend.sendMessage({
      pageMetaId: conversation.page.metaPageId,
      customerPsid: conversation.customerPsid,
      text,
      messaging,
    });
    const sentAt = new Date();

    let savedMessage;
    try {
      savedMessage = await this.prisma.$transaction(async (tx) => {
        const message = await tx.message.create({
          data: {
            conversationId: conversation.id,
            metaMessageId: facebookResult.message_id,
            senderType: 'AGENT',
            senderId: conversation.page.metaPageId,
            agentId: agent.id,
            text,
            sentAt,
          },
          select: {
            id: true,
            conversationId: true,
            metaMessageId: true,
            senderType: true,
            senderId: true,
            agentId: true,
            text: true,
            attachments: true,
            sentAt: true,
            agent: { select: { id: true, name: true } },
          },
        });

        await tx.conversation.updateMany({
          where: {
            id: conversation.id,
            OR: [{ lastMessageAt: null }, { lastMessageAt: { lte: sentAt } }],
          },
          data: { lastMessage: text, lastMessageAt: sentAt },
        });
        return message;
      });
    } catch (error) {
      if (
        error instanceof Prisma.PrismaClientKnownRequestError &&
        error.code === 'P2002'
      ) {
        const existing = await this.prisma.message.findUnique({
          where: { metaMessageId: facebookResult.message_id },
          select: {
            id: true,
            conversationId: true,
            metaMessageId: true,
            senderType: true,
            senderId: true,
            agentId: true,
            text: true,
            attachments: true,
            sentAt: true,
            agent: { select: { id: true, name: true } },
          },
        });
        if (existing) return existing;
      }
      this.logger.error(
        'Facebook accepted an outgoing message, but it was not persisted',
        error instanceof Error ? error.stack : String(error),
      );
      throw new InternalServerErrorException(
        'Message was accepted by Facebook but could not be saved. Do not resend it automatically.',
      );
    }

    try {
      await this.chatGetway.emitNewMessage({
        pageId: conversation.pageId,
        conversationId: conversation.id,
        messageId: savedMessage.id,
      });
    } catch (error) {
      this.logger.error(
        'Outgoing message was saved, but realtime notification failed',
        error instanceof Error ? error.stack : String(error),
      );
    }

    return savedMessage;
  }

  async sendAttachments(
    conversationId: string,
    files: UploadedImageFile[],
    dto: SendAttachmentsDto,
    agentId: string,
    uploadId?: string,
  ) {
    const { agent, conversation } = await this.getAuthorizedConversation(
      conversationId,
      agentId,
    );
    const operation = uploadId
      ? this.uploadOperations.register(
          uploadId,
          agent.id,
          conversation.id,
          conversation.pageId,
        )
      : undefined;
    const operationId = operation?.uploadId;
    const signal = operation?.controller.signal;
    let uploadMessaging: Awaited<
      ReturnType<MessagesService['manualMessaging']>
    >;
    try {
      uploadMessaging = await this.manualMessaging(conversation.id, agent.id);
    } catch (error) {
      if (operationId) {
        this.uploadOperations.complete(
          operationId,
          signal?.aborted ? 'CANCELLED' : 'FAILED',
          {
            successful: 0,
            notAttempted: files.length,
            error: this.errorMessage(error),
          },
        );
      }
      throw error;
    }
    uploadDiagnostic(operationId, 'messages.start', {
      conversationId,
      fileCount: files.length,
      type: dto.type,
      aborted: signal?.aborted ?? false,
    });
    if (operationId) this.uploadOperations.beginStage(operationId, 'UPLOADING');

    let images: StoredImage[];
    try {
      images = await this.imageStorage.storeAll(
        files,
        dto.type,
        signal,
        operationId,
      );
      uploadDiagnostic(operationId, 'messages.storage.completed', {
        storedCount: images.length,
        aborted: signal?.aborted ?? false,
      });
    } catch (error) {
      uploadDiagnostic(operationId, 'messages.storage.failed', {
        aborted: signal?.aborted ?? false,
        error: this.errorMessage(error),
      });
      if (operationId) {
        this.uploadOperations.complete(
          operationId,
          signal?.aborted ? 'CANCELLED' : 'FAILED',
          {
            successful: 0,
            notAttempted: files.length,
            error: this.errorMessage(error),
          },
        );
      }
      throw error;
    }

    const uploads: Array<{ image: StoredImage; metaAttachmentId: string }> = [];
    try {
      for (const image of images) {
        uploadDiagnostic(operationId, 'messages.attachment_loop.before', {
          index: uploads.length,
          total: images.length,
          aborted: signal?.aborted ?? false,
        });
        if (operationId) this.uploadOperations.assertActive(operationId);
        uploadDiagnostic(operationId, 'messages.meta_attachment.started', {
          index: uploads.length,
          aborted: signal?.aborted ?? false,
        });
        const facebookAudio =
          dto.type === 'audio'
            ? await prepareAudioForFacebookUpload(
                image.buffer,
                image.mimeType,
                image.fileName,
                operationId,
              )
            : null;
        if (facebookAudio?.diagnostics) {
          uploadDiagnostic(operationId, 'messages.audio.before_meta_upload', {
            index: uploads.length,
            attachmentType: dto.type,
            facebookFileName: facebookAudio.fileName,
            ...facebookAudio.diagnostics,
          });
        }
        const uploaded = await this.facebookSend.uploadAttachment({
          pageMetaId: conversation.page.metaPageId,
          messaging: uploadMessaging,
          buffer: facebookAudio?.buffer ?? image.buffer,
          mimeType: facebookAudio?.mimeType ?? image.mimeType,
          fileName: facebookAudio?.fileName ?? image.fileName,
          type: dto.type,
          signal,
          uploadId: operationId,
        });
        uploads.push({ image, metaAttachmentId: uploaded.attachment_id });
        uploadDiagnostic(operationId, 'messages.meta_attachment.completed', {
          index: uploads.length - 1,
          attachmentType: dto.type,
          metaAttachmentIdPresent: Boolean(uploaded.attachment_id),
          aborted: signal?.aborted ?? false,
        });
        if (operationId) this.uploadOperations.assertActive(operationId);
      }
    } catch (error) {
      uploadDiagnostic(operationId, 'messages.attachment_loop.failed', {
        completed: uploads.length,
        aborted: signal?.aborted ?? false,
        error: this.errorMessage(error),
      });
      await this.imageStorage.removeAll(images);
      if (operationId) {
        this.uploadOperations.complete(
          operationId,
          signal?.aborted ? 'CANCELLED' : 'FAILED',
          {
            successful: 0,
            notAttempted: files.length,
            error: this.errorMessage(error),
          },
        );
      }
      throw error;
    }

    const savedMessages: Awaited<
      ReturnType<MessagesService['persistOutgoingMessage']>
    >[] = [];
    const preview =
      dto.type === 'file'
        ? images.length === 1
          ? images[0].originalName
          : `[${images.length} Files]`
        : dto.type === 'video'
          ? images.length === 1
            ? '[Video]'
            : `[${images.length} Videos]`
          : dto.type === 'audio'
            ? '[Audio]'
            : images.length === 1
              ? '[Image]'
              : `[${images.length} Images]`;

    if (dto.type === 'image' && uploads.length > 1) {
      let sent: { message_id: string };
      try {
        uploadDiagnostic(operationId, 'messages.meta_send.multiple.started', {
          attachmentCount: uploads.length,
          aborted: signal?.aborted ?? false,
        });
        if (operationId) this.uploadOperations.assertActive(operationId);
        if (operationId)
          this.uploadOperations.beginStage(operationId, 'SENDING');
        sent = await this.facebookSend.sendMultipleImages({
          pageMetaId: conversation.page.metaPageId,
          customerPsid: conversation.customerPsid,
          attachmentIds: uploads.map(
            ({ metaAttachmentId }) => metaAttachmentId,
          ),
          messaging: await this.manualMessaging(conversation.id, agent.id),
          signal,
          uploadId: operationId,
        });
        uploadDiagnostic(operationId, 'messages.meta_send.multiple.completed', {
          messageIdPresent: Boolean(sent.message_id),
          aborted: signal?.aborted ?? false,
        });
      } catch (error) {
        uploadDiagnostic(operationId, 'messages.meta_send.multiple.failed', {
          aborted: signal?.aborted ?? false,
          error: this.errorMessage(error),
        });
        const cancelledBeforeSend =
          signal?.aborted && !(error instanceof FacebookRequestAbortedError);
        const uncertain =
          !cancelledBeforeSend &&
          (this.isUncertainDelivery(error) ||
            error instanceof FacebookRequestAbortedError);
        if (!uncertain) await this.imageStorage.removeAll(images);
        if (operationId)
          this.uploadOperations.complete(
            operationId,
            uncertain
              ? 'UNCERTAIN'
              : cancelledBeforeSend
                ? 'CANCELLED'
                : 'FAILED',
            {
              successful: 0,
              uncertain: uncertain ? 1 : 0,
              notAttempted: 0,
              error: this.errorMessage(error),
            },
          );
        throw error;
      }
      let saved: Awaited<ReturnType<MessagesService['persistOutgoingMessage']>>;
      try {
        saved = await this.persistOutgoingMessage({
          conversation,
          agentId: agent.id,
          metaMessageId: sent.message_id,
          text: null,
          attachments: uploads.map(({ image }) => ({
            id: image.id,
            type: dto.type,
            payload: {
              url: image.url,
              name: image.originalName,
              mimeType: image.mimeType,
              size: image.size,
            },
          })),
          sentAt: new Date(),
          preview,
        });
      } catch (error) {
        if (operationId)
          this.uploadOperations.complete(operationId, 'UNCERTAIN', {
            successful: 1,
            notAttempted: 0,
            messageIds: [sent.message_id],
            error: this.errorMessage(error),
          });
        throw error;
      }
      savedMessages.push(saved);
      await this.emitOutgoingMessage(conversation, saved.id);
    } else
      for (let index = 0; index < uploads.length; index++) {
        const upload = uploads[index];
        uploadDiagnostic(operationId, 'messages.send_loop.iteration', {
          index,
          total: uploads.length,
          aborted: signal?.aborted ?? false,
        });
        let sent: { message_id: string };
        try {
          if (operationId) this.uploadOperations.assertActive(operationId);
          if (operationId)
            this.uploadOperations.beginStage(operationId, 'SENDING');
          uploadDiagnostic(operationId, 'messages.meta_send.single.started', {
            index,
            aborted: signal?.aborted ?? false,
          });
          sent = await this.facebookSend.sendAttachmentMessage({
            pageMetaId: conversation.page.metaPageId,
            customerPsid: conversation.customerPsid,
            attachmentId: upload.metaAttachmentId,
            type: dto.type,
            messaging: await this.manualMessaging(conversation.id, agent.id),
            signal,
            uploadId: operationId,
          });
          uploadDiagnostic(operationId, 'messages.meta_send.single.completed', {
            index,
            attachmentType: dto.type,
            metaAttachmentIdPresent: Boolean(upload.metaAttachmentId),
            messageIdPresent: Boolean(sent.message_id),
            aborted: signal?.aborted ?? false,
          });
        } catch (error) {
          uploadDiagnostic(operationId, 'messages.meta_send.single.failed', {
            index,
            aborted: signal?.aborted ?? false,
            error: this.errorMessage(error),
          });
          const cancelledBeforeSend =
            signal?.aborted && !(error instanceof FacebookRequestAbortedError);
          const uncertain =
            !cancelledBeforeSend &&
            (this.isUncertainDelivery(error) ||
              error instanceof FacebookRequestAbortedError);
          await this.imageStorage.removeAll(
            images.slice(uncertain ? index + 1 : index),
          );
          const finalStage = uncertain
            ? 'UNCERTAIN'
            : savedMessages.length
              ? 'PARTIAL_SUCCESS'
              : signal?.aborted
                ? 'CANCELLED'
                : 'FAILED';
          if (operationId)
            this.uploadOperations.complete(operationId, finalStage, {
              successful: savedMessages.length,
              uncertain: uncertain ? 1 : 0,
              notAttempted: uploads.length - index - (uncertain ? 1 : 0),
              messageIds: savedMessages.map((message) => message.metaMessageId),
              error: this.errorMessage(error),
            });
          if (!savedMessages.length && !signal?.aborted) throw error;
          return {
            status: finalStage,
            messages: savedMessages,
            delivery: {
              successful: savedMessages.length,
              failed: [
                {
                  index,
                  status: uncertain
                    ? 'UNCERTAIN'
                    : signal?.aborted
                      ? 'CANCELLED'
                      : 'FAILED',
                  message: uncertain
                    ? 'Delivery could not be confirmed; do not retry automatically'
                    : signal?.aborted
                      ? 'Upload was cancelled'
                      : 'Facebook rejected this attachment',
                },
              ],
              notAttempted: uploads.length - index - (uncertain ? 1 : 0),
            },
          };
        }

        const sentAt = new Date();
        let saved: Awaited<
          ReturnType<MessagesService['persistOutgoingMessage']>
        >;
        try {
          saved = await this.persistOutgoingMessage({
            conversation,
            agentId: agent.id,
            metaMessageId: sent.message_id,
            text: null,
            attachments: [
              {
                id: upload.image.id,
                type: dto.type,
                payload: {
                  url: upload.image.url,
                  name: upload.image.originalName,
                  mimeType: upload.image.mimeType,
                  size: upload.image.size,
                },
              },
            ],
            sentAt,
            preview,
          });
        } catch (error) {
          if (operationId)
            this.uploadOperations.complete(operationId, 'UNCERTAIN', {
              successful: savedMessages.length + 1,
              notAttempted: uploads.length - index - 1,
              messageIds: [
                ...savedMessages.map((message) => message.metaMessageId),
                sent.message_id,
              ],
              error: this.errorMessage(error),
            });
          throw error;
        }
        savedMessages.push(saved);
        await this.emitOutgoingMessage(conversation, saved.id);
      }

    if (dto.text) {
      let confirmedCaptionId: string | undefined;
      try {
        uploadDiagnostic(operationId, 'messages.caption.started', {
          aborted: signal?.aborted ?? false,
        });
        if (operationId) this.uploadOperations.assertActive(operationId);
        if (operationId)
          this.uploadOperations.beginStage(operationId, 'SENDING');
        const captionResult = await this.facebookSend.sendMessage({
          pageMetaId: conversation.page.metaPageId,
          customerPsid: conversation.customerPsid,
          text: dto.text,
          messaging: await this.manualMessaging(conversation.id, agent.id),
          signal,
          uploadId: operationId,
        });
        uploadDiagnostic(operationId, 'messages.caption.completed', {
          messageIdPresent: Boolean(captionResult.message_id),
          aborted: signal?.aborted ?? false,
        });
        confirmedCaptionId = captionResult.message_id;
        const caption = await this.persistOutgoingMessage({
          conversation,
          agentId: agent.id,
          metaMessageId: captionResult.message_id,
          text: dto.text,
          attachments: null,
          sentAt: new Date(),
          preview,
        });
        savedMessages.push(caption);
        await this.emitOutgoingMessage(conversation, caption.id);
      } catch (error) {
        const uncertain =
          Boolean(confirmedCaptionId) ||
          this.isUncertainDelivery(error) ||
          error instanceof FacebookRequestAbortedError;
        if (operationId)
          this.uploadOperations.complete(
            operationId,
            uncertain ? 'UNCERTAIN' : 'PARTIAL_SUCCESS',
            {
              successful: savedMessages.length,
              uncertain: uncertain ? 1 : 0,
              notAttempted: 0,
              messageIds: [
                ...savedMessages.map((message) => message.metaMessageId),
                ...(confirmedCaptionId ? [confirmedCaptionId] : []),
              ],
              error: this.errorMessage(error),
            },
          );
        return {
          status: uncertain
            ? ('UNCERTAIN' as const)
            : ('PARTIAL_SUCCESS' as const),
          messages: savedMessages,
          delivery: {
            successful: savedMessages.length,
            failed: [
              {
                part: 'caption',
                status: this.isUncertainDelivery(error)
                  ? 'UNCERTAIN'
                  : 'FAILED',
                message: 'Images were sent, but the caption was not confirmed',
              },
            ],
            notAttempted: 0,
          },
        };
      }
    }

    if (operationId)
      this.uploadOperations.complete(operationId, 'SENT', {
        successful: savedMessages.length,
        notAttempted: 0,
        messageIds: savedMessages.map((message) => message.metaMessageId),
      });
    return {
      status: 'SUCCESS' as const,
      messages: savedMessages,
      delivery: {
        successful: savedMessages.length,
        failed: [],
        notAttempted: 0,
      },
    };
  }

  private async persistOutgoingMessage(input: {
    conversation: Awaited<
      ReturnType<MessagesService['getAuthorizedConversation']>
    >['conversation'];
    agentId: string;
    metaMessageId: string;
    text: string | null;
    attachments: Prisma.InputJsonValue | null;
    sentAt: Date;
    preview: string;
  }) {
    try {
      return await this.prisma.$transaction(async (tx) => {
        const saved = await tx.message.create({
          data: {
            conversationId: input.conversation.id,
            metaMessageId: input.metaMessageId,
            senderType: 'AGENT',
            senderId: input.conversation.page.metaPageId,
            agentId: input.agentId,
            text: input.text,
            attachments: input.attachments ?? Prisma.DbNull,
            sentAt: input.sentAt,
          },
          select: {
            id: true,
            conversationId: true,
            metaMessageId: true,
            senderType: true,
            senderId: true,
            agentId: true,
            text: true,
            attachments: true,
            sentAt: true,
            agent: { select: { id: true, name: true } },
          },
        });
        await tx.conversation.updateMany({
          where: {
            id: input.conversation.id,
            OR: [
              { lastMessageAt: null },
              { lastMessageAt: { lte: input.sentAt } },
            ],
          },
          data: { lastMessage: input.preview, lastMessageAt: input.sentAt },
        });
        return saved;
      });
    } catch (error) {
      this.logger.error(
        'Facebook accepted outgoing media, but persistence failed',
        error instanceof Error ? error.stack : String(error),
      );
      throw new InternalServerErrorException(
        'Media was accepted by Facebook but could not be saved. Do not retry automatically.',
      );
    }
  }

  private async emitOutgoingMessage(
    conversation: { id: string; pageId: string },
    messageId: string,
  ) {
    try {
      await this.chatGetway.emitNewMessage({
        pageId: conversation.pageId,
        conversationId: conversation.id,
        messageId,
      });
    } catch (error) {
      this.logger.error(
        'Outgoing media was saved, but realtime notification failed',
        error instanceof Error ? error.stack : String(error),
      );
    }
  }

  async getConversationAutomation(conversationId: string, agentId: string) {
    const { conversation } = await this.getAuthorizedConversation(
      conversationId, agentId, { allowClosed: true, access: 'view' },
    );
    if (!this.automation) throw new ServiceUnavailableException('Automation is unavailable');
    return this.automation.conversationAutomationStatus(conversation.pageId, conversationId);
  }

  async setConversationAutomationPaused(conversationId: string, agentId: string, paused: boolean) {
    const { conversation } = await this.getAuthorizedConversation(conversationId, agentId);
    return this.changeAutomationPause(conversation.pageId, conversationId, paused);
  }

  private async changeAutomationPause(pageId: string, conversationId: string, paused: boolean) {
    if (!this.automation) throw new ServiceUnavailableException('Automation is unavailable');
    const result = await this.automation.setHumanHandover(pageId, conversationId, paused);
    if (result.changed) {
      try {
        await this.chatGetway.emitConversationUpdated({
          pageId,
          conversationId,
          reason: 'AUTOMATION_STATUS',
          automation: {
            paused: result.state.paused,
            pausedAt: result.state.pausedAt?.toISOString() ?? null,
          },
        });
      } catch {
        this.logger.warn('Conversation automation status realtime update failed');
      }
    }
    return result.state;
  }

  private async manualMessaging(conversationId: string, agentId: string) {
    const decision = await this.messagingPolicy.requireManualReply(
      conversationId,
      agentId,
    );
    if (this.automation) {
      const conversation = await this.prisma.conversation.findUnique({
        where: { id: conversationId },
        select: { pageId: true },
      });
      if (conversation) {
        await this.changeAutomationPause(
          conversation.pageId,
          conversationId,
          true,
        );
      }
    }
    return decision.messaging;
  }

  private logAutomationIntake(
    context: { pageId: string; conversationId?: string; messageId?: string },
    result: IntakeResult | string,
  ) {
    const queued =
      typeof result !== 'string' && !result.duplicate && result.status === 'QUEUED';
    this.logger.log({
      event: queued ? 'messenger.automation.queued' : 'messenger.automation.skipped',
      ...context,
      ...(typeof result === 'string'
        ? { reason: result }
        : {
            executionId: result.executionId,
            reason: result.duplicate ? 'DUPLICATE_EVENT' : result.outcomeCode,
          }),
    });
  }

  async acceptMessengerPostback(input: {
    metaPageId: string;
    customerPsid: string;
    payload: string;
    sentAt: Date;
  }) {
    if (!this.automationScope || !this.automation) {
      this.logAutomationIntake({ pageId: input.metaPageId }, 'AUTOMATION_RUNTIME_UNAVAILABLE');
      return;
    }
    try {
      const page = await this.prisma.facebookPage.findUnique({
        where: { metaPageId: input.metaPageId },
      });
      if (!page || !isPageChatEnabled(page)) {
        this.logAutomationIntake({ pageId: input.metaPageId }, 'PAGE_NOT_CONNECTED');
        return;
      }
      const conversation = await this.prisma.conversation.findUnique({
        where: {
          pageId_customerPsid: {
            pageId: page.id,
            customerPsid: input.customerPsid,
          },
        },
        select: { id: true },
      });
      const context = { pageId: input.metaPageId, conversationId: conversation?.id };
      if (!conversation) {
        this.logAutomationIntake(context, 'CONVERSATION_NOT_FOUND');
        return;
      }
      const reason = this.automationScope.skipReason(page, conversation.id) ??
        (page.pageAccessTokenEncrypted ? null : 'PAGE_CREDENTIAL_MISSING');
      if (reason) {
        this.logAutomationIntake(context, reason);
        return;
      }
      // A button's mid can refer to the source message, so identify the click itself.
      const eventId =
        'postback:' +
        createHash('sha256')
          .update(
            JSON.stringify([
              input.metaPageId,
              input.customerPsid,
              input.sentAt.getTime(),
              input.payload,
            ]),
          )
          .digest('hex');
      const result = await this.automation.acceptEvent({
        pageId: page.id,
        conversationId: conversation.id,
        source: 'MESSENGER_POSTBACK',
        eventId,
        postbackPayload: input.payload,
        sourceTimestamp: input.sentAt,
      });
      this.logAutomationIntake(context, result);
    } catch {
      this.logger.warn('Messenger postback automation intake failed');
    }
  }

  private isUncertainDelivery(error: unknown) {
    return (
      error instanceof GatewayTimeoutException ||
      error instanceof BadGatewayException
    );
  }

  private errorMessage(error: unknown) {
    return error instanceof Error
      ? error.message
      : 'Unknown attachment processing error';
  }

  async saveIncomingMessage(data: IncomingMessage) {
    if (data.attachments?.length) {
      const page = await this.prisma.facebookPage.findUnique({
        where: { metaPageId: data.metaPageId },
        select: pageAccessSelect,
      });
      if (!page || !isPageChatEnabled(page))
        return { status: 'IGNORED' as const };
    }
    const persistedAttachments = await this.persistIncomingAttachments(
      data.attachments,
    );
    // Retry limited database conflicts
    for (let attempt = 1; attempt <= 3; attempt++) {
      try {
        // Save data and commit transaction
        const result = await this.saveMessageTransaction(
          data,
          persistedAttachments,
        ).catch((error: unknown) => {
          if (!(error instanceof MessengerAutomationIntakeError)) throw error;
          this.logger.warn(
            'Messenger automation intake failed. Saving customer message without automation.',
          );
          return this.saveMessageTransaction(data, persistedAttachments, false);
        });
        // Notify connected agents
        if (result.status === 'SAVED') {
          this.logger.debug(
            JSON.stringify({
              event: 'facebook.messaging_policy.customer_message_received',
              channel: data.channel,
              conversationId: result.conversationId,
              sentAt: data.sentAt.toISOString(),
            }),
          );
          try {
            await this.updateCustomerProfile(result.conversationId);
            await this.chatGetway.emitNewMessage({
              pageId: result.pageId,
              conversationId: result.conversationId,
              messageId: result.message.id,
              channel: data.channel,
            });
            await this.chatGetway.emitConversationUpdated({
              pageId: result.pageId,
              conversationId: result.conversationId,
              messageId: result.message.id,
              reason: 'COMMUNICATION',
            });
          } catch (error) {
            this.logger.error(
              'Message saved, but realtime notification failed',
              error instanceof Error ? error.stack : String(error),
            );
          }
        }

        return result;
      } catch (error) {
        if (error instanceof Prisma.PrismaClientKnownRequestError) {
          // Unique constraint conflict
          if (error.code === 'P2002') {
            const existingMessage = await this.prisma.message.findUnique({
              where: {
                metaMessageId: data.metaMessageId,
              },
            });

            if (existingMessage) {
              return {
                status: 'DUPLICATE' as const,
                conversationId: existingMessage.conversationId,
              };
            }
          }

          // Retry concurrent database conflicts
          if (attempt < 3 && ['P2002', 'P2034'].includes(error.code)) {
            continue;
          }
        }

        throw error;
      }
    }

    throw new Error('Unable to save incoming message');
  }

  private async persistIncomingAttachments(
    attachments: IncomingMessage['attachments'],
  ) {
    if (!attachments?.length) return undefined;
    const stored: Array<{
      id: string;
      type: string;
      payload: {
        url: string | null;
        name?: string;
        mimeType?: string;
        size?: number;
      };
    }> = [];
    for (const attachment of attachments) {
      const url = attachment.payload?.url ?? null;
      const type = attachment.type;
      if (!url || !this.isPersistableIncomingType(type)) {
        stored.push({ id: randomUUID(), type, payload: { url } });
        continue;
      }
      try {
        const remote = await fetchTrustedFacebookMedia(url);
        const file = await this.imageStorage.persistFromBytes(
          remote.buffer,
          type,
        );
        stored.push({
          id: file.id,
          type,
          payload: {
            url: file.url,
            name: file.originalName,
            mimeType: file.mimeType,
            size: file.size,
          },
        });
      } catch (error) {
        this.logger.warn(
          `Incoming ${type} attachment was not persisted; keeping the provider URL`,
          error instanceof Error ? error.message : String(error),
        );
        stored.push({ id: randomUUID(), type, payload: { url } });
      }
    }
    return stored;
  }

  private isPersistableIncomingType(type: string): type is AttachmentType {
    return (
      type === 'image' ||
      type === 'video' ||
      type === 'audio' ||
      type === 'file'
    );
  }

  private async saveMessageTransaction(
    data: IncomingMessage,
    persistedAttachments?: Array<{
      id: string;
      type: string;
      payload: {
        url: string | null;
        name?: string;
        mimeType?: string;
        size?: number;
      };
    }>,
    automationIntake = true,
  ) {
    return this.prisma.$transaction(async (tx) => {
      // 1. Find connected Facebook Page
      const page = await tx.facebookPage.findUnique({
        where: {
          metaPageId: data.metaPageId,
        },
      });

      if (!page || !isPageChatEnabled(page)) {
        this.logger.warn(`Page not connected or inactive: ${data.metaPageId}`);

        return {
          status: 'IGNORED' as const,
        };
      }

      // 2. Check existing message
      const existingMessage = await tx.message.findUnique({
        where: {
          metaMessageId: data.metaMessageId,
        },
      });

      if (existingMessage) {
        return {
          status: 'DUPLICATE' as const,
          conversationId: existingMessage.conversationId,
        };
      }

      // 3. Find or create conversation
      const conversation = await tx.conversation.upsert({
        where: {
          pageId_customerPsid: {
            pageId: page.id,
            customerPsid: data.customerPsid,
          },
        },

        create: {
          pageId: page.id,
          customerPsid: data.customerPsid,
          status: 'OPEN',
        },

        update: {},
      });

      // 4. Save message
      const message = await tx.message.create({
        data: {
          conversationId: conversation.id,
          metaMessageId: data.metaMessageId,

          senderType: 'CUSTOMER',
          senderId: data.customerPsid,

          text: data.text ?? null,

          attachments: persistedAttachments?.length
            ? persistedAttachments
            : Prisma.DbNull,

          sentAt: data.sentAt,
        },
      });

      // 5. Generate conversation preview
      const preview =
        data.text ||
        (data.attachments?.length
          ? data.attachments[0].type === 'audio'
            ? '[Audio]'
            : `[${data.attachments[0].type}]`
          : '[Message]');

      // 6. Update conversation if message is newer
      await tx.conversation.updateMany({
        where: {
          id: conversation.id,

          OR: [
            {
              lastMessageAt: null,
            },
            {
              lastMessageAt: {
                lte: data.sentAt,
              },
            },
          ],
        },

        data: {
          lastMessage: preview,
          lastMessageAt: data.sentAt,
        },
      });

      // 7. Return result
      const context = {
        pageId: page.metaPageId,
        conversationId: conversation.id,
        messageId: message.id,
      };
      let skipReason: string | null = null;
      if (!automationIntake) skipReason = 'INTAKE_FAILED';
      else if (data.channel === 'standby') skipReason = 'STANDBY_CHANNEL';
      else if (data.automationEligible === false) skipReason = 'EVENT_INELIGIBLE';
      else if (conversation.automationPausedAt) skipReason = 'HUMAN_HANDOVER';
      else if (!this.automationScope || !this.automation)
        skipReason = 'AUTOMATION_RUNTIME_UNAVAILABLE';
      else skipReason = this.automationScope.skipReason(page, conversation.id) ??
        (page.pageAccessTokenEncrypted ? null : 'PAGE_CREDENTIAL_MISSING');
      if (skipReason) this.logAutomationIntake(context, skipReason);
      else if (this.automation) {
        try {
          const result = await this.automation.acceptEvent(
            {
              pageId: page.id,
              conversationId: conversation.id,
              source: data.quickReplyPayload
                ? 'MESSENGER_POSTBACK'
                : 'MESSENGER_MESSAGE',
              eventId: message.metaMessageId,
              inboundMessageId: message.id,
              postbackPayload: data.quickReplyPayload,
              sourceTimestamp: data.sentAt,
            },
            tx,
          );
          this.logAutomationIntake(context, result);
        } catch {
          throw new MessengerAutomationIntakeError();
        }
      }
      return {
        status: 'SAVED' as const,
        pageId: page.id,
        conversationId: conversation.id,
        message,
      };
    });
  }
  private async updateCustomerProfile(conversationId: string) {
    try {
      const conversation = await this.prisma.conversation.findUnique({
        where: {
          id: conversationId,
        },
        select: {
          id: true,
          customerPsid: true,
          customerName: true,
          customerProfilePic: true,
          customerProfileUpdatedAt: true,
          page: { select: { metaPageId: true } },
        },
      });

      if (!conversation) return;

      // 2. Determine whether profile needs refreshing
      const PROFILE_REFRESH_INTERVAL = 24 * 60 * 60 * 1000;

      const profileIsOutdated =
        !conversation.customerProfileUpdatedAt ||
        Date.now() - conversation.customerProfileUpdatedAt.getTime() >=
          PROFILE_REFRESH_INTERVAL;

      const shouldRefresh =
        !conversation.customerName ||
        !conversation.customerProfilePic ||
        profileIsOutdated;

      // Existing profile is complete and recent
      if (!shouldRefresh) return;

      // 3. Request customer profile from Facebook
      const profile = await this.facebookProfile.getUserProfile(
        conversation.customerPsid,
        conversation.page.metaPageId,
      );

      if (!profile) return;

      // 4. Build the customer's full name
      const customerName = [profile.first_name, profile.last_name]
        .filter(Boolean)
        .join(' ')
        .trim();

      const customerProfilePic = profile.profile_pic;

      if (!customerName && !customerProfilePic) {
        return;
      }

      // 5. Update customer profile in MySQL
      await this.prisma.conversation.update({
        where: {
          id: conversationId,
        },
        data: {
          customerName: customerName || conversation.customerName,

          customerProfilePic:
            customerProfilePic || conversation.customerProfilePic,

          customerProfileUpdatedAt: new Date(),
        },
      });

      console.log('Customer profile updated successfully', {
        conversationId,
        hasName: Boolean(customerName || conversation.customerName),
        hasProfilePicture: Boolean(
          customerProfilePic || conversation.customerProfilePic,
        ),
      });
    } catch (error) {
      console.error('Failed to update customer profile:', error);
    }
  }
}
