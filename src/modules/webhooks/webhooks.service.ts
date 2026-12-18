import { ForbiddenException, Injectable, Logger } from '@nestjs/common';
import { createHmac, timingSafeEqual } from 'crypto';
import { FacebookWebhookPayload } from './types/facebook-webhook.type.js';
import { ConfigService } from '@nestjs/config';
import { MessagesService } from '../messages/messages.service.js';
import { FacebookCommentsService } from '../facebook/comments/facebook-comments.service.js';

@Injectable()
export class WebhooksService {
   private readonly logger = new Logger(WebhooksService.name);
  constructor(
    private readonly configService: ConfigService,
    private readonly messagesService: MessagesService,
    private readonly facebookCommentsService: FacebookCommentsService,
  ) {}

  verifyWebhook(mode: string, token: string, challenge: string): string {
    const verifyToken =
      this.configService.getOrThrow<string>('META_VERIFY_TOKEN');

    if (
      mode === 'subscribe' &&
      token === verifyToken &&
      typeof challenge === 'string' &&
      challenge.length > 0
    ) {
      console.log('Webhook verified successfully');

      return challenge;
    }

    throw new ForbiddenException('Webhook verification failed');
  }
  // STEP 3: Verify POST request signature
  verifySignature(
    rawBody: Buffer | undefined,
    signature: string | undefined,
  ): boolean {
    if (!rawBody || !signature || !/^sha256=[a-f0-9]{64}$/i.test(signature)) {
      return false;
    }

    const appSecret = this.configService.getOrThrow<string>('META_APP_SECRET');

    const expectedSignature = createHmac('sha256', appSecret)
      .update(rawBody)
      .digest('hex');

    const expected = Buffer.from(expectedSignature, 'hex');

    const received = Buffer.from(signature.slice(7), 'hex');

    return (
      expected.length === received.length && timingSafeEqual(expected, received)
    );
  }

  async handleWebhook(body: FacebookWebhookPayload) {
    const development = process.env.NODE_ENV === 'development';
    const ignored = (reason: string, pageId?: string, category?: 'messaging' | 'standby' | 'feed') => {
      if (development) this.logger.debug({ event: 'facebook.webhook.event.ignored', reason, pageId, category });
    };
    if (body?.object !== 'page') {
      ignored('unsupported_object');
      return;
    }

    if (!Array.isArray(body.entry)) {
      ignored('invalid_entries');
      return;
    }

    const processed = new Set<string>();
    for (const entry of body.entry) {
      if (typeof entry?.id !== 'string' || !entry.id) {
        ignored('missing_page_id');
        continue;
      }

      const pageId = /^\d{1,32}$/.test(entry.id) && entry.id.trim() === entry.id ? entry.id : undefined;
      if (Array.isArray(entry.changes)) {
        if (development) this.logger.debug({
          event: 'facebook.webhook.received', stage: 'event_batch', pageId, category: 'feed', count: entry.changes.length,
        });
        const processing = this.facebookCommentsService.handleFeedChanges(entry.id, entry.changes);
        if (processing) await processing;
      } else if (entry.changes !== undefined) {
        ignored('invalid_changes', pageId, 'feed');
      }
      for (const channel of ['messaging', 'standby'] as const) {
        const events = entry[channel];
        if (!Array.isArray(events)) continue;
        if (development) this.logger.debug({
          event: 'facebook.webhook.received', stage: 'event_batch', pageId, category: channel, count: events.length,
        });

        for (const event of events) {
          const message = event?.message;
          if (!message && event?.postback && channel === 'messaging'
            && typeof event.sender?.id === 'string' && event.sender.id.trim()
            && event.sender.id !== entry.id && event.recipient?.id === entry.id
            && typeof event.postback.payload === 'string' && event.postback.payload.length > 0
            && event.postback.payload.length <= 1000 && Number.isFinite(event.timestamp)
            && !Number.isNaN(new Date(event.timestamp).getTime())) {
            await this.messagesService.acceptMessengerPostback({
              metaPageId: entry.id, customerPsid: event.sender.id, payload: event.postback.payload,
              sentAt: new Date(event.timestamp),
            });
            continue;
          }
          const ignoredReason = !message ? 'not_a_message'
            : message.is_echo || event.sender?.id === entry.id ? 'outgoing_message'
            : channel === 'standby' && event.recipient?.id !== entry.id ? 'wrong_recipient' : null;
          if (ignoredReason || !message) {
            ignored(ignoredReason ?? 'not_a_message', pageId, channel);
            continue;
          }

          if (typeof event.sender?.id !== 'string' || !event.sender.id.trim()
            || typeof message.mid !== 'string' || !message.mid.trim()
            || !Number.isFinite(event.timestamp)) {
            ignored('invalid_message', pageId, channel);
            continue;
          }

          const sentAt = new Date(event.timestamp);
          if (Number.isNaN(sentAt.getTime()) || processed.has(message.mid)) {
            ignored(Number.isNaN(sentAt.getTime()) ? 'invalid_timestamp' : 'duplicate_in_delivery', pageId, channel);
            continue;
          }

          // Both channels are inbound only. The database also deduplicates concurrent deliveries.
          const result = await this.messagesService.saveIncomingMessage({
            channel,
            metaPageId: entry.id,
            customerPsid: event.sender.id,
            metaMessageId: message.mid,
            text: typeof message.text === 'string' ? message.text : undefined,
            ...(event.recipient?.id !== entry.id ? { automationEligible: false } : {}),
            ...(channel === 'messaging' && event.recipient?.id === entry.id
              && typeof message.quick_reply?.payload === 'string'
              && message.quick_reply.payload.length <= 1000 && message.quick_reply.payload
              ? { quickReplyPayload: message.quick_reply.payload } : {}),
            attachments: Array.isArray(message.attachments) ? message.attachments : undefined,
            sentAt,
          });

          if (result.status !== 'IGNORED') processed.add(message.mid);
          if (result.status !== 'SAVED') {
            ignored(result.status === 'DUPLICATE' ? 'already_saved' : 'message_not_saved', pageId, channel);
          } else if (development) {
            this.logger.debug({
              event: 'facebook.webhook.received', stage: 'message_saved', pageId, category: channel,
            });
          }
        }
      }
    }
  }
}
