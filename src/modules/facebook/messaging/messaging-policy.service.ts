import { Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { PrismaService } from '../../../database/prisma.service.js';
import { readFacebookHumanAgentSettings } from './facebook-human-agent.config.js';
import {
  evaluateMessagingPolicy,
  messagingPolicyException,
  type FacebookMessagingDecision,
  type FacebookMessagingPayload,
} from './facebook-messaging.js';

export type ManualReplyAuthorization = FacebookMessagingDecision & {
  messaging: FacebookMessagingPayload;
};

@Injectable()
export class MessagingPolicyService {
  private readonly logger = new Logger(MessagingPolicyService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly config: ConfigService,
  ) {}

  async requireManualReply(
    conversationId: string,
    agentId: string,
    now?: Date,
  ): Promise<ManualReplyAuthorization> {
    const decision = await this.resolve({
      conversationId,
      agentId,
      purpose: 'customer_support',
      now,
    });
    if (!decision.canSend || !decision.messaging) {
      throw messagingPolicyException(decision.reason ?? 'FACEBOOK_MESSAGING_WINDOW_UNKNOWN');
    }
    return decision as ManualReplyAuthorization;
  }

  async resolve(input: {
    conversationId: string;
    agentId: string;
    purpose: 'customer_support' | 'automated' | 'promotion';
    now?: Date;
    threadOwnerVerified?: boolean;
  }) {
    const lastCustomerMessageAt = await this.latestCustomerSentAt(input.conversationId);
    const decision = this.decide(lastCustomerMessageAt, input);
    this.logDecision(input.conversationId, decision);
    return decision;
  }

  async describeMany(conversationIds: string[], now = new Date()) {
    const settings = this.settings();
    const latest = new Map<string, Date>();
    if (conversationIds.length > 0) {
      const rows = await this.prisma.message.groupBy({
        by: ['conversationId'],
        where: {
          conversationId: { in: conversationIds },
          senderType: 'CUSTOMER',
        },
        _max: { sentAt: true },
      });
      for (const row of rows) {
        if (row._max.sentAt) latest.set(row.conversationId, row._max.sentAt);
      }
    }

    const policies = new Map<string, FacebookMessagingDecision>();
    for (const conversationId of conversationIds) {
      const decision = evaluateMessagingPolicy({
        now,
        lastCustomerMessageAt: latest.get(conversationId) ?? null,
        humanAgentEnabled: settings.enabled,
        humanAgentAccessVerified: settings.accessVerified,
        manualCustomerSupport: true,
      });
      policies.set(conversationId, this.publicDecision(decision));
      this.logDecision(conversationId, decision);
    }
    return policies;
  }

  private decide(
    lastCustomerMessageAt: Date | null,
    input: {
      agentId: string;
      purpose: 'customer_support' | 'automated' | 'promotion';
      now?: Date;
      threadOwnerVerified?: boolean;
    },
  ) {
    const settings = this.settings();
    const decision = evaluateMessagingPolicy({
      now: input.now ?? new Date(),
      lastCustomerMessageAt,
      humanAgentEnabled: settings.enabled,
      humanAgentAccessVerified: settings.accessVerified,
      manualCustomerSupport: input.purpose === 'customer_support' && input.agentId.trim().length > 0,
    });
    // A recent inbound message can arrive on standby. This service has no verified thread owner.
    if (input.purpose === 'automated' && decision.canSend && !input.threadOwnerVerified) {
      return { ...decision, canSend: false, messaging: null, reason: 'FACEBOOK_THREAD_CONTROL_REQUIRED' as const };
    }
    return decision;
  }

  private async latestCustomerSentAt(conversationId: string) {
    const latestCustomerMessage = await this.prisma.message.findFirst({
      where: {
        conversationId,
        senderType: 'CUSTOMER',
      },
      orderBy: { sentAt: 'desc' },
      select: { sentAt: true },
    });
    return latestCustomerMessage?.sentAt ?? null;
  }

  private settings() {
    return readFacebookHumanAgentSettings(
      {
        FACEBOOK_HUMAN_AGENT_ENABLED: this.config.get('FACEBOOK_HUMAN_AGENT_ENABLED'),
        FACEBOOK_HUMAN_AGENT_ACCESS_VERIFIED: this.config.get('FACEBOOK_HUMAN_AGENT_ACCESS_VERIFIED'),
      },
      this.config.get<string>('NODE_ENV') ?? process.env.NODE_ENV,
    );
  }

  private publicDecision(decision: FacebookMessagingDecision): FacebookMessagingDecision {
    return {
      mode: decision.mode,
      canSend: decision.canSend,
      messaging: null,
      lastCustomerMessageAt: decision.lastCustomerMessageAt,
      standardExpiresAt: decision.standardExpiresAt,
      humanAgentExpiresAt: decision.humanAgentExpiresAt,
      humanAgentEnabled: decision.humanAgentEnabled,
      requiresManualSupportReply: true,
      reason: decision.reason,
    };
  }

  private logDecision(conversationId: string, decision: FacebookMessagingDecision) {
    this.logger.debug(JSON.stringify({
      event: 'facebook.messaging_policy.resolved',
      conversationId,
      mode: decision.mode,
      humanAgentEnabled: decision.humanAgentEnabled,
    }));
  }
}

