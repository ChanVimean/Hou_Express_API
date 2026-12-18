import type { MessengerChannel } from '../../webhooks/types/facebook-webhook.type.js';

export interface NewMessageEvent {
  channel?: MessengerChannel;
  pageId: string;
  conversationId: string;
  messageId: string;
}

export interface ConversationUpdatedEvent {
  pageId: string;
  conversationId: string;
  messageId?: string;
  unseenMessageCount?: number;
  reason: 'COMMUNICATION' | 'SALES_STATUS' | 'AUTOMATION_STATUS';
  automation?: { paused: boolean; pausedAt: string | null };
}
