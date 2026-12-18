export interface FacebookWebhookPayload {
  object: string;
  entry: FacebookEntry[];
}

export type MessengerChannel = 'messaging' | 'standby';

export interface FacebookEntry {
  id: string;
  time: number;
  changes?: unknown[];
  messaging?: FacebookMessagingEvent[];
  standby?: FacebookMessagingEvent[];
}

export interface FacebookMessagingEvent {
  sender: {
    id: string;
  };

  recipient: {
    id: string;
  };

  timestamp: number;

  message?: FacebookMessage;
  postback?: { mid?: string; payload?: string };
}

export interface FacebookMessage {
  mid: string;
  text?: string;
  is_echo?: boolean;
  quick_reply?: { payload?: string };
  attachments?: FacebookAttachment[];
}

export interface FacebookAttachment {
  type: string;
  payload?: {
    url?: string;
  };
}
