import {
  ConflictException,
  Inject,
  Injectable,
  Logger,
  ServiceUnavailableException,
} from '@nestjs/common';
import { createHash, randomUUID } from 'node:crypto';
import { Prisma } from '../../../generated/prisma/client.js';
import { PrismaService } from '../../../database/prisma.service.js';
import { MessagingPolicyService } from '../../facebook/messaging/messaging-policy.service.js';
import { normalizeAutomationKeyword } from '../automation-draft.js';
import {
  AutomationRoutingService,
  chooseKeywordTrigger,
  type AutomationRoutingDecision,
} from '../automation-routing.service.js';

const EXECUTION_LEASE_MS = 30_000;
const MAX_STEPS_PER_CLAIM = 100;
const RETRY_BASE_MS = 1_000;
const DEFAULT_SESSION_IDLE_MINUTES = 15;
export const AUTOMATION_DELIVERY_ADAPTER = Symbol(
  'AUTOMATION_DELIVERY_ADAPTER',
);

export type DeliveryResult =
  | { kind: 'sent'; providerMessageId: string }
  | { kind: 'not_sent_retryable'; code: string }
  | { kind: 'not_sent_permanent'; code: string }
  | { kind: 'unknown'; code: string };

export type AutomationScope = { pageId: string; conversationIds?: string[] };

export interface AutomationDeliveryAdapter {
  ownsThread?(pageId: string, conversationId: string): Promise<boolean>;
  recordSent?(
    tx: Prisma.TransactionClient,
    input: Parameters<AutomationDeliveryAdapter['deliver']>[0],
    providerMessageId: string,
  ): Promise<string>;
  notifySent?(input: {
    pageId: string;
    conversationId: string;
    messageId: string;
  }): Promise<void>;
  deliver(input: {
    pageId: string;
    conversationId: string;
    executionId: bigint;
    stepKey: string;
    payload: Prisma.InputJsonValue;
    dispatch?: (start: () => Promise<Response>) => Promise<Response | null>;
  }): Promise<DeliveryResult>;
}

/** Simulates confirmed deliveries. It never calls Facebook or the Messenger API. */
@Injectable()
export class TestAutomationDeliveryAdapter implements AutomationDeliveryAdapter {
  async deliver(
    input: Parameters<AutomationDeliveryAdapter['deliver']>[0],
  ): Promise<DeliveryResult> {
    return {
      kind: 'sent' as const,
      providerMessageId: `test-delivery:${input.executionId}:${input.stepKey}`,
    };
  }
}

@Injectable()
export class DisabledAutomationDeliveryAdapter implements AutomationDeliveryAdapter {
  async deliver(): Promise<DeliveryResult> {
    return { kind: 'not_sent_permanent', code: 'LIVE_DELIVERY_NOT_CONFIGURED' };
  }
}

export type IntakeResult =
  | { duplicate: true; executionId: string }
  | {
      duplicate: false;
      executionId: string;
      status: 'QUEUED' | 'SKIPPED';
      outcomeCode: string | null;
    };

type GraphNode = { id: string; type: string; data?: Record<string, unknown> };
type GraphEdge = {
  source: string;
  target: string;
  sourceHandle?: string | null;
};
type FlowGraph = { nodes: GraphNode[]; edges: GraphEdge[] };

type WaitingChoice = { id: string; payload: string };
type WaitingState = {
  promptExecutionId?: string;
  kind: 'quick-replies' | 'buttons' | 'user-input';
  waitId: string;
  nodeId: string;
  attempts: number;
  options?: WaitingChoice[];
  variable?: string;
  pendingEventKey?: string;
};

const automationVariableKey = '__automation';
const maxInputAttempts = 3;
const maxUserInputLength = 1000;

function asObject(value: unknown): Record<string, unknown> | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
  return value as Record<string, unknown>;
}

function cloneVariables(
  value: Prisma.JsonValue | null,
): Record<string, unknown> {
  const parsed = asObject(value);
  return parsed ? structuredClone(parsed) : {};
}

function getWaitingState(value: Prisma.JsonValue | null): WaitingState | null {
  const variables = asObject(value);
  const meta = asObject(variables?.[automationVariableKey]);
  const waiting = asObject(meta?.waiting);
  if (
    !waiting ||
    !['quick-replies', 'buttons', 'user-input'].includes(
      String(waiting.kind),
    ) ||
    typeof waiting.waitId !== 'string' ||
    typeof waiting.nodeId !== 'string' ||
    !Number.isInteger(waiting.attempts)
  ) {
    return null;
  }
  return waiting as unknown as WaitingState;
}

function setWaitingState(
  variables: Record<string, unknown>,
  waiting: WaitingState | null,
) {
  const meta = asObject(variables[automationVariableKey]) ?? {};
  if (waiting) meta.waiting = waiting;
  else delete meta.waiting;
  variables[automationVariableKey] = meta;
}

function interactionPayload(input: {
  pageId: string;
  conversationId: string;
  sessionId: string;
  versionNo: number;
  nodeId: string;
  optionId: string;
  waitId: string;
}) {
  const body = JSON.stringify(input);
  const encoded = Buffer.from(body).toString('base64url');
  const signature = createHash('sha256').update(body).digest('hex');
  const payload = `automation:v1:${encoded}:${signature}`;
  if (payload.length > 1000) throw new Error('INTERACTION_PAYLOAD_TOO_LONG');
  return payload;
}

function interactionOptionId(
  payload: string,
  expected: Omit<Parameters<typeof interactionPayload>[0], 'optionId'>,
): string | null {
  const parts = payload.split(':');
  if (parts.length !== 4 || parts[0] !== 'automation' || parts[1] !== 'v1')
    return null;
  let body: string;
  let claims: unknown;
  try {
    body = Buffer.from(parts[2], 'base64url').toString('utf8');
    claims = JSON.parse(body);
  } catch {
    return null;
  }
  const record = asObject(claims);
  const signature = createHash('sha256').update(body).digest('hex');
  if (
    !record ||
    signature !== parts[3] ||
    record.pageId !== expected.pageId ||
    record.conversationId !== expected.conversationId ||
    record.sessionId !== expected.sessionId ||
    record.versionNo !== expected.versionNo ||
    record.nodeId !== expected.nodeId ||
    record.waitId !== expected.waitId ||
    typeof record.optionId !== 'string'
  ) {
    return null;
  }
  return record.optionId;
}

function validUserInput(value: string) {
  const trimmed = value.trim();
  return Boolean(
    trimmed &&
    [...trimmed].length <= maxUserInputLength &&
    !/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/u.test(trimmed),
  )
    ? trimmed
    : null;
}

@Injectable()
export class AutomationExecutionService {
  private readonly logger = new Logger(AutomationExecutionService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly routing: AutomationRoutingService,
    private readonly messengerPolicy: MessagingPolicyService,
    @Inject(AUTOMATION_DELIVERY_ADAPTER)
    private readonly delivery: AutomationDeliveryAdapter,
  ) {}

  private sessionDeadline(now: Date, direction = 1) {
    const configured = Number(
      process.env.MESSENGER_AUTOMATION_SESSION_IDLE_MINUTES,
    );
    const minutes =
      Number.isInteger(configured) && configured > 0 && configured <= 1440
        ? configured
        : DEFAULT_SESSION_IDLE_MINUTES;
    return new Date(now.getTime() + direction * minutes * 60_000);
  }

  private idleSessions(now: Date): Prisma.AutomationSessionWhereInput {
    return {
      status: 'RUNNING',
      activeSlot: 1,
      conversation: { automationPausedAt: null },
      OR: [
        { expiresAt: { lte: now } },
        { expiresAt: null, updatedAt: { lte: this.sessionDeadline(now, -1) } },
      ],
    };
  }

  private async hasPendingDelivery(
    tx: Prisma.TransactionClient,
    pageId: string,
    conversationId: string,
  ) {
    return Boolean(
      await tx.automationExecution.findFirst({
        where: {
          pageId,
          conversationId,
          OR: [
            {
              status: {
                in: ['QUEUED', 'RUNNING', 'RETRY_WAIT', 'NEEDS_REVIEW'],
              },
            },
            {
              jobs: {
                some: { status: { in: ['DISPATCHING', 'NEEDS_REVIEW'] } },
              },
            },
          ],
        },
        select: { id: true },
      }),
    );
  }

  // The caller holds the conversation lock used by intake, dispatch and handover.
  private async expireIdleSession(
    tx: Prisma.TransactionClient,
    pageId: string,
    conversationId: string,
    now: Date,
  ): Promise<'none' | 'expired' | 'pending'> {
    const where = { ...this.idleSessions(now), pageId, conversationId };
    const session = await tx.automationSession.findFirst({
      where,
      select: { id: true },
    });
    if (!session) return 'none';
    if (await this.hasPendingDelivery(tx, pageId, conversationId))
      return 'pending';
    await tx.automationSession.update({
      where: { id: session.id },
      data: { status: 'EXPIRED', activeSlot: null, endedAt: now },
    });
    return 'expired';
  }

  async expireIdleSessions(scope: AutomationScope, now = new Date()) {
    const sessions = await this.prisma.automationSession.findMany({
      where: {
        ...this.idleSessions(now),
        pageId: scope.pageId,
        ...(scope.conversationIds && {
          conversationId: { in: scope.conversationIds },
        }),
        executions: {
          none: {
            status: { in: ['QUEUED', 'RUNNING', 'RETRY_WAIT', 'NEEDS_REVIEW'] },
          },
        },
      },
      select: { pageId: true, conversationId: true },
      orderBy: { expiresAt: 'asc' },
      take: 20,
    });
    for (const { pageId, conversationId } of sessions) {
      await this.prisma.$transaction(
        async (tx) => {
          await tx.$queryRaw`SELECT id FROM conversations WHERE pageId = ${pageId} AND id = ${conversationId} FOR UPDATE`;
          await this.expireIdleSession(tx, pageId, conversationId, now);
        },
        { isolationLevel: 'ReadCommitted' },
      );
    }
  }

  private cancelSession(tx: Prisma.TransactionClient, id: string, now: Date) {
    return tx.automationSession.update({
      where: { id },
      data: { status: 'CANCELLED', activeSlot: null, endedAt: now },
    });
  }

  private async restartRoute(
    tx: Prisma.TransactionClient,
    pageId: string,
    flowId: string,
    session: { id: string; variables: Prisma.JsonValue | null },
  ): Promise<AutomationRoutingDecision> {
    const flow = await tx.automationFlow.findFirst({
      where: {
        id: flowId,
        pageId,
        isActive: true,
        archivedAt: null,
        publishedVersion: { is: { sealedAt: { not: null } } },
      },
      select: {
        publishedVersion: {
          select: {
            number: true,
            triggers: {
              orderBy: [{ priority: 'desc' }, { id: 'asc' }],
              select: {
                id: true,
                entryNodeId: true,
                kind: true,
                flowId: true,
                versionNo: true,
                keyword: true,
                matchMode: true,
                priority: true,
              },
            },
          },
        },
      },
    });
    const version = flow?.publishedVersion;
    if (!version?.triggers.length) return { kind: 'skip', reason: 'NO_MATCH' };
    const preferred = asObject(
      asObject(session.variables)?.[automationVariableKey],
    )?.entryNodeId;
    let trigger = version.triggers.find(
      (item) => item.entryNodeId === preferred,
    );
    if (!trigger && version.triggers.length > 1) {
      // Legacy sessions may lack an entry ID, and a new version may change its entry node.
      const original = await tx.automationExecution.findFirst({
        where: {
          pageId,
          sessionId: session.id,
          inboundMessageId: { not: null },
        },
        orderBy: { id: 'asc' },
        select: { inboundMessage: { select: { text: true } } },
      });
      const match = chooseKeywordTrigger(
        original?.inboundMessage?.text ?? '',
        version.triggers.filter((rule) => rule.kind === 'KEYWORD'),
      );
      trigger =
        version.triggers.find((rule) => rule.id === match?.id) ??
        version.triggers.find((rule) => rule.kind === 'DEFAULT_REPLY');
    }
    trigger ??= version.triggers[0];
    return {
      kind: 'route',
      source: 'keyword',
      flowId,
      versionNo: version.number,
      triggerId: trigger.id,
      entryNodeId: trigger.entryNodeId,
    };
  }

  async acceptEvent(
    input: {
      pageId: string;
      conversationId: string;
      source: 'MESSENGER_MESSAGE' | 'MESSENGER_POSTBACK';
      eventId: string;
      inboundMessageId?: string;
      postbackPayload?: string;
      messageText?: string;
      sourceTimestamp: Date;
    },
    transaction?: Prisma.TransactionClient,
  ): Promise<IntakeResult> {
    const db = transaction ?? this.prisma;
    if (!input.eventId || input.eventId.length > 191)
      throw new ConflictException('Invalid inbound event identifier');
    const eventKey = createHash('sha256').update(input.eventId).digest('hex');
    const existing = await db.automationExecution.findFirst({
      where: { pageId: input.pageId, source: input.source, eventKey },
      select: { id: true },
    });
    if (existing)
      return { duplicate: true, executionId: existing.id.toString() };
    if (input.source === 'MESSENGER_MESSAGE' && !input.inboundMessageId)
      throw new ConflictException(
        'Messenger message intake requires its stored message',
      );
    if (input.source === 'MESSENGER_POSTBACK' && !input.postbackPayload)
      throw new ConflictException(
        'Messenger postback intake requires a payload',
      );

    let storedMessageText = '';
    if (input.inboundMessageId) {
      const storedMessage = await db.message.findFirst({
        where: {
          id: input.inboundMessageId,
          conversationId: input.conversationId,
        },
        select: { metaMessageId: true, senderType: true, text: true },
      });
      if (
        !storedMessage ||
        storedMessage.senderType !== 'CUSTOMER' ||
        storedMessage.metaMessageId !== input.eventId
      ) {
        throw new ConflictException(
          'Messenger event must reference its matching stored customer message',
        );
      }
      storedMessageText = storedMessage.text ?? '';
    }

    const accept = async (
      tx: Prisma.TransactionClient,
    ): Promise<IntakeResult> => {
      await tx.$queryRaw`SELECT id FROM conversations WHERE pageId = ${input.pageId} AND id = ${input.conversationId} FOR UPDATE`;
      const duplicate = await tx.automationExecution.findFirst({
        where: { pageId: input.pageId, source: input.source, eventKey },
        select: { id: true },
      });
      if (duplicate)
        return { duplicate: true, executionId: duplicate.id.toString() };

      const [page, conversation] = await Promise.all([
        tx.facebookPage.findUnique({
          where: { id: input.pageId },
          select: {
            isActive: true,
            connectionStatus: true,
            automationSettings: true,
          },
        }),
        tx.conversation.findFirst({
          where: { id: input.conversationId, pageId: input.pageId },
          select: {
            id: true,
            status: true,
            automationEpoch: true,
            automationPausedAt: true,
          },
        }),
      ]);
      if (!page || !conversation)
        throw new ConflictException('Page or conversation scope is invalid');
      const settings = page.automationSettings;
      const now = new Date();
      const expiration = await this.expireIdleSession(
        tx,
        input.pageId,
        input.conversationId,
        now,
      );
      const textEvent =
        input.source === 'MESSENGER_MESSAGE' && !input.postbackPayload;
      const command = textEvent
        ? normalizeAutomationKeyword(storedMessageText)
        : '';
      const routeInput = {
        pageId: input.pageId,
        conversationId: input.conversationId,
        message: textEvent ? storedMessageText : '',
        existingSessionOnly: !textEvent,
      };
      let routing = await this.routing.route(routeInput, tx);
      const hold = await tx.automationSession.findFirst({
        where: {
          pageId: input.pageId,
          conversationId: input.conversationId,
          activeSlot: 1,
          status: { in: ['PAUSED', 'HUMAN_HANDOVER'] },
        },
        select: { id: true },
      });
      let routeAllowed =
        routing.kind === 'route' &&
        page.isActive &&
        page.connectionStatus === 'APPROVED' &&
        conversation.status === 'OPEN' &&
        !conversation.automationPausedAt &&
        Boolean(settings?.enabled && !settings.pausedAt) &&
        !hold;
      let inputRejection: string | null =
        expiration === 'pending' ? 'SESSION_EXPIRATION_PENDING' : null;
      if (
        !textEvent &&
        (expiration === 'expired' ||
          (routing.kind === 'skip' && routing.reason === 'NO_MATCH'))
      )
        inputRejection = 'STALE_INTERACTION';
      let replacedSessionId: string | undefined;
      let sessionId: string | null = null;
      let flowId: string | null = null;
      let versionNo: number | null = null;
      if (routeAllowed && !inputRejection && routing.kind === 'route') {
        flowId = routing.flowId;
        versionNo = routing.versionNo;
        if (routing.source === 'existing_session') {
          const session = await tx.automationSession.findFirst({
            where: {
              pageId: input.pageId,
              conversationId: input.conversationId,
              activeSlot: 1,
              status: 'RUNNING',
              flowId,
              versionNo,
            },
            select: {
              id: true,
              variables: true,
              expiresAt: true,
              updatedAt: true,
            },
          });
          sessionId = session?.id ?? null;
          const waiting = getWaitingState(session?.variables ?? null);
          if (
            session &&
            (command === 'cancel' ||
              command === 'restart' ||
              (command && waiting && waiting.kind !== 'user-input'))
          ) {
            const next =
              command === 'cancel'
                ? null
                : command === 'restart'
                  ? await this.restartRoute(tx, input.pageId, flowId, session)
                  : await this.routing.route(
                      { ...routeInput, ignoreRunningSession: true },
                      tx,
                    );
            // Unmatched text inside the selected default should repeat its choices.
            const switchRoute =
              next?.kind === 'route' &&
              (next.source !== 'default_reply' || next.flowId !== flowId);
            if (command === 'cancel' || command === 'restart' || switchRoute) {
              if (
                await this.hasPendingDelivery(
                  tx,
                  input.pageId,
                  input.conversationId,
                )
              ) {
                inputRejection = 'SESSION_DELIVERY_PENDING';
              } else if (command === 'cancel') {
                await this.cancelSession(tx, session.id, now);
                inputRejection = 'SESSION_CANCELLED';
              } else if (next?.kind === 'route') {
                replacedSessionId = session.id;
                routing = next;
              } else {
                inputRejection = 'SESSION_RESTART_UNAVAILABLE';
              }
            }
          }
          if (session && waiting && !replacedSessionId && !inputRejection) {
            let validInteraction = false;
            if (waiting.pendingEventKey) {
              inputRejection = 'INTERACTION_ALREADY_PENDING';
            } else if (waiting.kind === 'user-input') {
              if (input.source !== 'MESSENGER_MESSAGE' || input.postbackPayload)
                inputRejection = 'UNRELATED_INTERACTION';
              else
                validInteraction = Boolean(validUserInput(storedMessageText));
            } else if (textEvent) {
              // Non-keyword text is an invalid choice. The execution will resend the prompt.
            } else if (
              input.source !== 'MESSENGER_POSTBACK' ||
              !input.postbackPayload
            ) {
              inputRejection = 'UNRELATED_INTERACTION';
            } else {
              const optionId = interactionOptionId(input.postbackPayload, {
                pageId: input.pageId,
                conversationId: input.conversationId,
                sessionId: session.id,
                versionNo,
                nodeId: waiting.nodeId,
                waitId: waiting.waitId,
              });
              if (
                !optionId ||
                !waiting.options?.some(
                  (option) =>
                    option.id === optionId &&
                    option.payload === input.postbackPayload,
                )
              ) {
                inputRejection = 'INVALID_INTERACTION';
              } else validInteraction = true;
            }
            if (!inputRejection) {
              const variables = cloneVariables(session.variables);
              setWaitingState(variables, {
                ...waiting,
                pendingEventKey: eventKey,
              });
              await tx.automationSession.update({
                where: { id: session.id },
                data: {
                  variables: variables as Prisma.InputJsonValue,
                  expiresAt: validInteraction
                    ? this.sessionDeadline(now)
                    : (session.expiresAt ??
                      this.sessionDeadline(session.updatedAt)),
                },
              });
            }
          } else if (sessionId && !waiting && !textEvent) {
            inputRejection = 'STALE_INTERACTION';
          }
        }
        if (routing.kind === 'route' && routing.source !== 'existing_session') {
          flowId = routing.flowId;
          versionNo = routing.versionNo;
          sessionId = null;
          if (!textEvent) inputRejection = 'STALE_INTERACTION';
          else if (
            !replacedSessionId &&
            (command === 'cancel' || command === 'restart')
          )
            inputRejection = 'NO_SESSION_TO_CONTROL';
          const current = await tx.automationFlow.findFirst({
            where: {
              id: flowId,
              pageId: input.pageId,
              isActive: true,
              archivedAt: null,
              publishedVersionNo: versionNo,
              publishedVersion: { is: { sealedAt: { not: null } } },
              // The configured default can change independently of flow activation.
              ...(routing.source === 'default_reply' && {
                page: { automationSettings: { is: { defaultFlowId: flowId } } },
              }),
            },
            select: { id: true },
          });
          if (current && !inputRejection) {
            if (replacedSessionId)
              await this.cancelSession(tx, replacedSessionId, now);
            const session = await tx.automationSession.create({
              data: {
                pageId: input.pageId,
                conversationId: input.conversationId,
                flowId,
                versionNo,
                status: 'RUNNING',
                activeSlot: 1,
                currentNodeId: routing.entryNodeId,
                variables: {
                  [automationVariableKey]: { entryNodeId: routing.entryNodeId },
                },
                expiresAt: this.sessionDeadline(now),
              },
              select: { id: true },
            });
            sessionId = session.id;
          }
        }
        if (inputRejection) routeAllowed = false;
        if (!sessionId) {
          flowId = null;
          versionNo = null;
        }
      }
      if (
        !inputRejection &&
        textEvent &&
        routing.kind === 'skip' &&
        routing.reason === 'NO_MATCH' &&
        (command === 'cancel' || command === 'restart')
      )
        inputRejection = 'NO_SESSION_TO_CONTROL';
      const queued = routeAllowed && !inputRejection && sessionId !== null;
      const result = await tx.automationExecution.create({
        data: {
          pageId: input.pageId,
          conversationId: input.conversationId,
          sessionId,
          flowId,
          versionNo,
          source: input.source,
          eventKey,
          inboundMessageId: input.inboundMessageId,
          actionPayload: input.postbackPayload ?? null,
          sourceTimestamp: input.sourceTimestamp,
          pageEpoch: settings?.runEpoch ?? 0n,
          conversationEpoch: conversation.automationEpoch,
          status: queued ? 'QUEUED' : 'SKIPPED',
          outcomeCode: queued
            ? null
            : (inputRejection ??
              (routing.kind === 'skip'
                ? routing.reason
                : conversation.status !== 'OPEN'
                  ? 'CONVERSATION_CLOSED'
                  : 'ROUTE_NO_LONGER_ELIGIBLE')),
          finishedAt: queued ? null : new Date(),
        },
        select: { id: true, status: true, outcomeCode: true },
      });
      return {
        duplicate: false,
        executionId: result.id.toString(),
        status: result.status as 'QUEUED' | 'SKIPPED',
        outcomeCode: result.outcomeCode,
      };
    };
    if (transaction) return accept(transaction);
    try {
      return await this.prisma.$transaction(accept, {
        isolationLevel: 'ReadCommitted',
      });
    } catch (error) {
      const racedDuplicate = await this.findReceipt(
        input.pageId,
        input.source,
        eventKey,
      );
      if (racedDuplicate)
        return { duplicate: true, executionId: racedDuplicate.id.toString() };
      throw error;
    }
  }

  async runNext(
    scope?: AutomationScope,
  ): Promise<{ executionId: string; status: string } | null> {
    const claim = await this.claimExecution(scope);
    if (!claim) return null;
    if (!claim.leaseToken)
      return { executionId: claim.id.toString(), status: 'SKIPPED' };
    try {
      await this.executeClaim(claim.id, claim.leaseToken);
      const final = await this.prisma.automationExecution.findUnique({
        where: { id: claim.id },
        select: { status: true },
      });
      return {
        executionId: claim.id.toString(),
        status: final?.status ?? 'UNKNOWN',
      };
    } catch (error) {
      this.logger.error(
        JSON.stringify({
          event: 'automation.execution.failed',
          executionId: claim.id.toString(),
          reason: safeCode(error),
        }),
      );
      await this.failFenced(claim.id, claim.leaseToken, safeCode(error));
      return { executionId: claim.id.toString(), status: 'FAILED' };
    }
  }

  async recoverExpiredLeases(
    now = new Date(),
    scope?: AutomationScope,
  ): Promise<number> {
    const expired = await this.prisma.automationExecution.findMany({
      where: {
        status: 'RUNNING',
        leaseExpiresAt: { lte: now },
        ...(scope && {
          pageId: scope.pageId,
          ...(scope.conversationIds && {
            conversationId: { in: scope.conversationIds },
          }),
        }),
      },
      select: { id: true, pageId: true, sessionId: true },
      take: 100,
      orderBy: { id: 'asc' },
    });
    let recovered = 0;
    for (const row of expired) {
      const count = await this.prisma.$transaction(async (tx) => {
        const [expiredExecution] = await tx.$queryRaw<Array<{ id: bigint }>>`
          SELECT id FROM automation_executions
          WHERE id = ${row.id} AND status = 'RUNNING' AND leaseExpiresAt <= ${now}
          FOR UPDATE`;
        if (!expiredExecution) return 0;
        const jobs = await tx.automationJob.findMany({
          where: {
            pageId: row.pageId,
            executionId: row.id,
            status: 'DISPATCHING',
          },
          select: { id: true, dispatchToken: true },
        });
        for (const job of jobs) {
          await tx.automationJob.updateMany({
            where: {
              id: job.id,
              status: 'DISPATCHING',
              dispatchToken: job.dispatchToken,
            },
            data: {
              status: 'NEEDS_REVIEW',
              dispatchOutcome: 'UNKNOWN',
              lastErrorCode: 'WORKER_LEASE_EXPIRED',
            },
          });
        }
        const unresolved = jobs.length > 0;
        if (unresolved && row.sessionId) {
          await tx.automationSession.updateMany({
            where: { id: row.sessionId, status: 'RUNNING', activeSlot: 1 },
            data: { status: 'HUMAN_HANDOVER', pausedAt: new Date() },
          });
        }
        const result = await tx.automationExecution.updateMany({
          where: {
            id: row.id,
            pageId: row.pageId,
            status: 'RUNNING',
            leaseExpiresAt: { lte: now },
          },
          data: {
            status: unresolved ? 'NEEDS_REVIEW' : 'RETRY_WAIT',
            outcomeCode: unresolved
              ? 'OUTBOUND_RESULT_UNKNOWN'
              : 'WORKER_LEASE_EXPIRED',
            availableAt: now,
            leaseToken: null,
            leaseExpiresAt: null,
          },
        });
        return result.count;
      });
      recovered += count;
    }
    return recovered;
  }

  async conversationAutomationStatus(
    pageId: string,
    conversationId: string,
    db: Prisma.TransactionClient = this.prisma,
  ) {
    const conversation = await db.conversation.findUniqueOrThrow({
      where: { pageId_id: { pageId, id: conversationId } },
      select: {
        automationPausedAt: true,
        automationSessions: {
          where: { activeSlot: 1 },
          select: { status: true, pausedAt: true },
        },
      },
    });
    const session = conversation.automationSessions[0];
    const held =
      session?.status === 'HUMAN_HANDOVER' || session?.status === 'PAUSED';
    return {
      pageId,
      conversationId,
      paused: Boolean(conversation.automationPausedAt) || held,
      pausedAt:
        conversation.automationPausedAt ??
        (held ? (session?.pausedAt ?? null) : null),
    };
  }

  async setHumanHandover(
    pageId: string,
    conversationId: string,
    enabled: boolean,
  ) {
    return this.prisma.$transaction(
      (tx) =>
        this.setHandoverInTransaction(tx, pageId, conversationId, enabled),
      { isolationLevel: 'ReadCommitted' },
    );
  }

  async setHandoverInTransaction(
    tx: Prisma.TransactionClient,
    pageId: string,
    conversationId: string,
    enabled: boolean,
  ) {
    const [conversation] = await tx.$queryRaw<
      Array<{ status: string; automationPausedAt: Date | null }>
    >`SELECT status, automationPausedAt FROM conversations WHERE pageId = ${pageId} AND id = ${conversationId} FOR UPDATE`;
    if (!conversation || conversation.status !== 'OPEN')
      throw new ConflictException('Conversation is no longer open');
    const current = await tx.automationSession.findFirst({
      where: { pageId, conversationId, activeSlot: 1 },
      select: { id: true, status: true },
    });
    const held =
      current?.status === 'HUMAN_HANDOVER' || current?.status === 'PAUSED';
    const state = () =>
      this.conversationAutomationStatus(pageId, conversationId, tx);
    if (!enabled && !conversation.automationPausedAt && !held)
      return { changed: false, state: await state() };
    if (!enabled) {
      const claim = await tx.agentClaim.findFirst({
        where: { pageId, conversationId, activeSlot: 1 },
      });
      if (claim) {
        // A send may have left the process. Never retry it or immediately
        // reopen the bot while the standard Send API request is in flight.
        const sending = claim.welcomeStatus === 'DISPATCHING';
        if (sending && Date.now() - claim.updatedAt.getTime() < 60_000)
          throw new ConflictException(
            'Agent welcome delivery is still in progress',
          );
        await tx.agentClaim.update({
          where: { id: claim.id },
          data: {
            activeSlot: null,
            ...(sending ? { welcomeStatus: 'NEEDS_REVIEW' as const } : {}),
            ...(claim.welcomeStatus === 'PENDING'
              ? { welcomeStatus: 'SKIPPED' as const }
              : {}),
          },
        });
        await tx.conversation.updateMany({
          where: { id: conversationId, pageId, assignedAgentId: claim.agentId },
          data: { assignedAgentId: null },
        });
      }
      const blocked = await tx.automationExecution.findFirst({
        where: {
          pageId,
          conversationId,
          OR: [
            { status: { in: ['RUNNING', 'NEEDS_REVIEW'] } },
            {
              jobs: {
                some: { status: { in: ['DISPATCHING', 'NEEDS_REVIEW'] } },
              },
            },
          ],
        },
        select: { id: true },
      });
      if (blocked)
        throw new ConflictException({
          message: 'Automation delivery is still running or needs review',
          code: 'AUTOMATION_DELIVERY_UNRESOLVED',
        });
    }
    const changedPause = await tx.conversation.updateMany({
      where: {
        id: conversationId,
        pageId,
        ...(enabled ? { automationPausedAt: null } : {}),
      },
      data: {
        automationPausedAt: enabled ? new Date() : null,
        automationEpoch: { increment: 1 },
      },
    });
    const changeSession =
      current && (enabled ? current.status !== 'HUMAN_HANDOVER' : held);
    if (changeSession) {
      await tx.automationSession.update({
        where: { id: current.id },
        data: enabled
          ? { status: 'HUMAN_HANDOVER', pausedAt: new Date() }
          : { status: 'CANCELLED', activeSlot: null, endedAt: new Date() },
      });
    }
    return {
      changed: changedPause.count > 0 || Boolean(changeSession),
      state: await state(),
    };
  }

  private async findReceipt(
    pageId: string,
    source: 'MESSENGER_MESSAGE' | 'MESSENGER_POSTBACK',
    eventKey: string,
  ) {
    return this.prisma.automationExecution.findFirst({
      where: { pageId, source, eventKey },
      select: { id: true },
    });
  }

  private async claimExecution(scope?: AutomationScope) {
    return this.prisma.$transaction(
      async (tx) => {
        if (scope?.conversationIds && !scope.conversationIds.length)
          return null;
        const scopeFilter = scope
          ? Prisma.sql`AND e.pageId = ${scope.pageId}${scope.conversationIds ? Prisma.sql` AND e.conversationId IN (${Prisma.join(scope.conversationIds)})` : Prisma.empty}`
          : Prisma.empty;
        const candidates = await tx.$queryRaw<
          Array<{ id: bigint; eligible: bigint | number | boolean }>
        >`
        SELECT e.id, EXISTS (
          SELECT 1 FROM facebook_pages p
          JOIN automation_settings a ON a.pageId = p.id
          JOIN conversations c ON c.pageId = p.id
          WHERE p.id = e.pageId AND c.id = e.conversationId
            AND p.isActive = 1 AND p.connectionStatus = 'APPROVED' AND c.status = 'OPEN'
            AND c.automationPausedAt IS NULL AND a.enabled = 1 AND a.pausedAt IS NULL
            AND a.runEpoch = e.pageEpoch AND c.automationEpoch = e.conversationEpoch
            AND NOT EXISTS (
              SELECT 1 FROM automation_sessions s
              WHERE s.pageId = e.pageId AND s.conversationId = e.conversationId
                AND s.activeSlot = 1 AND s.status IN ('PAUSED', 'HUMAN_HANDOVER')
            )
        ) AS eligible FROM automation_executions e
        WHERE e.status IN ('QUEUED', 'RETRY_WAIT') AND e.availableAt <= UTC_TIMESTAMP(3)
          ${scopeFilter}
          AND NOT EXISTS (
            SELECT 1 FROM automation_executions earlier
            WHERE earlier.pageId = e.pageId AND earlier.conversationId = e.conversationId
              AND earlier.id < e.id AND earlier.status IN ('QUEUED','RUNNING','RETRY_WAIT','NEEDS_REVIEW')
          )
        ORDER BY e.availableAt, e.id LIMIT 1 FOR UPDATE SKIP LOCKED`;
        const candidate = candidates[0];
        if (!candidate) return null;
        const { id } = candidate;
        if (!candidate.eligible) {
          await tx.automationJob.updateMany({
            where: {
              executionId: id,
              status: { in: ['QUEUED', 'RETRY_WAIT'] },
            },
            data: {
              status: 'CANCELLED',
              lastErrorCode: 'EXECUTION_BECAME_INELIGIBLE',
              finishedAt: new Date(),
            },
          });
          await tx.automationExecution.update({
            where: { id },
            data: {
              status: 'SKIPPED',
              outcomeCode: 'EXECUTION_BECAME_INELIGIBLE',
              finishedAt: new Date(),
            },
          });
          return { id, leaseToken: null };
        }
        const leaseToken = randomUUID();
        const result = await tx.automationExecution.updateMany({
          where: {
            id,
            status: { in: ['QUEUED', 'RETRY_WAIT'] },
            availableAt: { lte: new Date() },
          },
          data: {
            status: 'RUNNING',
            leaseToken,
            leaseExpiresAt: new Date(Date.now() + EXECUTION_LEASE_MS),
            startedAt: new Date(),
          },
        });
        return result.count ? { id, leaseToken } : null;
      },
      { isolationLevel: 'ReadCommitted' },
    );
  }

  private async executeClaim(executionId: bigint, leaseToken: string) {
    const execution = await this.prisma.automationExecution.findFirst({
      where: { id: executionId, status: 'RUNNING', leaseToken },
      include: {
        session: true,
        version: true,
        inboundMessage: { select: { text: true } },
        conversation: { select: { status: true } },
      },
    });
    if (
      !execution?.session ||
      !execution.version ||
      !execution.version.sealedAt
    )
      throw new Error('PINNED_VERSION_MISSING');
    if (execution.session.status !== 'RUNNING') {
      await this.prisma.automationExecution.updateMany({
        where: { id: executionId, status: 'RUNNING', leaseToken },
        data: {
          status: 'SKIPPED',
          outcomeCode: 'SESSION_NOT_RUNNING',
          finishedAt: new Date(),
          leaseToken: null,
          leaseExpiresAt: null,
        },
      });
      return;
    }
    const graph = execution.version.graph as unknown as FlowGraph;
    const nodes = new Map(graph.nodes.map((node) => [node.id, node]));
    let currentNodeId = execution.session.currentNodeId;
    let sessionVariables = execution.session.variables;
    const inputText =
      execution.source === 'MESSENGER_MESSAGE'
        ? (execution.inboundMessage?.text ?? '')
        : (execution.actionPayload ?? '');

    for (let step = 0; step < MAX_STEPS_PER_CLAIM; step++) {
      if (!currentNodeId) throw new Error('CURRENT_NODE_MISSING');
      const node = nodes.get(currentNodeId);
      if (!node) throw new Error('CURRENT_NODE_NOT_IN_PINNED_GRAPH');
      if (!(await this.stillEligible(executionId, leaseToken))) {
        await this.skipFenced(
          executionId,
          leaseToken,
          'EXECUTION_BECAME_INELIGIBLE',
        );
        return;
      }
      const outgoing = graph.edges.filter((edge) => edge.source === node.id);
      const waiting = getWaitingState(sessionVariables);
      if (waiting && waiting.nodeId !== node.id) {
        throw new Error('WAITING_NODE_MISMATCH');
      }
      if (waiting && waiting.promptExecutionId !== executionId.toString()) {
        const resumed = await this.resumeWaitingInput({
          execution,
          waiting,
          variables: sessionVariables,
          inputText,
          outgoing,
          executionId,
          leaseToken,
          prompt: node.data?.prompt as string | undefined,
          options: node.data?.options as
            Array<{ id: string; label: string }> | undefined,
        });
        if (resumed.kind === 'finished') return;
        currentNodeId = resumed.nodeId;
        sessionVariables = resumed.variables as Prisma.JsonValue;
        continue;
      }
      if (node.type === 'start') {
        currentNodeId = outgoing[0]?.target ?? null;
        await this.updateSessionNode(
          execution.sessionId!,
          leaseToken,
          executionId,
          currentNodeId,
        );
        continue;
      }
      if (node.type === 'condition') {
        const data = node.data ?? {};
        const keyword =
          typeof data.keyword === 'string'
            ? normalizeAutomationKeyword(data.keyword)
            : '';
        const text = normalizeAutomationKeyword(inputText);
        const matched =
          data.matchMode === 'EXACT'
            ? text === keyword
            : text.includes(keyword);
        currentNodeId =
          outgoing.find(
            (edge) => edge.sourceHandle === (matched ? 'true' : 'false'),
          )?.target ?? null;
        await this.updateSessionNode(
          execution.sessionId!,
          leaseToken,
          executionId,
          currentNodeId,
        );
        continue;
      }
      if (node.type === 'text') {
        const message = this.interpolate(node.data?.text, sessionVariables);
        const outcome = await this.processReplyJob({
          executionId,
          leaseToken,
          pageId: execution.pageId,
          conversationId: execution.conversationId,
          sessionId: execution.sessionId!,
          stepKey: node.id,
          payload: { type: 'text', text: message },
        });
        if (outcome === 'yield') return;
        currentNodeId = outgoing[0]?.target ?? null;
        if (!currentNodeId) {
          await this.finishSession(
            execution.sessionId!,
            executionId,
            leaseToken,
            node.id,
          );
          return;
        }
        await this.updateSessionNode(
          execution.sessionId!,
          leaseToken,
          executionId,
          currentNodeId,
        );
        continue;
      }
      if (node.type === 'media') {
        const outcome = await this.processReplyJob({
          executionId,
          leaseToken,
          pageId: execution.pageId,
          conversationId: execution.conversationId,
          sessionId: execution.sessionId!,
          stepKey: node.id,
          payload: {
            type: 'media',
            mediaType: node.data?.mediaType as string,
            ...(typeof node.data?.mediaId === 'string'
              ? { mediaId: node.data.mediaId }
              : { url: node.data?.url as string }),
          },
        });
        if (outcome === 'yield') return;
        currentNodeId = outgoing[0]?.target ?? null;
        if (!currentNodeId) {
          await this.finishSession(
            execution.sessionId!,
            executionId,
            leaseToken,
            node.id,
          );
          return;
        }
        await this.updateSessionNode(
          execution.sessionId!,
          leaseToken,
          executionId,
          currentNodeId,
        );
        continue;
      }
      if (node.type === 'quick-replies' || node.type === 'buttons') {
        const data = node.data!;
        const waitId = createHash('sha256')
          .update(
            `${execution.pageId}:${execution.conversationId}:${execution.sessionId}:${execution.versionNo}:${node.id}:${execution.eventKey}`,
          )
          .digest('hex')
          .slice(0, 32);
        const options = data.options as { id: string; label: string }[];
        const choices = options.map(({ id, label }) => ({
          id,
          label,
          payload: interactionPayload({
            pageId: execution.pageId,
            conversationId: execution.conversationId,
            sessionId: execution.sessionId!,
            versionNo: execution.versionNo!,
            nodeId: node.id,
            optionId: id,
            waitId,
          }),
        }));
        const wait: WaitingState = {
          kind: node.type,
          waitId,
          nodeId: node.id,
          attempts: 0,
          options: choices.map(({ id, payload }) => ({ id, payload })),
        };
        const outcome = await this.processReplyJob({
          executionId,
          leaseToken,
          pageId: execution.pageId,
          conversationId: execution.conversationId,
          sessionId: execution.sessionId!,
          stepKey: node.id,
          waitForInput: wait,
          payload: {
            type: node.type,
            prompt: data.prompt as string,
            options: choices,
          },
        });
        if (outcome === 'yield') return;
        await this.persistWaitingAndFinish({
          pageId: execution.pageId,
          conversationId: execution.conversationId,
          sessionId: execution.sessionId!,
          executionId,
          leaseToken,
          variables: sessionVariables,
          waiting: wait,
        });
        return;
      }
      if (node.type === 'user-input') {
        const data = node.data!;
        const waitId = createHash('sha256')
          .update(
            `${execution.pageId}:${execution.conversationId}:${execution.sessionId}:${execution.versionNo}:${node.id}:${execution.eventKey}`,
          )
          .digest('hex')
          .slice(0, 32);
        const wait: WaitingState = {
          kind: 'user-input',
          waitId,
          nodeId: node.id,
          attempts: 0,
          variable: data.variable as string,
        };
        const outcome = await this.processReplyJob({
          executionId,
          leaseToken,
          pageId: execution.pageId,
          conversationId: execution.conversationId,
          sessionId: execution.sessionId!,
          stepKey: node.id,
          waitForInput: wait,
          payload: { type: 'text', text: data.prompt as string },
        });
        if (outcome === 'yield') return;
        await this.persistWaitingAndFinish({
          pageId: execution.pageId,
          conversationId: execution.conversationId,
          sessionId: execution.sessionId!,
          executionId,
          leaseToken,
          variables: sessionVariables,
          waiting: wait,
        });
        return;
      }
      if (
        node.type === 'quick-replies' ||
        node.type === 'buttons' ||
        node.type === 'user-input'
      ) {
        throw new Error('WAIT_NODE_STATE_MISSING');
      }
      if (node.type === 'handover') {
        await this.prisma.$transaction(async (tx) => {
          await this.assertLease(tx, executionId, leaseToken);
          await tx.automationSession.update({
            where: { id: execution.sessionId! },
            data: {
              status: 'HUMAN_HANDOVER',
              pausedAt: new Date(),
              currentNodeId: node.id,
            },
          });
          await tx.automationExecution.update({
            where: { id: executionId },
            data: {
              status: 'SUCCEEDED',
              finishedAt: new Date(),
              leaseToken: null,
              leaseExpiresAt: null,
            },
          });
        });
        return;
      }
      if (node.type === 'end') {
        await this.prisma.$transaction(async (tx) => {
          await this.assertLease(tx, executionId, leaseToken);
          await tx.automationSession.update({
            where: { id: execution.sessionId! },
            data: {
              status: 'COMPLETED',
              activeSlot: null,
              endedAt: new Date(),
              currentNodeId: node.id,
            },
          });
          await tx.automationExecution.update({
            where: { id: executionId },
            data: {
              status: 'SUCCEEDED',
              finishedAt: new Date(),
              leaseToken: null,
              leaseExpiresAt: null,
            },
          });
        });
        return;
      }
      throw new Error('UNSUPPORTED_NODE_TYPE');
    }
    await this.failFenced(executionId, leaseToken, 'STEP_LIMIT_EXCEEDED');
  }

  private async persistWaitingAndFinish(input: {
    pageId: string;
    conversationId: string;
    sessionId: string;
    executionId: bigint;
    leaseToken: string;
    variables: Prisma.JsonValue | null;
    waiting: WaitingState;
  }) {
    await this.prisma.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT id FROM conversations WHERE pageId = ${input.pageId} AND id = ${input.conversationId} FOR UPDATE`;
      await this.assertLease(tx, input.executionId, input.leaseToken);
      const session = await tx.automationSession.findUniqueOrThrow({
        where: { id: input.sessionId },
        select: { variables: true },
      });
      const pending = getWaitingState(session.variables);
      const variables = cloneVariables(input.variables);
      setWaitingState(variables, {
        ...input.waiting,
        pendingEventKey:
          pending?.waitId === input.waiting.waitId
            ? pending.pendingEventKey
            : undefined,
      });
      await tx.automationSession.update({
        where: { id: input.sessionId },
        data: {
          currentNodeId: input.waiting.nodeId,
          variables: variables as Prisma.InputJsonValue,
        },
      });
      await tx.automationExecution.update({
        where: { id: input.executionId },
        data: {
          status: 'SUCCEEDED',
          finishedAt: new Date(),
          leaseToken: null,
          leaseExpiresAt: null,
        },
      });
    });
  }

  private async resumeWaitingInput(input: {
    execution: NonNullable<
      Awaited<ReturnType<PrismaService['automationExecution']['findFirst']>>
    >;
    waiting: WaitingState;
    variables: Prisma.JsonValue | null;
    inputText: string;
    outgoing: GraphEdge[];
    executionId: bigint;
    leaseToken: string;
    prompt?: string;
    options?: Array<{ id: string; label: string }>;
  }): Promise<
    | { kind: 'continue'; nodeId: string; variables: Prisma.InputJsonValue }
    | { kind: 'finished' }
  > {
    const { execution, waiting, executionId, leaseToken } = input;
    if (
      !execution.sessionId ||
      !execution.flowId ||
      execution.versionNo == null ||
      waiting.pendingEventKey !== execution.eventKey
    ) {
      await this.rejectWaitingExecution(
        executionId,
        leaseToken,
        'STALE_INTERACTION',
      );
      return { kind: 'finished' };
    }

    if (waiting.kind === 'user-input') {
      if (
        execution.source !== 'MESSENGER_MESSAGE' ||
        execution.actionPayload ||
        !waiting.variable ||
        !/^[A-Za-z][A-Za-z0-9_]{0,63}$/u.test(waiting.variable)
      ) {
        await this.rejectWaitingExecution(
          executionId,
          leaseToken,
          'UNRELATED_INTERACTION',
        );
        return { kind: 'finished' };
      }
      const value = validUserInput(input.inputText);
      if (value) {
        const variables = cloneVariables(input.variables);
        variables[waiting.variable] = value;
        setWaitingState(variables, null);
        const target = input.outgoing[0]?.target;
        if (!target) throw new Error('USER_INPUT_EDGE_MISSING');
        await this.updateSessionState(
          execution.sessionId,
          executionId,
          leaseToken,
          target,
          variables as Prisma.InputJsonValue,
        );
        return {
          kind: 'continue',
          nodeId: target,
          variables: variables as Prisma.InputJsonValue,
        };
      }

      if (!input.prompt) throw new Error('USER_INPUT_PROMPT_MISSING');
      await this.retryWaitingInput(input, execution.sessionId, {
        type: 'text',
        text: input.prompt,
      });
      return { kind: 'finished' };
    }

    if (execution.source === 'MESSENGER_MESSAGE' && !execution.actionPayload) {
      const choices = input.options?.map(({ id, label }) => ({
        id,
        label,
        payload: waiting.options?.find((option) => option.id === id)?.payload,
      }));
      if (
        !input.prompt ||
        !choices?.length ||
        choices.some((choice) => !choice.payload)
      )
        throw new Error('SELECTION_PROMPT_MISSING');
      await this.retryWaitingInput(input, execution.sessionId, {
        type: waiting.kind,
        prompt: input.prompt,
        options: choices.map(({ id, label, payload }) => ({
          id,
          label,
          payload: payload!,
        })),
      });
      return { kind: 'finished' };
    }

    if (!execution.actionPayload) {
      await this.rejectWaitingExecution(
        executionId,
        leaseToken,
        'UNRELATED_INTERACTION',
      );
      return { kind: 'finished' };
    }
    const optionId = interactionOptionId(execution.actionPayload, {
      pageId: execution.pageId,
      conversationId: execution.conversationId,
      sessionId: execution.sessionId,
      versionNo: execution.versionNo,
      nodeId: waiting.nodeId,
      waitId: waiting.waitId,
    });
    if (
      !optionId ||
      !waiting.options?.some(
        (option) =>
          option.id === optionId && option.payload === execution.actionPayload,
      )
    ) {
      await this.rejectWaitingExecution(
        executionId,
        leaseToken,
        'INVALID_INTERACTION',
      );
      return { kind: 'finished' };
    }
    const target = input.outgoing.find(
      (edge) => edge.sourceHandle === optionId,
    )?.target;
    if (!target) throw new Error('INTERACTION_BRANCH_MISSING');
    const variables = cloneVariables(input.variables);
    setWaitingState(variables, null);
    const meta = asObject(variables[automationVariableKey]) ?? {};
    meta.lastInteraction = {
      nodeId: waiting.nodeId,
      optionId,
      versionNo: execution.versionNo,
    };
    variables[automationVariableKey] = meta;
    await this.updateSessionState(
      execution.sessionId,
      executionId,
      leaseToken,
      target,
      variables as Prisma.InputJsonValue,
    );
    return {
      kind: 'continue',
      nodeId: target,
      variables: variables as Prisma.InputJsonValue,
    };
  }

  private async retryWaitingInput(
    input: Parameters<AutomationExecutionService['resumeWaitingInput']>[0],
    sessionId: string,
    payload: Prisma.InputJsonValue,
  ) {
    const { execution, waiting, executionId, leaseToken } = input;
    const attempts = waiting.attempts + 1;
    const variables = cloneVariables(input.variables);
    if (attempts >= maxInputAttempts) {
      setWaitingState(variables, null);
      await this.prisma.$transaction(async (tx) => {
        await tx.$queryRaw`SELECT id FROM conversations WHERE pageId = ${execution.pageId} AND id = ${execution.conversationId} FOR UPDATE`;
        await this.assertLease(tx, executionId, leaseToken);
        const eligible = await this.stillEligible(executionId, leaseToken, tx);
        if (eligible) {
          await tx.automationSession.update({
            where: { id: sessionId },
            data: {
              status: 'HUMAN_HANDOVER',
              pausedAt: new Date(),
              variables: variables as Prisma.InputJsonValue,
            },
          });
        }
        await tx.automationExecution.update({
          where: { id: executionId },
          data: {
            status: 'SKIPPED',
            outcomeCode: !eligible
              ? 'EXECUTION_BECAME_INELIGIBLE'
              : waiting.kind === 'user-input'
                ? 'USER_INPUT_RETRY_LIMIT'
                : 'SELECTION_RETRY_LIMIT',
            finishedAt: new Date(),
            leaseToken: null,
            leaseExpiresAt: null,
          },
        });
      });
      return;
    }

    const result = await this.processReplyJob({
      executionId,
      leaseToken,
      pageId: execution.pageId,
      conversationId: execution.conversationId,
      sessionId,
      stepKey: `${waiting.nodeId}:input-retry:${attempts}`,
      payload,
    });
    if (result === 'yield') return;
    setWaitingState(variables, {
      ...waiting,
      attempts,
      pendingEventKey: undefined,
    });
    await this.finishInputRetry(
      sessionId,
      executionId,
      leaseToken,
      variables as Prisma.InputJsonValue,
    );
  }

  private async updateSessionState(
    sessionId: string,
    executionId: bigint,
    leaseToken: string,
    nodeId: string,
    variables: Prisma.InputJsonValue,
  ) {
    await this.prisma.$transaction(async (tx) => {
      await this.assertLease(tx, executionId, leaseToken);
      await tx.automationSession.update({
        where: { id: sessionId },
        data: { currentNodeId: nodeId, variables },
      });
    });
  }

  private async finishInputRetry(
    sessionId: string,
    executionId: bigint,
    leaseToken: string,
    variables: Prisma.InputJsonValue,
  ) {
    await this.prisma.$transaction(async (tx) => {
      await this.assertLease(tx, executionId, leaseToken);
      await tx.automationSession.update({
        where: { id: sessionId },
        data: { variables },
      });
      await tx.automationExecution.update({
        where: { id: executionId },
        data: {
          status: 'SUCCEEDED',
          finishedAt: new Date(),
          leaseToken: null,
          leaseExpiresAt: null,
        },
      });
    });
  }

  private async rejectWaitingExecution(
    executionId: bigint,
    leaseToken: string,
    code: string,
  ) {
    await this.prisma.automationExecution.updateMany({
      where: { id: executionId, status: 'RUNNING', leaseToken },
      data: {
        status: 'SKIPPED',
        outcomeCode: code,
        finishedAt: new Date(),
        leaseToken: null,
        leaseExpiresAt: null,
      },
    });
  }

  private async processReplyJob(input: {
    executionId: bigint;
    leaseToken: string;
    pageId: string;
    conversationId: string;
    sessionId: string;
    stepKey: string;
    payload: Prisma.InputJsonValue;
    waitForInput?: WaitingState;
  }): Promise<'continue' | 'yield'> {
    const job = await this.prisma.$transaction(
      async (tx) => {
        await this.assertLease(tx, input.executionId, input.leaseToken);
        return tx.automationJob.upsert({
          where: {
            pageId_executionId_stepKey: {
              pageId: input.pageId,
              executionId: input.executionId,
              stepKey: input.stepKey,
            },
          },
          create: {
            pageId: input.pageId,
            executionId: input.executionId,
            stepKey: input.stepKey,
            kind: 'SEND_MESSENGER_REPLY',
            payload: input.payload,
          },
          update: {},
        });
      },
      { isolationLevel: 'ReadCommitted' },
    );
    if (job.status === 'SUCCEEDED') return 'continue';
    if (job.status === 'NEEDS_REVIEW' || job.status === 'DISPATCHING')
      return 'yield';
    if (job.status === 'FAILED' || job.status === 'CANCELLED')
      throw new Error(job.lastErrorCode ?? 'REPLY_JOB_FAILED');
    if (job.availableAt > new Date()) return 'yield';

    const execution = await this.prisma.automationExecution.findUnique({
      where: { id: input.executionId },
      select: { flowId: true, versionNo: true },
    });
    const [page, conversation, session, flow, pinnedVersion] =
      await Promise.all([
        this.prisma.facebookPage.findUnique({
          where: { id: input.pageId },
          select: {
            isActive: true,
            connectionStatus: true,
            automationSettings: {
              select: { enabled: true, pausedAt: true, runEpoch: true },
            },
          },
        }),
        this.prisma.conversation.findFirst({
          where: { id: input.conversationId, pageId: input.pageId },
          select: { status: true, automationEpoch: true },
        }),
        this.prisma.automationSession.findFirst({
          where: {
            id: input.sessionId,
            pageId: input.pageId,
            conversationId: input.conversationId,
          },
          select: { status: true },
        }),
        execution?.flowId
          ? this.prisma.automationFlow.findFirst({
              where: {
                id: execution.flowId,
                pageId: input.pageId,
                isActive: true,
                archivedAt: null,
              },
              select: { id: true },
            })
          : Promise.resolve(null),
        execution?.flowId && execution.versionNo != null
          ? this.prisma.automationFlowVersion.findFirst({
              where: {
                pageId: input.pageId,
                flowId: execution.flowId,
                number: execution.versionNo,
                sealedAt: { not: null },
              },
              select: { number: true },
            })
          : Promise.resolve(null),
      ]);
    if (
      !page?.isActive ||
      page.connectionStatus !== 'APPROVED' ||
      conversation?.status !== 'OPEN' ||
      !page.automationSettings?.enabled ||
      page.automationSettings.pausedAt ||
      session?.status !== 'RUNNING' ||
      !flow ||
      !pinnedVersion
    ) {
      await this.cancelExecution(
        input.executionId,
        input.leaseToken,
        job.id,
        input.sessionId,
        'DISPATCH_POLICY_BLOCKED',
      );
      return 'yield';
    }
    const policy = await this.messengerPolicy.resolve({
      conversationId: input.conversationId,
      agentId: 'automation',
      purpose: 'automated',
      threadOwnerVerified: await this.delivery.ownsThread?.(
        input.pageId,
        input.conversationId,
      ),
    });
    if (!policy.canSend || policy.messaging?.messaging_type !== 'RESPONSE') {
      await this.cancelExecution(
        input.executionId,
        input.leaseToken,
        job.id,
        input.sessionId,
        policy.reason ?? 'MESSENGER_POLICY_BLOCKED',
      );
      return 'yield';
    }

    const token = input.leaseToken;
    const reservation = await this.prisma.$transaction(async (tx) => {
      await this.assertLease(tx, input.executionId, token);
      const [flowLock] = await tx.$queryRaw<Array<{ id: string }>>`
        SELECT id FROM automation_flows
        WHERE id = ${execution?.flowId ?? ''} AND pageId = ${input.pageId}
          AND isActive = 1 AND archivedAt IS NULL LOCK IN SHARE MODE`;
      const [sessionLock] = await tx.$queryRaw<Array<{ id: string }>>`
        SELECT id FROM automation_sessions
        WHERE id = ${input.sessionId} AND pageId = ${input.pageId}
          AND conversationId = ${input.conversationId} AND status = 'RUNNING'
          AND activeSlot = 1 LOCK IN SHARE MODE`;
      if (!flowLock || !sessionLock) return false;
      const changed = await tx.automationJob.updateMany({
        where: {
          id: job.id,
          status: { in: ['QUEUED', 'RETRY_WAIT'] },
          availableAt: { lte: new Date() },
          attemptCount: { lt: job.maxAttempts },
        },
        data: {
          status: 'DISPATCHING',
          dispatchToken: token,
          dispatchOutcome: null,
          attemptCount: { increment: 1 },
          lastAttemptAt: new Date(),
        },
      });
      if (!changed.count) return false;
      await tx.automationExecution.update({
        where: { id: input.executionId },
        data: { leaseExpiresAt: new Date(Date.now() + EXECUTION_LEASE_MS) },
      });
      return true;
    });
    if (!reservation) {
      await this.skipFenced(
        input.executionId,
        input.leaseToken,
        'DISPATCH_RESERVATION_LOST',
      );
      return 'yield';
    }

    const deliveryInput = {
      pageId: input.pageId,
      conversationId: input.conversationId,
      executionId: input.executionId,
      stepKey: input.stepKey,
      payload: job.payload as Prisma.InputJsonValue,
      dispatch: async (start: () => Promise<Response>) => {
        const dispatch = await this.prisma.$transaction(
          async (tx) => {
            await tx.$queryRaw`SELECT id FROM conversations WHERE pageId = ${input.pageId} AND id = ${input.conversationId} FOR UPDATE`;
            if (!(await this.stillEligible(input.executionId, token, tx)))
              return null;
            await this.assertLease(tx, input.executionId, token);
            if (input.waitForInput) {
              const session = await tx.automationSession.findUniqueOrThrow({
                where: { id: input.sessionId },
                select: { variables: true },
              });
              const current = getWaitingState(session.variables);
              if (current?.waitId !== input.waitForInput.waitId) {
                const variables = cloneVariables(session.variables);
                setWaitingState(variables, {
                  ...input.waitForInput,
                  promptExecutionId: input.executionId.toString(),
                });
                await tx.automationSession.update({
                  where: { id: input.sessionId },
                  data: { variables: variables as Prisma.InputJsonValue },
                });
              }
            }
            // Start the request under the same lock as manual handover, then release it.
            // This promise remains outside the database transaction.
            const response = start();
            void response.catch(() => undefined);
            return { response };
          },
          { isolationLevel: 'ReadCommitted' },
        );
        return dispatch ? dispatch.response : null;
      },
    };
    let result: DeliveryResult;
    try {
      result = await this.delivery.deliver(deliveryInput);
    } catch {
      result = { kind: 'unknown', code: 'DELIVERY_ADAPTER_EXCEPTION' };
    }
    if (result.kind === 'unknown') {
      await this.prisma.$transaction(async (tx) => {
        await this.assertLease(tx, input.executionId, token);
        await tx.automationJob.updateMany({
          where: { id: job.id, status: 'DISPATCHING', dispatchToken: token },
          data: {
            status: 'NEEDS_REVIEW',
            dispatchOutcome: 'UNKNOWN',
            lastErrorCode: result.code,
          },
        });
        await tx.automationSession.updateMany({
          where: { id: input.sessionId, status: 'RUNNING', activeSlot: 1 },
          data: { status: 'HUMAN_HANDOVER', pausedAt: new Date() },
        });
        await tx.automationExecution.updateMany({
          where: {
            id: input.executionId,
            status: 'RUNNING',
            leaseToken: token,
          },
          data: {
            status: 'NEEDS_REVIEW',
            outcomeCode: 'OUTBOUND_RESULT_UNKNOWN',
            leaseToken: null,
            leaseExpiresAt: null,
          },
        });
      });
      return 'yield';
    }
    if (
      result.kind === 'not_sent_retryable' ||
      result.kind === 'not_sent_permanent'
    ) {
      const attempts = job.attemptCount + 1;
      const retry =
        result.kind === 'not_sent_retryable' && attempts < job.maxAttempts;
      const delay = RETRY_BASE_MS * 2 ** Math.min(attempts - 1, 5);
      await this.prisma.$transaction(async (tx) => {
        await this.assertLease(tx, input.executionId, token);
        await tx.automationJob.updateMany({
          where: { id: job.id, status: 'DISPATCHING', dispatchToken: token },
          data: {
            status: retry ? 'RETRY_WAIT' : 'FAILED',
            dispatchOutcome: 'CONFIRMED_NOT_SENT',
            lastErrorCode: result.code,
            availableAt: new Date(Date.now() + delay),
            finishedAt: retry ? null : new Date(),
          },
        });
        if (!retry) {
          await tx.automationSession.updateMany({
            where: { id: input.sessionId, status: 'RUNNING', activeSlot: 1 },
            data: {
              status: 'CANCELLED',
              activeSlot: null,
              endedAt: new Date(),
            },
          });
        }
        await tx.automationExecution.updateMany({
          where: {
            id: input.executionId,
            status: 'RUNNING',
            leaseToken: token,
          },
          data: {
            status: retry ? 'RETRY_WAIT' : 'FAILED',
            outcomeCode: result.code,
            availableAt: new Date(Date.now() + delay),
            finishedAt: retry ? null : new Date(),
            leaseToken: null,
            leaseExpiresAt: null,
          },
        });
      });
      return 'yield';
    }
    const confirmed = await this.prisma.$transaction(async (tx) => {
      await this.assertLease(tx, input.executionId, token);
      const changed = await tx.automationJob.updateMany({
        where: { id: job.id, status: 'DISPATCHING', dispatchToken: token },
        data: {
          status: 'SUCCEEDED',
          dispatchOutcome: 'CONFIRMED_SENT',
          providerMessageId: result.providerMessageId,
          finishedAt: new Date(),
        },
      });
      if (changed.count !== 1) return null;
      const messageId = await this.delivery.recordSent?.(
        tx,
        deliveryInput,
        result.providerMessageId,
      );
      return { messageId };
    });
    if (!confirmed) throw new Error('STALE_EXECUTION_LEASE');
    if (confirmed.messageId) {
      await this.delivery
        .notifySent?.({ ...deliveryInput, messageId: confirmed.messageId })
        .catch(() => {
          this.logger.warn(
            'Automation message saved but realtime notification failed',
          );
        });
    }
    return 'continue';
  }

  private async stillEligible(
    executionId: bigint,
    leaseToken: string,
    db: Prisma.TransactionClient = this.prisma,
  ) {
    const row = await db.automationExecution.findFirst({
      where: {
        id: executionId,
        status: 'RUNNING',
        leaseToken,
        leaseExpiresAt: { gt: new Date() },
      },
      select: {
        id: true,
        pageId: true,
        conversationId: true,
        pageEpoch: true,
        conversationEpoch: true,
        sessionId: true,
        flowId: true,
        versionNo: true,
      },
    });
    if (!row) return false;
    const [page, conversation, hold, session, flow, version] =
      await Promise.all([
        db.facebookPage.findFirst({
          where: {
            id: row.pageId,
            isActive: true,
            connectionStatus: 'APPROVED',
            automationSettings: {
              is: { enabled: true, pausedAt: null, runEpoch: row.pageEpoch },
            },
          },
          select: { id: true },
        }),
        db.conversation.findFirst({
          where: {
            id: row.conversationId,
            pageId: row.pageId,
            status: 'OPEN',
            automationPausedAt: null,
            automationEpoch: row.conversationEpoch,
          },
          select: { id: true },
        }),
        db.automationSession.findFirst({
          where: {
            pageId: row.pageId,
            conversationId: row.conversationId,
            activeSlot: 1,
            status: { in: ['PAUSED', 'HUMAN_HANDOVER'] },
          },
          select: { id: true },
        }),
        row.sessionId
          ? db.automationSession.findFirst({
              where: {
                id: row.sessionId,
                pageId: row.pageId,
                conversationId: row.conversationId,
                status: 'RUNNING',
                activeSlot: 1,
              },
              select: { id: true },
            })
          : Promise.resolve(null),
        row.flowId
          ? db.automationFlow.findFirst({
              where: {
                id: row.flowId,
                pageId: row.pageId,
                isActive: true,
                archivedAt: null,
              },
              select: { id: true },
            })
          : Promise.resolve(null),
        row.flowId && row.versionNo != null
          ? db.automationFlowVersion.findFirst({
              where: {
                pageId: row.pageId,
                flowId: row.flowId,
                number: row.versionNo,
                sealedAt: { not: null },
              },
              select: { number: true },
            })
          : Promise.resolve(null),
      ]);
    return Boolean(page && conversation && !hold && session && flow && version);
  }

  private async finishSession(
    sessionId: string,
    executionId: bigint,
    leaseToken: string,
    finalNodeId: string,
  ) {
    await this.prisma.$transaction(async (tx) => {
      await this.assertLease(tx, executionId, leaseToken);
      await tx.automationSession.update({
        where: { id: sessionId },
        data: {
          status: 'COMPLETED',
          activeSlot: null,
          endedAt: new Date(),
          currentNodeId: finalNodeId,
        },
      });
      await tx.automationExecution.update({
        where: { id: executionId },
        data: {
          status: 'SUCCEEDED',
          finishedAt: new Date(),
          leaseToken: null,
          leaseExpiresAt: null,
        },
      });
    });
  }

  private async updateSessionNode(
    sessionId: string,
    leaseToken: string,
    executionId: bigint,
    nodeId: string | null,
  ) {
    await this.prisma.$transaction(async (tx) => {
      await this.assertLease(tx, executionId, leaseToken);
      await tx.automationSession.update({
        where: { id: sessionId },
        data: { currentNodeId: nodeId },
      });
    });
  }

  private async assertLease(
    tx: Prisma.TransactionClient,
    executionId: bigint,
    leaseToken: string,
  ) {
    const [valid] = await tx.$queryRaw<Array<{ id: bigint }>>`
      SELECT id FROM automation_executions
      WHERE id = ${executionId} AND status = 'RUNNING'
        AND leaseToken = ${leaseToken} AND leaseExpiresAt > UTC_TIMESTAMP(3)
      FOR UPDATE`;
    if (!valid) throw new Error('STALE_EXECUTION_LEASE');
  }

  private async cancelExecution(
    executionId: bigint,
    leaseToken: string,
    jobId: string,
    sessionId: string,
    code: string,
  ) {
    await this.prisma.$transaction(async (tx) => {
      await this.assertLease(tx, executionId, leaseToken);
      await tx.automationJob.updateMany({
        where: { id: jobId, status: { in: ['QUEUED', 'RETRY_WAIT'] } },
        data: {
          status: 'CANCELLED',
          lastErrorCode: code,
          finishedAt: new Date(),
        },
      });
      await tx.automationSession.updateMany({
        where: { id: sessionId, status: 'RUNNING', activeSlot: 1 },
        data: { status: 'HUMAN_HANDOVER', pausedAt: new Date() },
      });
      await tx.automationExecution.update({
        where: { id: executionId },
        data: {
          status: 'SKIPPED',
          outcomeCode: code,
          finishedAt: new Date(),
          leaseToken: null,
          leaseExpiresAt: null,
        },
      });
    });
  }

  private async skipFenced(
    executionId: bigint,
    leaseToken: string,
    code: string,
  ) {
    await this.prisma.automationExecution.updateMany({
      where: { id: executionId, status: 'RUNNING', leaseToken },
      data: {
        status: 'SKIPPED',
        outcomeCode: code,
        finishedAt: new Date(),
        leaseToken: null,
        leaseExpiresAt: null,
      },
    });
  }

  private async failFenced(
    executionId: bigint,
    leaseToken: string,
    code: string,
  ) {
    await this.prisma
      .$transaction(async (tx) => {
        const current = await tx.automationExecution.findFirst({
          where: { id: executionId, status: 'RUNNING', leaseToken },
          select: { sessionId: true },
        });
        if (!current) return;
        // Preserve an ambiguous dispatch for lease recovery.
        if (
          await tx.automationJob.findFirst({
            where: { executionId, status: 'DISPATCHING' },
          })
        )
          return;
        const changed = await tx.automationExecution.updateMany({
          where: { id: executionId, status: 'RUNNING', leaseToken },
          data: {
            status: 'FAILED',
            outcomeCode: code,
            finishedAt: new Date(),
            leaseToken: null,
            leaseExpiresAt: null,
          },
        });
        if (changed.count && current.sessionId) {
          await tx.automationSession.updateMany({
            where: {
              id: current.sessionId,
              status: 'RUNNING',
              activeSlot: 1,
            },
            data: {
              status: 'CANCELLED',
              activeSlot: null,
              endedAt: new Date(),
            },
          });
        }
      })
      .catch(() => undefined);
  }

  private interpolate(
    value: unknown,
    variables: Prisma.JsonValue | null,
  ): string {
    if (typeof value !== 'string') throw new Error('TEXT_NODE_INVALID');
    const vars =
      variables && typeof variables === 'object' && !Array.isArray(variables)
        ? (variables as Record<string, Prisma.JsonValue>)
        : {};
    return value.replace(
      /\{\{([a-zA-Z0-9_.-]{1,100})\}\}/gu,
      (_match, key: string) => {
        const replacement = vars[key];
        return typeof replacement === 'string' ||
          typeof replacement === 'number' ||
          typeof replacement === 'boolean'
          ? String(replacement)
          : '';
      },
    );
  }
}

function safeCode(error: unknown) {
  if (error instanceof ServiceUnavailableException)
    return 'SERVICE_UNAVAILABLE';
  if (error instanceof Error && /^[A-Z0-9_]{1,64}$/.test(error.message))
    return error.message;
  return 'EXECUTION_FAILED';
}
