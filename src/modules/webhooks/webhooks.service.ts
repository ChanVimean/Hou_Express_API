import { ForbiddenException, Injectable, Logger } from '@nestjs/common';
import { createHmac, timingSafeEqual } from 'crypto';
import { FacebookWebhookPayload } from './types/facebook-webhook.type.js';
import { ConfigService } from '@nestjs/config';
import { MessagesService } from '../messages/messages.service.js';

@Injectable()
export class WebhooksService {
   private readonly logger = new Logger(WebhooksService.name);
  constructor(
    private readonly configService: ConfigService,
    private readonly messagesService: MessagesService,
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
    if (body?.object !== 'page') {
      return;
    }

    if (!Array.isArray(body.entry)) {
      return;
    }

    // Loop through Facebook Pages
    for (const entry of body.entry) {
      if (
        typeof entry?.id !== 'string' ||
        !entry.id ||
        !Array.isArray(entry.messaging)
      ) {
        continue;
      }

      // Loop through messaging events
      for (const event of entry.messaging) {
        // Ignore non-message events
        if (!event?.message) {
          continue;
        }

        // Ignore outgoing message echoes
        if (event.message.is_echo) {
          continue;
        }

        // Validate required information
        if (
          typeof event.sender?.id !== 'string' ||
          !event.sender.id ||
          typeof event.message.mid !== 'string' ||
          !event.message.mid ||
          !Number.isFinite(event.timestamp)
        ) {
          this.logger.warn('Invalid message event');

          continue;
        }

        const sentAt = new Date(event.timestamp);

        if (Number.isNaN(sentAt.getTime())) {
          continue;
        }

        // Extract message information
        const result = await this.messagesService.saveIncomingMessage({
          metaPageId: entry.id,

          customerPsid: event.sender.id,

          metaMessageId: event.message.mid,

          text:
            typeof event.message.text === 'string'
              ? event.message.text
              : undefined,

          attachments: Array.isArray(event.message.attachments)
            ? event.message.attachments
            : undefined,

          sentAt,
        });

        // Display storage result
        if (result.status === 'SAVED') {
          this.logger.log('Message saved to MySQL successfully');

          this.logger.log(`Conversation ID: ${result.conversationId}`);

          this.logger.log(`Message ID: ${result.message.id}`);
        }

        if (result.status === 'DUPLICATE') {
          this.logger.warn('Duplicate message skipped');
        }

        if (result.status === 'IGNORED') {
          this.logger.warn('Message ignored');
        }
      }
    }
  }
}
