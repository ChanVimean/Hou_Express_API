import { AutomationPermissions } from '../../common/constants/permission.constants.js';
import {
  BadRequestException,
  ConflictException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { createHash } from 'node:crypto';
import { PrismaService } from '../../database/prisma.service.js';
import type { Prisma } from '../../generated/prisma/client.js';
import {
  emptyGraph,
  validateDraft,
  validatePublishableDraft,
} from './automation-draft.js';
import { withAutomationPage } from './automation-page-access.js';
import { assertAutomationMedia } from './automation-media.service.js';
import { MessengerAutomationScope } from './execution/messenger-automation-live.service.js';
import type {
  AutomationListQuery,
  AutomationPageQuery,
  CreateFlowDto,
  RenameFlowDto,
  SaveDraftDto,
  SaveTriggersDto,
  UpdateAutomationSettingsDto,
} from './dto/automation.dto.js';

const flowSummary = {
  id: true,
  pageId: true,
  name: true,
  draftRevision: true,
  draftFormatVersion: true,
  publishedVersionNo: true,
  isActive: true,
  sourceTemplateId: true,
  sourceTemplateRevision: true,
  createdAt: true,
  updatedAt: true,
} as const;

const versionIdentity = {
  number: true,
  formatVersion: true,
  sealedAt: true,
  publishedById: true,
  createdAt: true,
} as const;
const triggerOrder = [
  { priority: 'desc' },
  { matchMode: 'asc' },
  { matchKey: 'asc' },
] satisfies Prisma.AutomationTriggerOrderByWithRelationInput[];

async function assertKeywordPriorities(
  tx: Prisma.TransactionClient,
  pageId: string,
  flowId: string,
  rules: readonly { kind: string; matchKey: string; priority: number }[],
) {
  const keywords = rules
    .filter((rule) => rule.kind === 'KEYWORD')
    .map(({ matchKey, priority }) => ({ matchKey, priority }));
  if (!keywords.length) return;
  const conflict = await tx.automationFlow.findFirst({
    where: {
      pageId,
      id: { not: flowId },
      archivedAt: null,
      isActive: true,
      publishedVersion: {
        is: { triggers: { some: { kind: 'KEYWORD', OR: keywords } } },
      },
    },
    select: { id: true },
  });
  if (conflict)
    throw new ConflictException({
      message: 'An active flow has the same keyword, match mode and priority',
      conflictingFlowId: conflict.id,
    });
}

async function requireFlowHistory(
  tx: Prisma.TransactionClient,
  pageId: string,
  id: string,
) {
  if (
    !(await tx.automationFlow.findFirst({
      where: { pageId, id },
      select: { id: true },
    }))
  ) {
    throw new NotFoundException('Automation flow not found');
  }
}
const settingsFields = {
  agentWelcomeEnabled: true,
  agentWelcomeMessageTemplate: true,
  pageId: true,
  enabled: true,
  pausedAt: true,
  defaultFlowId: true,
  updatedAt: true,
} as const;

const readinessFields = {
  id: true,
  metaPageId: true,
  name: true,
  isActive: true,
  connectionStatus: true,
  pageAccessTokenEncrypted: true,
  automationSettings: { select: { enabled: true, pausedAt: true } },
} as const;

async function activeFlow(
  tx: Prisma.TransactionClient,
  pageId: string,
  flowId: string,
) {
  const flow = await tx.automationFlow.findFirst({
    where: { id: flowId, pageId, archivedAt: null },
  });
  if (!flow) throw new NotFoundException('Automation flow not found');
  return flow;
}

async function updateDraft(
  tx: Prisma.TransactionClient,
  pageId: string,
  flowId: string,
  userId: string,
  revision: number,
  data: Pick<
    Prisma.AutomationFlowUpdateManyMutationInput,
    'name' | 'draftGraph' | 'draftTriggers'
  >,
) {
  const result = await tx.automationFlow.updateMany({
    where: { id: flowId, pageId, archivedAt: null, draftRevision: revision },
    data: { ...data, draftRevision: { increment: 1 }, updatedById: userId },
  });
  const current = await activeFlow(tx, pageId, flowId);
  if (result.count === 0) {
    throw new ConflictException({
      message: 'Draft revision conflict',
      currentRevision: current.draftRevision,
    });
  }
  return current;
}

@Injectable()
export class AutomationPagesService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly messengerScope?: MessengerAutomationScope,
  ) {}

  validateFlow(pageId: string, flowId: string, userId: string) {
    return withAutomationPage(
      this.prisma,
      pageId,
      userId,
      AutomationPermissions.view,
      'read',
      async (tx) => {
        const flow = await activeFlow(tx, pageId, flowId);
        const draft = validatePublishableDraft(
          flow.draftGraph,
          flow.draftTriggers,
          flow.draftFormatVersion,
        );
        await assertAutomationMedia(tx, draft.graph, pageId);
        return { valid: true, draftRevision: flow.draftRevision };
      },
    );
  }

  publishFlow(
    pageId: string,
    flowId: string,
    userId: string,
    revision: number,
  ) {
    return withAutomationPage(
      this.prisma,
      pageId,
      userId,
      AutomationPermissions.publish,
      'write',
      async (tx) => {
        const flow = await activeFlow(tx, pageId, flowId);
        if (flow.draftRevision !== revision) {
          throw new ConflictException({
            message: 'Draft revision conflict',
            currentRevision: flow.draftRevision,
          });
        }
        const draft = validatePublishableDraft(
          flow.draftGraph,
          flow.draftTriggers,
          flow.draftFormatVersion,
        );
        await assertAutomationMedia(tx, draft.graph, pageId);
        const rules = draft.triggers.map((rule) => ({
          ...rule,
          matchKey:
            rule.kind === 'DEFAULT_REPLY'
              ? 'default'
              : createHash('sha256')
                  .update(`${rule.matchMode}:${rule.keyword}`)
                  .digest('hex'),
        }));
        if (flow.isActive)
          await assertKeywordPriorities(tx, pageId, flowId, rules);
        if (
          !rules.some((rule) => rule.kind === 'DEFAULT_REPLY') &&
          (await tx.automationSettings.findFirst({
            where: { pageId, defaultFlowId: flowId },
            select: { pageId: true },
          }))
        ) {
          throw new ConflictException(
            'Clear the Page default before publishing a version without a default reply',
          );
        }
        const latest = await tx.automationFlowVersion.findFirst({
          where: { pageId, flowId },
          orderBy: { number: 'desc' },
          select: { number: true },
        });
        const number = (latest?.number ?? 0) + 1;
        await tx.automationFlowVersion.create({
          data: {
            pageId,
            flowId,
            number,
            graph: draft.graph,
            formatVersion: flow.draftFormatVersion,
            publishedById: userId,
          },
        });
        await tx.automationTrigger.createMany({
          data: rules.map((rule) => ({
            pageId,
            flowId,
            versionNo: number,
            ...rule,
          })),
        });
        const version = await tx.automationFlowVersion.update({
          where: { pageId_flowId_number: { pageId, flowId, number } },
          data: { sealedAt: new Date() },
          include: { triggers: { orderBy: triggerOrder } },
        });
        const result = await tx.automationFlow.updateMany({
          where: {
            pageId,
            id: flowId,
            draftRevision: revision,
            archivedAt: null,
          },
          data: {
            publishedVersionNo: number,
            draftRevision: { increment: 1 },
            updatedById: userId,
          },
        });
        if (!result.count)
          throw new ConflictException('Draft revision conflict');
        return {
          version,
          publishedVersionNo: number,
          isActive: flow.isActive,
          draftRevision: revision + 1,
        };
      },
    );
  }

  setActivation(
    pageId: string,
    flowId: string,
    userId: string,
    active: boolean,
  ) {
    return withAutomationPage(
      this.prisma,
      pageId,
      userId,
      AutomationPermissions.activate,
      'write',
      async (tx) => {
        const flow = await activeFlow(tx, pageId, flowId);
        if (active) {
          const version = await tx.automationFlowVersion.findFirst({
            where: {
              pageId,
              flowId,
              number: flow.publishedVersionNo ?? 0,
              sealedAt: { not: null },
            },
            include: { triggers: true },
          });
          if (!version)
            throw new ConflictException(
              'Publish the flow before activating it',
            );
          await assertKeywordPriorities(tx, pageId, flowId, version.triggers);
        } else {
          await tx.automationSettings.updateMany({
            where: { pageId, defaultFlowId: flowId },
            data: { defaultFlowId: null, updatedById: userId },
          });
        }
        return tx.automationFlow.update({
          where: { pageId_id: { pageId, id: flowId } },
          data: { isActive: active, updatedById: userId },
          select: flowSummary,
        });
      },
    );
  }

  listVersions(
    pageId: string,
    flowId: string,
    userId: string,
    { page, limit }: AutomationPageQuery,
  ) {
    return withAutomationPage(
      this.prisma,
      pageId,
      userId,
      AutomationPermissions.view,
      'read',
      async (tx) => {
        await requireFlowHistory(tx, pageId, flowId);
        const where = { pageId, flowId, sealedAt: { not: null } };
        const [data, total] = await Promise.all([
          tx.automationFlowVersion.findMany({
            where,
            select: versionIdentity,
            orderBy: { number: 'desc' },
            skip: (page - 1) * limit,
            take: limit,
          }),
          tx.automationFlowVersion.count({ where }),
        ]);
        return { data, page, limit, total };
      },
    );
  }

  getVersion(pageId: string, flowId: string, userId: string, number: number) {
    return withAutomationPage(
      this.prisma,
      pageId,
      userId,
      AutomationPermissions.view,
      'read',
      async (tx) => {
        const version = await tx.automationFlowVersion.findFirst({
          where: { pageId, flowId, number, sealedAt: { not: null } },
          include: { triggers: { orderBy: triggerOrder } },
        });
        if (!version)
          throw new NotFoundException('Published automation version not found');
        return version;
      },
    );
  }

  listFlows(pageId: string, userId: string, query: AutomationListQuery, archived = false) {
    return withAutomationPage(
      this.prisma,
      pageId,
      userId,
      AutomationPermissions.view,
      'read',
      async (tx) => {
        const { page, limit, search } = query;
        const where = {
          pageId,
          archivedAt: archived ? { not: null } : null,
          ...(search ? { name: { contains: search } } : {}),
        };
        const [data, total] = await Promise.all([
          tx.automationFlow.findMany({
            where,
            select: archived ? { ...flowSummary, archivedAt: true as const } : flowSummary,
            orderBy: archived
              ? [{ archivedAt: 'desc' }, { id: 'asc' }]
              : [{ updatedAt: 'desc' }, { id: 'asc' }],
            skip: (page - 1) * limit,
            take: limit,
          }),
          tx.automationFlow.count({ where }),
        ]);
        return { data, page, limit, total };
      },
    );
  }

  getFlow(pageId: string, flowId: string, userId: string) {
    return withAutomationPage(this.prisma, pageId, userId, AutomationPermissions.view, 'read', (tx) =>
      activeFlow(tx, pageId, flowId),
    );
  }

  createFlow(pageId: string, userId: string, input: CreateFlowDto) {
    return withAutomationPage(this.prisma, pageId, userId, AutomationPermissions.create, 'write', (tx) =>
      tx.automationFlow.create({
        data: {
          pageId,
          name: input.name,
          draftGraph: emptyGraph,
          draftTriggers: [],
          createdById: userId,
          updatedById: userId,
        },
      }),
    );
  }

  renameFlow(
    pageId: string,
    flowId: string,
    userId: string,
    input: RenameFlowDto,
  ) {
    return withAutomationPage(this.prisma, pageId, userId, AutomationPermissions.update, 'write', (tx) =>
      updateDraft(tx, pageId, flowId, userId, input.revision, {
        name: input.name,
      }),
    );
  }

  saveDraft(
    pageId: string,
    flowId: string,
    userId: string,
    input: SaveDraftDto,
  ) {
    return withAutomationPage(this.prisma, pageId, userId, AutomationPermissions.update, 'write', async (tx) => {
      const draft = validateDraft(input.graph, input.triggers);
      await assertAutomationMedia(tx, draft.graph, pageId);
      return updateDraft(tx, pageId, flowId, userId, input.revision, {
        draftGraph: draft.graph,
        draftTriggers: draft.triggers,
      });
    });
  }

  saveTriggers(
    pageId: string,
    flowId: string,
    userId: string,
    input: SaveTriggersDto,
  ) {
    return withAutomationPage(
      this.prisma,
      pageId,
      userId,
      AutomationPermissions.update,
      'write',
      async (tx) => {
        const flow = await activeFlow(tx, pageId, flowId);
        if (flow.draftRevision !== input.revision) {
          throw new ConflictException({
            message: 'Draft revision conflict',
            currentRevision: flow.draftRevision,
          });
        }
        const draft = validateDraft(flow.draftGraph, input.triggers);
        return updateDraft(tx, pageId, flowId, userId, input.revision, {
          draftTriggers: draft.triggers,
        });
      },
    );
  }

  archiveFlow(pageId: string, flowId: string, userId: string) {
    return withAutomationPage(
      this.prisma,
      pageId,
      userId,
      AutomationPermissions.delete,
      'write',
      async (tx) => {
        const result = await tx.automationFlow.updateMany({
          where: { id: flowId, pageId, archivedAt: null },
          data: {
            archivedAt: new Date(),
            isActive: false,
            draftRevision: { increment: 1 },
            updatedById: userId,
          },
        });
        if (result.count === 0)
          throw new NotFoundException('Automation flow not found');
        await tx.automationSettings.updateMany({
          where: { pageId, defaultFlowId: flowId },
          data: { defaultFlowId: null, updatedById: userId },
        });
      },
    );
  }

  restoreFlow(pageId: string, flowId: string, userId: string) {
    return withAutomationPage(
      this.prisma,
      pageId,
      userId,
      AutomationPermissions.delete,
      'write',
      async (tx) => {
        const where = { id: flowId, pageId };
        const select = { ...flowSummary, archivedAt: true } as const;
        const flow = await tx.automationFlow.findFirst({ where, select });
        if (!flow) throw new NotFoundException('Automation flow not found');
        if (!flow.archivedAt) return flow;

        // Fence worker claims and reservations while retiring work for this flow.
        await tx.$queryRaw`
          SELECT id FROM automation_executions
          WHERE pageId = ${pageId} AND flowId = ${flowId}
            AND status IN ('QUEUED', 'RETRY_WAIT', 'RUNNING', 'NEEDS_REVIEW')
          FOR UPDATE`;
        const jobScope = { pageId, execution: { flowId } };
        const dispatching = await tx.automationJob.findFirst({
          where: { ...jobScope, status: 'DISPATCHING' },
          select: { id: true },
        });
        if (dispatching) {
          throw new ConflictException({
            code: 'AUTOMATION_FLOW_DISPATCH_IN_PROGRESS',
            message: 'Wait for the in-flight delivery to settle before restoring this flow',
          });
        }

        const now = new Date();
        await tx.automationJob.updateMany({
          where: { ...jobScope, status: { in: ['QUEUED', 'RETRY_WAIT'] } },
          data: { status: 'CANCELLED', lastErrorCode: 'FLOW_ARCHIVED', finishedAt: now },
        });
        await tx.automationExecution.updateMany({
          where: {
            pageId, flowId,
            status: { in: ['QUEUED', 'RETRY_WAIT', 'RUNNING'] },
            jobs: { none: { status: 'NEEDS_REVIEW' } },
          },
          data: {
            status: 'SKIPPED', outcomeCode: 'FLOW_ARCHIVED', finishedAt: now,
            leaseToken: null, leaseExpiresAt: null,
          },
        });
        await tx.automationSession.updateMany({
          where: { pageId, flowId, activeSlot: 1, status: 'RUNNING' },
          data: { status: 'CANCELLED', activeSlot: null, endedAt: now },
        });
        return tx.automationFlow.update({
          where,
          data: { archivedAt: null, isActive: false, updatedById: userId },
          select,
        });
      },
    );
  }

  getSettings(pageId: string, userId: string) {
    return withAutomationPage(
      this.prisma,
      pageId,
      userId,
      AutomationPermissions.view,
      'read',
      async (tx) => {
        const settings = await tx.automationSettings.findUnique({
          where: { pageId },
          select: settingsFields,
        });
        return (
          settings ?? {
            agentWelcomeEnabled: false,
            agentWelcomeMessageTemplate: null,
            pageId,
            enabled: false,
            pausedAt: null,
            defaultFlowId: null,
            updatedAt: null,
          }
        );
      },
    );
  }

  updateSettings(
    pageId: string,
    userId: string,
    input: UpdateAutomationSettingsDto,
  ) {
    return withAutomationPage(
      this.prisma,
      pageId,
      userId,
      AutomationPermissions.settings,
      'write',
      async (tx) => {
        if (
          input.enabled === undefined &&
          input.agentWelcomeEnabled === undefined &&
          input.agentWelcomeMessageTemplate === undefined &&
          input.paused === undefined &&
          input.defaultFlowId === undefined
        ) {
          throw new BadRequestException(
            'Provide at least one automation setting',
          );
        }
        if (input.defaultFlowId != null) {
          await activeFlow(tx, pageId, input.defaultFlowId);
          const eligible = await tx.automationFlow.findFirst({
            where: {
              pageId,
              id: input.defaultFlowId,
              archivedAt: null,
              isActive: true,
              publishedVersion: {
                is: {
                  sealedAt: { not: null },
                  triggers: { some: { kind: 'DEFAULT_REPLY' } },
                },
              },
            },
            select: { id: true },
          });
          if (!eligible)
            throw new ConflictException(
              'The default flow must be active with a published default reply',
            );
        }
        const existing = await tx.automationSettings.findUnique({
          where: { pageId },
          select: { pausedAt: true, agentWelcomeMessageTemplate: true },
        });
        if (input.agentWelcomeEnabled && !(input.agentWelcomeMessageTemplate ?? existing?.agentWelcomeMessageTemplate))
          throw new BadRequestException('Provide an agent welcome message template before enabling greetings');
        const pausedAt =
          input.paused === undefined
            ? undefined
            : input.paused
              ? (existing?.pausedAt ?? new Date())
              : null;
        const settings = {
          agentWelcomeEnabled: input.agentWelcomeEnabled,
          agentWelcomeMessageTemplate: input.agentWelcomeMessageTemplate,
          ...(input.enabled === undefined ? {} : { enabled: input.enabled }),
          ...(pausedAt === undefined ? {} : { pausedAt }),
          ...(input.defaultFlowId === undefined
            ? {}
            : { defaultFlowId: input.defaultFlowId }),
          updatedById: userId,
        };
        return tx.automationSettings.upsert({
          where: { pageId },
          create: { pageId, ...settings },
          update: settings,
          select: settingsFields,
        });
      },
    );
  }

  runtimeReadiness(pageId: string, userId: string) {
    return withAutomationPage(
      this.prisma,
      pageId,
      userId,
      AutomationPermissions.view,
      'read',
      async (tx) => {
        const page = await tx.facebookPage.findUnique({
          where: { id: pageId },
          select: readinessFields,
        });
        if (!page) throw new NotFoundException('Facebook Page not found');
        const settings = page.automationSettings;
        const globalEnabled = this.messengerScope?.configured ?? false;
        const testMode = this.messengerScope?.testMode ?? false;
        const blockers: string[] = [];
        if (!page.isActive || page.connectionStatus !== 'APPROVED')
          blockers.push('PAGE_NOT_ACTIVE_OR_APPROVED');
        if (!page.pageAccessTokenEncrypted)
          blockers.push('PAGE_CREDENTIAL_MISSING');
        if (!globalEnabled) blockers.push('GLOBAL_AUTOMATION_DISABLED');
        if (!settings?.enabled) blockers.push('PAGE_AUTOMATION_DISABLED');
        if (settings?.pausedAt) blockers.push('PAGE_AUTOMATION_PAUSED');
        if (testMode && page.metaPageId !== this.messengerScope?.testPageId)
          blockers.push('TEST_PAGE_EXCLUDED');
        const conversations = await tx.conversation.findMany({
          where: {
            pageId,
            status: 'OPEN',
            ...(testMode
              ? { id: { in: this.messengerScope?.testConversationIds ?? [] } }
              : {}),
          },
          select: {
            id: true,
            customerPsid: true,
            automationPausedAt: true,
            messages: {
              where: { senderType: 'CUSTOMER' },
              orderBy: { sentAt: 'desc' },
              take: 1,
              select: { sentAt: true },
            },
          },
          orderBy: { lastMessageAt: 'desc' },
          take: testMode ? 100 : 1000,
        });
        if (!conversations.some((c) => c.automationPausedAt === null))
          blockers.push('NO_ELIGIBLE_OPEN_CONVERSATIONS');
        const threadResults = await Promise.all(
          conversations.map(async (conversation) => {
            const lastInbound = conversation.messages[0]?.sentAt ?? null;
            let owner: string | null = null;
            if (lastInbound && !conversation.automationPausedAt &&
                (!testMode || page.metaPageId === this.messengerScope?.testPageId)) {
              const token = await this.messengerScope?.readinessThreadOwner(
                page.metaPageId,
                conversation.customerPsid,
              );
              owner =
                token?.status === 'MAIN_APP'
                  ? 'MAIN_APP'
                  : token?.status === 'OTHER_APP'
                    ? 'OTHER_APP'
                    : 'UNKNOWN';
            }
            return {
              conversationId: conversation.id,
              automationPaused: Boolean(conversation.automationPausedAt),
              standardWindowOpen: Boolean(
                lastInbound &&
                Date.now() - lastInbound.getTime() < 24 * 60 * 60 * 1000,
              ),
              threadOwner: owner,
            };
          }),
        );
        const ready =
          blockers.length === 0 &&
          threadResults.some(
            (item) =>
              item.standardWindowOpen && item.threadOwner === 'MAIN_APP',
          );
        if (
          !threadResults.some(
            (item) =>
              item.standardWindowOpen && item.threadOwner === 'MAIN_APP',
          )
        )
          blockers.push('NO_CONVERSATION_WITH_VERIFIED_MAIN_APP_OWNERSHIP');
        return {
          pageId,
          checkedAt: new Date().toISOString(),
          graphVersion: process.env.FACEBOOK_GRAPH_VERSION ?? null,
          globalEnabled,
          testMode,
          pageAutomationEnabled: Boolean(settings?.enabled),
          pagePaused: Boolean(settings?.pausedAt),
          ready,
          blockers,
          conversations: threadResults,
        };
      },
    );
  }
}
