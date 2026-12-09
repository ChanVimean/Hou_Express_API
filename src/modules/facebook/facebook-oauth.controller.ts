import { BadRequestException, Controller, Get, Query, Req, Res, UseGuards } from '@nestjs/common';
import type { Request, Response } from 'express';
import { CurrentUser } from '../../common/decorators/current-user.decorator.js';
import { ConfigService } from '@nestjs/config';
import { FacebookConnectAuthGuard } from './facebook-connect-auth.guard.js';
import { FacebookOAuthService, OAUTH_STATE_TTL } from './facebook-oauth.service.js';

const STATE_COOKIE = 'facebook_oauth_state';
const stateCookieOptions = { httpOnly: true, sameSite: 'lax', path: '/facebook/pages/connect/callback' } as const;

@Controller('facebook/pages')
export class FacebookOAuthController {
  constructor(
    private readonly oauth: FacebookOAuthService,
    private readonly config: ConfigService,
    private readonly auth: FacebookConnectAuthGuard,
  ) {}

  @Get('connect')
  @UseGuards(FacebookConnectAuthGuard)
  async connect(@CurrentUser() user: { userId: string }, @Res() response: Response) {
    const url = new URL(await this.oauth.authorizationUrl(user.userId));
    response.cookie(STATE_COOKIE, url.searchParams.get('state')!, {
      ...stateCookieOptions, secure: process.env.NODE_ENV === 'production', maxAge: OAUTH_STATE_TTL,
    });
    response.redirect(url.toString());
  }

  @Get('connect/callback')
  async callback(
    @Query('code') code: string | undefined,
    @Query('state') state: string | undefined,
    @Query('error') error: string | undefined,
    @Req() request: Request,
    @Res() response: Response,
  ) {
    response.clearCookie(STATE_COOKIE, { ...stateCookieOptions, secure: process.env.NODE_ENV === 'production' });
    if (error) {
      response.redirect(this.successUrl('denied'));
      return;
    }
    try {
      if (!state || state !== request.cookies?.[STATE_COOKIE]) throw new BadRequestException('Invalid Facebook OAuth state');
      const user = await this.auth.authenticate(request, response);
      const result = await this.oauth.complete(code, state, user.userId);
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
