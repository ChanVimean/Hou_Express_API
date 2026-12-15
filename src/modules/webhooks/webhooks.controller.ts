import { Body, Controller, ForbiddenException, Get, Headers, HttpCode, Logger, Post, Query, Req } from '@nestjs/common';
import type { FacebookWebhookPayload } from './types/facebook-webhook.type.js';

import type { RawBodyRequest } from '@nestjs/common';
import type { Request } from 'express';
import { WebhooksService } from './webhooks.service.js';
@Controller('webhooks')
export class WebhooksController {
  private readonly logger = new Logger(WebhooksController.name);

   constructor(private readonly webhooksService: WebhooksService) {}
  @Get()
  verifyWebhook(
    @Query('hub.mode') mode: string,
    @Query('hub.verify_token') token: string,
    @Query('hub.challenge') challenge: string,
  ) {
    return this.webhooksService.verifyWebhook(mode, token, challenge);
  }

  // STEP 3: Receive Messenger events
  @Post()
  @HttpCode(200)
  async receiveWebhook(
    @Req() req: RawBodyRequest<Request>,
    @Headers('x-hub-signature-256')
    signature: string | undefined,
    @Body() body: FacebookWebhookPayload,
  ): Promise<string> {
    const development = process.env.NODE_ENV === 'development';
    if (development) this.logger.debug({ event: 'facebook.webhook.received', stage: 'request' });

    let isValid: boolean;
    try {
      isValid = this.webhooksService.verifySignature(req.rawBody, signature);
    } catch (error) {
      if (development) this.logger.debug({ event: 'facebook.webhook.processing.failed', stage: 'signature_verification' });
      throw error;
    }

    if (!isValid) {
      if (development) this.logger.debug({
        event: 'facebook.webhook.signature.invalid',
        reason: !req.rawBody ? 'missing_raw_body' : !signature ? 'missing_signature' : 'signature_rejected',
      });
      throw new ForbiddenException('Invalid Meta webhook signature');
    }

    if (development) {
      const entries = Array.isArray(body?.entry) ? body.entry : [];
      this.logger.debug({
        event: 'facebook.webhook.received', stage: 'signature_verified',
        object: ['page', 'user', 'instagram', 'whatsapp_business_account'].includes(body?.object)
          ? body.object : 'unknown',
        hasMessaging: entries.some(entry => Array.isArray(entry?.messaging)),
        hasStandby: entries.some(entry => Array.isArray(entry?.standby)),
        hasChanges: entries.some(entry => Array.isArray(entry?.changes)),
      });
    }
    try {
      await this.webhooksService.handleWebhook(body);
    } catch (error) {
      if (development) this.logger.debug({ event: 'facebook.webhook.processing.failed', stage: 'event_processing' });
      throw error;
    }
    if (development) this.logger.debug({ event: 'facebook.webhook.received', stage: 'processing_completed' });
    return 'EVENT_RECEIVED';
  }
}
