import { ConflictException, Injectable, Logger } from '@nestjs/common';
import { PrismaService } from '../../database/prisma.service.js';
import type {
  Prisma,
  AgentWelcomeStatus,
} from '../../generated/prisma/client.js';
import { AutomationExecutionService } from '../automation/execution/automation-execution.service.js';
import { MessengerAutomationScope } from '../automation/execution/messenger-automation-live.service.js';
import { ChatGateway } from '../chat/chat.gateway.js';
import { FacebookSendService } from '../facebook/messaging/facebook-send.service.js';
import { MessagingPolicyService } from '../facebook/messaging/messaging-policy.service.js';
import { MessagesService } from './messages.service.js';

@Injectable()
export class AgentClaimService {
  private readonly logger = new Logger(AgentClaimService.name);
  constructor(
    private readonly db: PrismaService,
    private readonly messages: MessagesService,
    private readonly engine: AutomationExecutionService,
    private readonly scope: MessengerAutomationScope,
    private readonly facebook: FacebookSendService,
    private readonly policy: MessagingPolicyService,
    private readonly chat: ChatGateway,
  ) {}

  private async lock(
    tx: Prisma.TransactionClient,
    id: string,
    agentId: string,
  ) {
    await tx.$queryRaw`SELECT id FROM conversations WHERE id = ${id} FOR UPDATE`;
    const authorized = await this.messages.getAuthorizedConversation(
      id,
      agentId,
      { db: tx },
    );
    const { conversation } = authorized;
    if (
      conversation.assignedAgentId &&
      conversation.assignedAgentId !== authorized.agent.id
    )
      throw new ConflictException(
        'Conversation already assigned to another agent',
      );
    return authorized;
  }

  async claim(id: string, userId: string) {
    const reservation = await this.db.$transaction(
      async (tx) => {
        const { conversation: c, agent } = await this.lock(tx, id, userId);
        const pageId = c.pageId,
          conversationId = c.id,
          agentId = agent.id;
        const existing = await tx.agentClaim.findFirst({
          where: { pageId, conversationId, activeSlot: 1 },
        });
        const { state } = await this.engine.setHandoverInTransaction(
          tx,
          pageId,
          conversationId,
          true,
        );
        if (c.assignedAgentId !== agentId)
          await tx.conversation.update({
            where: { id: conversationId },
            data: { assignedAgentId: agentId },
          });
        if (existing) {
          if (existing.agentId !== agentId) {
            // A transfer within the same handover never earns another greeting.
            await tx.agentClaim.update({
              where: { id: existing.id },
              data: {
                agentId,
                ...(existing.welcomeStatus === 'PENDING'
                  ? { welcomeStatus: 'SKIPPED' as const }
                  : {}),
              },
            });
          }
          return { claim: existing, agentId, state, fresh: false };
        }
        const settings = await tx.automationSettings.findUnique({
          where: { pageId },
        });
        const enabled =
          settings?.agentWelcomeEnabled &&
          settings.enabled &&
          !settings.pausedAt &&
          this.scope.allows(c.page, conversationId);
        const claim = await tx.agentClaim.create({
          data: {
            pageId,
            conversationId,
            agentId,
            welcomeStatus: enabled ? 'PENDING' : 'SKIPPED',
          },
        });
        return { claim, agentId, state, fresh: true };
      },
      { isolationLevel: 'ReadCommitted' },
    );
    const { claim, agentId, state, fresh } = reservation;
    const { pageId, conversationId } = claim;
    if (fresh) {
      await this.chat
        .emitConversationUpdated({
          pageId,
          conversationId,
          reason: 'AUTOMATION_STATUS',
          automation: {
            paused: true,
            pausedAt: state.pausedAt?.toISOString() ?? null,
          },
        })
        .catch(() => this.logger.warn('Agent claim notification failed'));
      if (claim.welcomeStatus === 'PENDING') await this.greet(claim);
    }
    const current = await this.db.agentClaim.findUniqueOrThrow({
      where: { id: claim.id },
      include: { conversation: { select: { assignedAgentId: true } } },
    });
    return {
      pageId,
      conversationId,
      assignedAgentId: current.conversation.assignedAgentId,
      claimId: claim.id,
      active: current.activeSlot === 1,
      welcomeStatus: current.welcomeStatus,
    };
  }

  private async greet(claim: {
    id: string;
    pageId: string;
    conversationId: string;
    agentId: string;
  }) {
    const { id, pageId, conversationId, agentId } = claim;
    let started = false;
    let providerMessageId: string | undefined;
    const finish = async (welcomeStatus: AgentWelcomeStatus) => {
      await this.db.agentClaim.updateMany({
        where: { id, welcomeStatus: { in: ['PENDING', 'DISPATCHING'] } },
        data: { welcomeStatus, providerMessageId },
      });
    };
    try {
      const { conversation: c, agent } =
        await this.messages.getAuthorizedConversation(conversationId, agentId);
      const settings = await this.db.automationSettings.findUniqueOrThrow({
        where: { pageId },
      });
      const template = settings.agentWelcomeMessageTemplate;
      if (
        !settings.enabled ||
        settings.pausedAt ||
        !settings.agentWelcomeEnabled ||
        !template ||
        !c.page.pageAccessTokenEncrypted ||
        c.pageId !== pageId ||
        !this.scope.allows(c.page, conversationId)
      )
        return await finish('SKIPPED');
      const text = template
        .replace(/\{\{(agent_name|page_name)\}\}/g, (_, key) =>
          key === 'agent_name' ? agent.name : c.page.name,
        )
        .trim();
      if (!text || [...text].length > 2000) return await finish('FAILED');
      const pageMetaId = c.page.metaPageId,
        customerPsid = c.customerPsid;
      const owner = await this.facebook.ownsMessengerThread(
        pageMetaId,
        customerPsid,
      );
      const decision = await this.policy.resolve({
        conversationId,
        agentId,
        purpose: 'automated',
        threadOwnerVerified: owner,
      });
      if (
        !owner ||
        !decision.canSend ||
        decision.messaging?.messaging_type !== 'RESPONSE'
      )
        return await finish('SKIPPED');

      // Commit the send reservation before starting any irreversible request.
      const reserved = await this.db.agentClaim.updateMany({
        where: { id, agentId, activeSlot: 1, welcomeStatus: 'PENDING' },
        data: { welcomeStatus: 'DISPATCHING' },
      });
      if (!reserved.count) return;
      const result = await this.facebook.sendAutomationMessage({
        pageMetaId,
        customerPsid,
        message: { text },
        dispatch: async (start) => {
          const dispatched = await this.db.$transaction(
            async (tx) => {
              const { conversation: now } = await this.lock(
                tx,
                conversationId,
                agentId,
              );
              const active = await tx.agentClaim.findFirst({
                where: { id, activeSlot: 1, welcomeStatus: 'DISPATCHING' },
              });
              const enabled = await tx.automationSettings.findFirst({
                where: {
                  pageId,
                  enabled: true,
                  pausedAt: null,
                  agentWelcomeEnabled: true,
                  agentWelcomeMessageTemplate: template,
                },
              });
              if (
                !active ||
                !enabled ||
                now.assignedAgentId !== agentId ||
                !now.automationPausedAt ||
                now.pageId !== pageId ||
                now.page.metaPageId !== pageMetaId ||
                now.customerPsid !== customerPsid ||
                started
              )
                return null;
              started = true;
              const response = start();
              void response.catch(() => undefined);
              return { response };
            },
            { isolationLevel: 'ReadCommitted' },
          );
          return dispatched?.response ?? null;
        },
      });
      if (result.kind !== 'sent')
        return await finish(
          result.kind === 'unknown'
            ? 'NEEDS_REVIEW'
            : result.kind === 'blocked'
              ? 'SKIPPED'
              : 'FAILED',
        );
      providerMessageId = result.messageId;
      const sentAt = new Date();
      const saved = await this.db.$transaction(async (tx) => {
        const message = await tx.message.create({
          data: {
            conversationId,
            agentId,
            senderId: pageMetaId,
            senderType: 'AGENT',
            metaMessageId: result.messageId,
            text,
            sentAt,
          },
        });
        await tx.conversation.updateMany({
          where: {
            id: conversationId,
            pageId,
            OR: [{ lastMessageAt: null }, { lastMessageAt: { lte: sentAt } }],
          },
          data: { lastMessage: text, lastMessageAt: sentAt },
        });
        await tx.agentClaim.update({
          where: { id },
          data: { providerMessageId: result.messageId, welcomeStatus: 'SENT' },
        });
        return message;
      });
      const event = { pageId, conversationId, messageId: saved.id };
      await Promise.all([
        this.chat.emitNewMessage(event),
        this.chat.emitConversationUpdated({
          ...event,
          reason: 'COMMUNICATION',
        }),
      ]).catch(() => this.logger.warn('Agent welcome notification failed'));
    } catch {
      this.logger.warn({ event: 'agent.welcome.failed', claimId: id, started });
      await finish(started || providerMessageId ? 'NEEDS_REVIEW' : 'FAILED');
    }
  }
}
