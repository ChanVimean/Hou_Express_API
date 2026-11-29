import { BadRequestException, ValidationPipe } from '@nestjs/common';
import { vi } from 'vitest';
import { assertFacebookHumanAgentEnv } from './facebook-human-agent.config.js';
import { evaluateMessagingPolicy } from './facebook-messaging.js';
import { MessagingPolicyService } from './messaging-policy.service.js';
import { SendMessageDto } from '../messages/dto/send-message.dto.js';

const NOW = new Date('2026-11-29T12:00:00.000Z');
const HOUR = 60 * 60 * 1000;
const DAY = 24 * HOUR;

function atAge(ageMs: number) {
  return new Date(NOW.getTime() - ageMs);
}

function decide(ageMs: number | null, options: {
  enabled?: boolean;
  verified?: boolean;
  manual?: boolean;
} = {}) {
  return evaluateMessagingPolicy({
    now: NOW,
    lastCustomerMessageAt: ageMs === null ? null : atAge(ageMs),
    humanAgentEnabled: options.enabled ?? true,
    humanAgentAccessVerified: options.verified ?? true,
    manualCustomerSupport: options.manual ?? true,
  });
}

describe('messaging policy', () => {
  it('uses RESPONSE one hour after the customer message', () => {
    expect(decide(HOUR).messaging).toEqual({ messaging_type: 'RESPONSE' });
  });

  it('uses RESPONSE 23 hours after the customer message', () => {
    expect(decide(23 * HOUR).messaging).toEqual({ messaging_type: 'RESPONSE' });
  });

  it('evaluates extended eligibility at exactly 24 hours', () => {
    const decision = decide(24 * HOUR);
    expect(decision.mode).toBe('HUMAN_AGENT');
    expect(decision.messaging).toEqual({ messaging_type: 'MESSAGE_TAG', tag: 'HUMAN_AGENT' });
  });

  it.each([
    ['25 hours', 25 * HOUR],
    ['three days', 3 * DAY],
    ['six days', 6 * DAY],
  ])('uses HUMAN_AGENT %s after the customer message when access is verified', (_label, age) => {
    const decision = decide(age);
    expect(decision.canSend).toBe(true);
    expect(decision.messaging).toEqual({ messaging_type: 'MESSAGE_TAG', tag: 'HUMAN_AGENT' });
  });

  it('rejects Human Agent at exactly seven days', () => {
    const decision = decide(7 * DAY);
    expect(decision.mode).toBe('EXPIRED');
    expect(decision.canSend).toBe(false);
    expect(decision.reason).toBe('FACEBOOK_HUMAN_AGENT_WINDOW_EXPIRED');
  });

  it('rejects a reply eight days after the customer message', () => {
    expect(decide(8 * DAY).reason).toBe('FACEBOOK_HUMAN_AGENT_WINDOW_EXPIRED');
  });

  it('rejects an extended reply when Human Agent is disabled', () => {
    const decision = decide(25 * HOUR, { enabled: false, verified: false });
    expect(decision.canSend).toBe(false);
    expect(decision.reason).toBe('FACEBOOK_HUMAN_AGENT_DISABLED');
  });

  it('rejects an extended reply when production access has not been verified', () => {
    const decision = decide(25 * HOUR, { enabled: true, verified: false });
    expect(decision.canSend).toBe(false);
    expect(decision.reason).toBe('FACEBOOK_HUMAN_AGENT_PERMISSION_REQUIRED');
  });

  it('rejects an automated message outside the standard window', () => {
    expect(decide(25 * HOUR, { manual: false }).reason).toBe('FACEBOOK_HUMAN_AGENT_NOT_ELIGIBLE');
  });

  it('rejects an unrelated promotional message outside the standard window', () => {
    expect(decide(3 * DAY, { manual: false }).reason).toBe('FACEBOOK_HUMAN_AGENT_NOT_ELIGIBLE');
  });

  it('does not grant Human Agent eligibility without a customer timestamp', () => {
    const decision = decide(null);
    expect(decision.mode).toBe('UNKNOWN');
    expect(decision.canSend).toBe(false);
    expect(decision.reason).toBe('FACEBOOK_MESSAGING_WINDOW_UNKNOWN');
  });

  it('restores STANDARD after a new customer message', () => {
    expect(decide(8 * DAY).mode).toBe('EXPIRED');
    expect(decide(HOUR).mode).toBe('STANDARD');
  });

  it('does not return canSend from the feature flag when the window has closed', () => {
    expect(decide(8 * DAY, { enabled: true, verified: true }).canSend).toBe(false);
  });
});

describe('MessagingPolicyService', () => {
  const customerSentAt = atAge(3 * DAY);

  function createService(sentAt: Date | null = customerSentAt, env: Record<string, string> = {}) {
    const prisma = {
      message: {
        findFirst: vi.fn().mockResolvedValue(sentAt ? { sentAt } : null),
        groupBy: vi.fn().mockResolvedValue(sentAt ? [{ conversationId: 'conversation-1', _max: { sentAt } }] : []),
      },
    };
    const config = {
      get: (key: string) => env[key],
    };
    return {
      service: new MessagingPolicyService(prisma as never, config as never),
      prisma,
    };
  }

  it('queries only the latest incoming customer message', async () => {
    const { service, prisma } = createService(customerSentAt, {
      FACEBOOK_HUMAN_AGENT_ENABLED: 'true',
      NODE_ENV: 'development',
    });

    const decision = await service.resolve({
      conversationId: 'conversation-1',
      agentId: 'agent-1',
      purpose: 'customer_support',
      now: NOW,
    });

    expect(prisma.message.findFirst).toHaveBeenCalledWith({
      where: { conversationId: 'conversation-1', senderType: 'CUSTOMER' },
      orderBy: { sentAt: 'desc' },
      select: { sentAt: true },
    });
    expect(decision.mode).toBe('HUMAN_AGENT');
    expect(decision.messaging).toEqual({ messaging_type: 'MESSAGE_TAG', tag: 'HUMAN_AGENT' });
  });

  it('does not let an agent message extend the customer window', async () => {
    const { service } = createService(atAge(3 * DAY), {
      FACEBOOK_HUMAN_AGENT_ENABLED: 'true',
      NODE_ENV: 'development',
    });
    const decision = await service.requireManualReply('conversation-1', 'agent-1', NOW);
    expect(decision.mode).toBe('HUMAN_AGENT');
    expect(decision.mode).not.toBe('STANDARD');
  });

  it('loads conversation policy anchors in one grouped query', async () => {
    const { service, prisma } = createService(atAge(HOUR), {
      FACEBOOK_HUMAN_AGENT_ENABLED: 'false',
      NODE_ENV: 'development',
    });
    const policies = await service.describeMany(['conversation-1', 'conversation-2'], NOW);
    expect(prisma.message.groupBy).toHaveBeenCalledTimes(1);
    expect(prisma.message.groupBy).toHaveBeenCalledWith(expect.objectContaining({
      where: {
        conversationId: { in: ['conversation-1', 'conversation-2'] },
        senderType: 'CUSTOMER',
      },
    }));
    expect(policies.get('conversation-1')?.mode).toBe('STANDARD');
    expect(policies.get('conversation-1')?.messaging).toBeNull();
  });

  it('requires an explicit production attestation before Human Agent sends', async () => {
    const { service } = createService(atAge(25 * HOUR), {
      FACEBOOK_HUMAN_AGENT_ENABLED: 'true',
      FACEBOOK_HUMAN_AGENT_ACCESS_VERIFIED: 'false',
      NODE_ENV: 'production',
    });
    await expect(service.requireManualReply('conversation-1', 'agent-1', NOW)).rejects.toMatchObject({
      errorCode: 'FACEBOOK_HUMAN_AGENT_PERMISSION_REQUIRED',
    });
  });

  it('rejects invalid Human Agent environment values', () => {
    expect(() => assertFacebookHumanAgentEnv({ FACEBOOK_HUMAN_AGENT_ENABLED: 'yes' })).toThrow(
      'FACEBOOK_HUMAN_AGENT_ENABLED must be true or false',
    );
  });

  it('rejects a frontend request that chooses the Meta tag', async () => {
    const pipe = new ValidationPipe({ whitelist: true, forbidNonWhitelisted: true, transform: true });
    await expect(pipe.transform(
      { text: 'Hello', messaging_type: 'MESSAGE_TAG', tag: 'HUMAN_AGENT' },
      { type: 'body', metatype: SendMessageDto },
    )).rejects.toBeInstanceOf(BadRequestException);
  });
});
