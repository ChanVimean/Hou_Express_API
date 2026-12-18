import type { Prisma } from '../../generated/prisma/client.js';
import { Injectable } from '@nestjs/common';
import { PrismaService } from '../../database/prisma.service.js';
import { normalizeAutomationKeyword } from './automation-draft.js';

export type AutomationSkipReason =
  | 'PAGE_NOT_FOUND'
  | 'PAGE_INACTIVE'
  | 'PAGE_NOT_APPROVED'
  | 'CONVERSATION_NOT_FOUND'
  | 'HUMAN_HANDOVER'
  | 'SESSION_PAUSED'
  | 'PAGE_AUTOMATION_DISABLED'
  | 'PAGE_AUTOMATION_PAUSED'
  | 'STALE_INTERACTION'
  | 'NO_MATCH';

export type AutomationRoutingDecision =
  | {
      kind: 'route';
      source: 'existing_session' | 'keyword' | 'default_reply';
      flowId: string;
      versionNo: number;
      triggerId: string | null;
      entryNodeId: string | null;
    }
  | { kind: 'skip'; reason: AutomationSkipReason };

type KeywordTrigger = {
  id: string;
  keyword: string | null;
  matchMode: 'EXACT' | 'CONTAINS' | null;
  priority: number;
  entryNodeId: string;
  versionNo: number;
  flowId: string;
};

export function chooseKeywordTrigger(
  message: string,
  triggers: readonly KeywordTrigger[],
): KeywordTrigger | undefined {
  const normalizedMessage = normalizeAutomationKeyword(message);
  if (!normalizedMessage) return undefined;
  return triggers
    .filter((trigger) => {
      if (!trigger.keyword || !trigger.matchMode) return false;
      const keyword = normalizeAutomationKeyword(trigger.keyword);
      return trigger.matchMode === 'EXACT'
        ? normalizedMessage === keyword
        : normalizedMessage.includes(keyword);
    })
    .sort(
      (a, b) =>
        b.priority - a.priority ||
        (a.matchMode === b.matchMode ? 0 : a.matchMode === 'EXACT' ? -1 : 1) ||
        (a.id < b.id ? -1 : a.id > b.id ? 1 : 0),
    )[0];
}

@Injectable()
export class AutomationRoutingService {
  constructor(private readonly prisma: PrismaService) {}

  async route(
    input: {
      pageId: string;
      conversationId: string;
      message: string;
      ignoreRunningSession?: boolean;
      existingSessionOnly?: boolean;
    },
    db: Prisma.TransactionClient = this.prisma,
  ): Promise<AutomationRoutingDecision> {
    const page = await db.facebookPage.findUnique({
      where: { id: input.pageId },
      select: {
        isActive: true,
        connectionStatus: true,
        automationSettings: {
          select: { enabled: true, pausedAt: true, defaultFlowId: true },
        },
      },
    });
    if (!page) return { kind: 'skip', reason: 'PAGE_NOT_FOUND' };
    if (!page.isActive) return { kind: 'skip', reason: 'PAGE_INACTIVE' };
    if (page.connectionStatus !== 'APPROVED')
      return { kind: 'skip', reason: 'PAGE_NOT_APPROVED' };

    const conversation = await db.conversation.findFirst({
      where: { id: input.conversationId, pageId: input.pageId },
      select: { id: true, automationPausedAt: true },
    });
    if (!conversation)
      return { kind: 'skip', reason: 'CONVERSATION_NOT_FOUND' };
    if (conversation.automationPausedAt)
      return { kind: 'skip', reason: 'HUMAN_HANDOVER' };

    const session = await db.automationSession.findFirst({
      where: {
        pageId: input.pageId,
        conversationId: input.conversationId,
        activeSlot: { not: null },
      },
      orderBy: { createdAt: 'desc' },
      select: {
        status: true,
        flowId: true,
        versionNo: true,
        currentNodeId: true,
      },
    });
    if (session?.status === 'HUMAN_HANDOVER')
      return { kind: 'skip', reason: 'HUMAN_HANDOVER' };

    const settings = page.automationSettings;
    if (!settings?.enabled)
      return { kind: 'skip', reason: 'PAGE_AUTOMATION_DISABLED' };
    if (settings.pausedAt)
      return { kind: 'skip', reason: 'PAGE_AUTOMATION_PAUSED' };
    if (session?.status === 'PAUSED')
      return { kind: 'skip', reason: 'SESSION_PAUSED' };
    if (session?.status === 'RUNNING' && !input.ignoreRunningSession) {
      if (!session.flowId || session.versionNo == null)
        return { kind: 'skip', reason: 'NO_MATCH' };
      const pinnedVersion = await db.automationFlowVersion.findFirst({
        where: {
          pageId: input.pageId,
          flowId: session.flowId,
          number: session.versionNo,
          sealedAt: { not: null },
        },
        select: { number: true },
      });
      if (!pinnedVersion) return { kind: 'skip', reason: 'NO_MATCH' };
      return {
        kind: 'route',
        source: 'existing_session',
        flowId: session.flowId,
        versionNo: session.versionNo,
        triggerId: null,
        entryNodeId: session.currentNodeId,
      };
    }
    if (input.existingSessionOnly)
      return { kind: 'skip', reason: 'STALE_INTERACTION' };

    const flows = await db.automationFlow.findMany({
      where: {
        pageId: input.pageId,
        isActive: true,
        archivedAt: null,
        publishedVersion: { is: { sealedAt: { not: null } } },
      },
      select: {
        id: true,
        publishedVersionNo: true,
        publishedVersion: {
          select: {
            number: true,
            triggers: {
              where: { kind: 'KEYWORD' },
              select: {
                id: true,
                kind: true,
                keyword: true,
                matchMode: true,
                priority: true,
                entryNodeId: true,
              },
            },
          },
        },
      },
      orderBy: { id: 'asc' },
    });
    const candidates: KeywordTrigger[] = [];
    for (const flow of flows) {
      const version = flow.publishedVersion;
      if (!version || version.number !== flow.publishedVersionNo) continue;
      for (const trigger of version.triggers) {
        if (trigger.kind !== 'KEYWORD') continue;
        candidates.push({
          ...trigger,
          versionNo: version.number,
          flowId: flow.id,
        });
      }
    }
    const match = chooseKeywordTrigger(input.message, candidates);
    if (match) {
      return {
        kind: 'route',
        source: 'keyword',
        flowId: match.flowId,
        versionNo: match.versionNo,
        triggerId: match.id,
        entryNodeId: match.entryNodeId,
      };
    }

    if (!settings.defaultFlowId) return { kind: 'skip', reason: 'NO_MATCH' };
    const defaultFlow = await db.automationFlow.findFirst({
      where: {
        id: settings.defaultFlowId,
        pageId: input.pageId,
        isActive: true,
        archivedAt: null,
        publishedVersion: {
          is: {
            sealedAt: { not: null },
            triggers: { some: { kind: 'DEFAULT_REPLY' } },
          },
        },
      },
      select: {
        id: true,
        publishedVersionNo: true,
        publishedVersion: {
          select: {
            number: true,
            triggers: {
              where: { kind: 'DEFAULT_REPLY' },
              select: { id: true, entryNodeId: true },
            },
          },
        },
      },
    });
    const version = defaultFlow?.publishedVersion;
    const trigger = version?.triggers[0];
    if (
      !defaultFlow ||
      !version ||
      version.number !== defaultFlow.publishedVersionNo ||
      !trigger
    ) {
      return { kind: 'skip', reason: 'NO_MATCH' };
    }
    return {
      kind: 'route',
      source: 'default_reply',
      flowId: defaultFlow.id,
      versionNo: version.number,
      triggerId: trigger.id,
      entryNodeId: trigger.entryNodeId,
    };
  }
}
