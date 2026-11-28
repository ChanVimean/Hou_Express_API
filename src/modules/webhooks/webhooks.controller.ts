import { Body, Controller, ForbiddenException, Get, Headers, HttpCode, Post, Query, Req } from '@nestjs/common';
import type { FacebookWebhookPayload } from './types/facebook-webhook.type.js';

import type { RawBodyRequest } from '@nestjs/common';
import type { Request } from 'express';
import { WebhooksService } from './webhooks.service.js';
@Controller('webhooks')
export class WebhooksController {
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
    const isValid = this.webhooksService.verifySignature(
      req.rawBody,
      signature,
    );

    if (!isValid) {
      throw new ForbiddenException('Invalid Meta webhook signature');
    }

    await this.webhooksService.handleWebhook(body);
    console.log(JSON.stringify(body, null, 2));
    return 'EVENT_RECEIVED';
  }
}
