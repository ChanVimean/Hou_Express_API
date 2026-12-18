import type { FacebookAttachment, MessengerChannel } from '../../webhooks/types/facebook-webhook.type.js';

export interface IncomingMessage {
  channel: MessengerChannel;
  metaPageId: string;
  customerPsid: string;
  metaMessageId: string;

  text?: string;
  quickReplyPayload?: string;
  automationEligible?: boolean;
  attachments?: FacebookAttachment[];

  sentAt: Date;
}
