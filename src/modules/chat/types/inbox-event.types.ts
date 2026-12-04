export interface NewMessageEvent {
  pageId: string;
  conversationId: string;
  messageId: string;
}

export interface ConversationUpdatedEvent {
  pageId: string;
  conversationId: string;
  messageId?: string;
  unseenMessageCount?: number;
  reason: 'COMMUNICATION' | 'SALES_STATUS';
}
