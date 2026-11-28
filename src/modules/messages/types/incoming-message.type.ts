import { FacebookAttachment } from "../../webhooks/types/facebook-webhook.type.js";

export interface IncomingMessage {
  metaPageId: string;
  customerPsid: string;
  metaMessageId: string;

  text?: string;
  attachments?: FacebookAttachment[];

  sentAt: Date;
}
