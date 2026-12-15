export const STANDARD_MESSAGING_WINDOW_MS = 24 * 60 * 60 * 1000;
export const HUMAN_AGENT_MESSAGING_WINDOW_MS = 7 * 24 * 60 * 60 * 1000;

export type FacebookMessagingMode =
  | 'STANDARD'
  | 'HUMAN_AGENT'
  | 'EXPIRED'
  | 'UNKNOWN';

export type FacebookMessagingPayload =
  | { messaging_type: 'RESPONSE' }
  | { messaging_type: 'MESSAGE_TAG'; tag: 'HUMAN_AGENT' };

import { UnprocessableEntityException } from '@nestjs/common';

export type FacebookMessagingReason =
  | 'FACEBOOK_THREAD_CONTROL_REQUIRED'
  | 'FACEBOOK_HUMAN_AGENT_DISABLED'
  | 'FACEBOOK_HUMAN_AGENT_PERMISSION_REQUIRED'
  | 'FACEBOOK_HUMAN_AGENT_NOT_ELIGIBLE'
  | 'FACEBOOK_HUMAN_AGENT_WINDOW_EXPIRED'
  | 'FACEBOOK_MESSAGING_WINDOW_UNKNOWN'
  | 'FACEBOOK_MESSAGING_WINDOW_EXPIRED';

export type FacebookMessagingDecision = {
  mode: FacebookMessagingMode;
  canSend: boolean;
  messaging: FacebookMessagingPayload | null;
  lastCustomerMessageAt: string | null;
  standardExpiresAt: string | null;
  humanAgentExpiresAt: string | null;
  humanAgentEnabled: boolean;
  requiresManualSupportReply: true;
  reason: FacebookMessagingReason | null;
};

export function isTrustedMessagingPayload(
  value: unknown,
): value is FacebookMessagingPayload {
  if (!value || typeof value !== 'object') return false;
  const payload = value as { messaging_type?: unknown; tag?: unknown };
  if (payload.messaging_type === 'RESPONSE') return Object.keys(payload).length === 1;
  return payload.messaging_type === 'MESSAGE_TAG' && payload.tag === 'HUMAN_AGENT' && Object.keys(payload).length === 2;
}

/**
 * Standard replies are strictly inside 24 hours. Human Agent replies start at
 * 24 hours and end before 7 days. Both boundaries use elapsed UTC milliseconds.
 */
export function evaluateMessagingPolicy(input: {
  now: Date;
  lastCustomerMessageAt: Date | null;
  humanAgentEnabled: boolean;
  humanAgentAccessVerified: boolean;
  manualCustomerSupport: boolean;
}): FacebookMessagingDecision {
  const base = {
    humanAgentEnabled: input.humanAgentEnabled,
    requiresManualSupportReply: true as const,
    lastCustomerMessageAt: null,
    standardExpiresAt: null,
    humanAgentExpiresAt: null,
  };

  if (!input.lastCustomerMessageAt || Number.isNaN(input.lastCustomerMessageAt.getTime())) {
    return {
      ...base,
      mode: 'UNKNOWN',
      canSend: false,
      messaging: null,
      reason: 'FACEBOOK_MESSAGING_WINDOW_UNKNOWN',
    };
  }

  const lastCustomerMessageAt = input.lastCustomerMessageAt.toISOString();
  const standardExpiresAt = new Date(
    input.lastCustomerMessageAt.getTime() + STANDARD_MESSAGING_WINDOW_MS,
  ).toISOString();
  const humanAgentExpiresAt = new Date(
    input.lastCustomerMessageAt.getTime() + HUMAN_AGENT_MESSAGING_WINDOW_MS,
  ).toISOString();
  const ageMs = input.now.getTime() - input.lastCustomerMessageAt.getTime();
  const window = {
    ...base,
    lastCustomerMessageAt,
    standardExpiresAt,
    humanAgentExpiresAt,
  };

  if (ageMs < STANDARD_MESSAGING_WINDOW_MS) {
    return {
      ...window,
      mode: 'STANDARD',
      canSend: true,
      messaging: { messaging_type: 'RESPONSE' },
      reason: null,
    };
  }

  if (ageMs >= HUMAN_AGENT_MESSAGING_WINDOW_MS) {
    return {
      ...window,
      mode: 'EXPIRED',
      canSend: false,
      messaging: null,
      reason: 'FACEBOOK_HUMAN_AGENT_WINDOW_EXPIRED',
    };
  }

  if (!input.manualCustomerSupport) {
    return {
      ...window,
      mode: 'HUMAN_AGENT',
      canSend: false,
      messaging: null,
      reason: 'FACEBOOK_HUMAN_AGENT_NOT_ELIGIBLE',
    };
  }

  if (!input.humanAgentEnabled) {
    return {
      ...window,
      mode: 'HUMAN_AGENT',
      canSend: false,
      messaging: null,
      reason: 'FACEBOOK_HUMAN_AGENT_DISABLED',
    };
  }

  if (!input.humanAgentAccessVerified) {
    return {
      ...window,
      mode: 'HUMAN_AGENT',
      canSend: false,
      messaging: null,
      reason: 'FACEBOOK_HUMAN_AGENT_PERMISSION_REQUIRED',
    };
  }

  return {
    ...window,
    mode: 'HUMAN_AGENT',
    canSend: true,
    messaging: { messaging_type: 'MESSAGE_TAG', tag: 'HUMAN_AGENT' },
    reason: null,
  };
}

const POLICY_MESSAGES: Record<FacebookMessagingReason, string> = {
  FACEBOOK_THREAD_CONTROL_REQUIRED: 'Automated replies require verified Messenger thread control',
  FACEBOOK_HUMAN_AGENT_DISABLED: 'Human Agent replies are disabled',
  FACEBOOK_HUMAN_AGENT_PERMISSION_REQUIRED: 'Human Agent access is not verified for this environment',
  FACEBOOK_HUMAN_AGENT_NOT_ELIGIBLE: 'This reply is not an eligible manual customer-support message',
  FACEBOOK_HUMAN_AGENT_WINDOW_EXPIRED: 'The seven-day Human Agent messaging window has closed',
  FACEBOOK_MESSAGING_WINDOW_UNKNOWN: 'No incoming customer message is available to open a messaging window',
  FACEBOOK_MESSAGING_WINDOW_EXPIRED: 'Facebook messaging window has closed for this recipient',
};

export function messagingPolicyException(reason: FacebookMessagingReason) {
  return new UnprocessableEntityException(POLICY_MESSAGES[reason], { errorCode: reason });
}
