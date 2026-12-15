import { BadRequestException, Controller, Get, Logger, Query, Req, Res, UseGuards } from '@nestjs/common';
import type { Request, Response } from 'express';
import { CurrentUser } from '../../../common/decorators/current-user.decorator.js';
import { ConfigService } from '@nestjs/config';
import { logConnectFailure } from '../facebook-connect-diagnostics.js';
import { FacebookConnectAuthGuard } from './facebook-connect-auth.guard.js';
import { FacebookOAuthService, OAUTH_STATE_TTL } from './facebook-oauth.service.js';

const STATE_COOKIE = 'facebook_oauth_state';
const stateCookieOptions = { httpOnly: true, sameSite: 'lax', path: '/facebook/pages/connect/callback' } as const;

@Controller('facebook/pages')
export class FacebookOAuthController {
  private readonly logger = new Logger(FacebookOAuthController.name);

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
      logConnectFailure(this.logger, 'oauth_callback', 'authorization_denied', null, {
        code: request.query?.error_code,
        error_subcode: request.query?.error_subcode,
        fbtrace_id: request.query?.fbtrace_id,
      });
      response.redirect(this.successUrl('denied'));
      return;
    }
    try {
      if (!state || state !== request.cookies?.[STATE_COOKIE]) {
        logConnectFailure(this.logger, 'state_validation', 'missing_or_mismatched_state_cookie');
        throw new BadRequestException('Invalid Facebook OAuth state');
      }
      const user = await this.auth.authenticate(request, response);
      const result = await this.oauth.complete(code, state, user.userId);
      response.redirect(this.successUrl(result.connected > 0 ? 'connected' : 'error', result));
    } catch {
      logConnectFailure(this.logger, 'oauth_callback', 'callback_failed');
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
