import { Controller, Get, Query, Res, UseGuards } from '@nestjs/common';
import type { Response } from 'express';
import { CurrentUser } from '../../common/decorators/current-user.decorator.js';
import { ConfigService } from '@nestjs/config';
import { FacebookConnectAuthGuard } from './facebook-connect-auth.guard.js';
import { FacebookOAuthService } from './facebook-oauth.service.js';

@Controller('facebook/pages')
export class FacebookOAuthController {
  constructor(
    private readonly oauth: FacebookOAuthService,
    private readonly config: ConfigService,
  ) {}

  @Get('connect')
  @UseGuards(FacebookConnectAuthGuard)
  connect(@CurrentUser() user: { userId: string }, @Res() response: Response) {
    response.redirect(this.oauth.authorizationUrl(user.userId));
  }

  @Get('connect/callback')
  async callback(
    @Query('code') code: string | undefined,
    @Query('state') state: string | undefined,
    @Query('error') error: string | undefined,
    @Res() response: Response,
  ) {
    if (error) {
      response.redirect(this.successUrl('denied'));
      return;
    }
    try {
      const result = await this.oauth.complete(code, state);
      response.redirect(this.successUrl('connected', result));
    } catch {
      response.redirect(this.successUrl('error'));
    }
  }

  private successUrl(status: 'connected' | 'denied' | 'error', result?: { connected: number; failed: number }) {
    const target = new URL(this.config.get<string>('FACEBOOK_OAUTH_SUCCESS_URL') ?? 'http://localhost:3000');
    target.searchParams.set('facebook', status);
    if (result) {
      target.searchParams.set('connected', String(result.connected));
      target.searchParams.set('failed', String(result.failed));
    }
    return target.toString();
  }
}
