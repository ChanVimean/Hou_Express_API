import {
  Body,
  UnauthorizedException,
  Controller,
  Get,
  Header,
  HttpCode,
  HttpException,
  HttpStatus,
  Ip,
  Post,
  Req,
  Res,
} from '@nestjs/common';
import type { CookieOptions, Request, Response } from 'express';
import { LoginDto } from './dto/login.dto.js';
import {
  MerchantStatusService,
  STATUS_SECONDS,
  type TrackingTokens,
} from './merchant-status.service.js';

const path = '/auth/register/merchant/status';
const cookie = 'merchant_status_token';

const refreshCookie = 'merchant_status_refresh';
export function trackingCookies(res: Response, tokens: TrackingTokens | null) {
  const options: CookieOptions = {
    path,
    httpOnly: true,
    secure: process.env.NODE_ENV === 'production',
    sameSite: 'lax',
  };
  if (!tokens) {
    res.clearCookie(cookie, options);
    res.clearCookie(refreshCookie, options);
    return;
  }
  const remaining = tokens.expiresAt.getTime() - Date.now();
  res.cookie(cookie, tokens.token, {
    ...options,
    maxAge: Math.min(STATUS_SECONDS * 1000, remaining),
  });
  res.cookie(refreshCookie, tokens.refresh, {
    ...options,
    expires: tokens.expiresAt,
  });
}

@Controller(path)
export class MerchantStatusController {
  private readonly attempts = new Map<string, number[]>();
  constructor(private readonly status: MerchantStatusService) {}

  private limit(ip: string) {
    const cutoff = Date.now() - 60_000;
    if (this.attempts.size >= 10000) {
      for (const [key, times] of this.attempts) {
        if (times[times.length - 1] <= cutoff) this.attempts.delete(key);
      }
    }
    const recent = (this.attempts.get(ip) ?? []).filter(
      (time) => time > cutoff,
    );
    if (
      recent.length >= 10 ||
      (!recent.length && this.attempts.size >= 10000)
    ) {
      throw new HttpException(
        'Try again in a minute.',
        HttpStatus.TOO_MANY_REQUESTS,
      );
    }
    this.attempts.set(ip, [...recent, Date.now()]);
  }

  @Post('verify')
  @HttpCode(HttpStatus.OK)
  @Header('Cache-Control', 'no-store')
  async verify(
    @Ip() ip: string,
    @Body() dto: LoginDto,
    @Res({ passthrough: true }) res: Response,
  ) {
    this.limit(ip);
    const { tokens, result } = await this.status.verify(dto);
    trackingCookies(res, tokens);
    return result;
  }

  @Get()
  @Header('Cache-Control', 'no-store')
  async current(
    @Req() req: Request,
    @Res({ passthrough: true }) res: Response,
  ) {
    const access = req.cookies?.[cookie];
    if (!access) return this.refresh(req, res);
    let result;
    try {
      result = await this.status.current(access);
    } catch (error) {
      if (
        error instanceof UnauthorizedException &&
        req.cookies?.[refreshCookie]
      )
        return this.refresh(req, res);
      throw error;
    }
    if (result.data.approvalStatus !== 'PENDING') trackingCookies(res, null);
    return result;
  }

  @Post('refresh')
  @HttpCode(HttpStatus.OK)
  @Header('Cache-Control', 'no-store')
  async refresh(
    @Req() req: Request,
    @Res({ passthrough: true }) res: Response,
  ) {
    const { tokens, result } = await this.status.refresh(
      req.cookies?.[refreshCookie],
    );
    trackingCookies(res, tokens);
    return result;
  }

  @Post('logout')
  @HttpCode(HttpStatus.OK)
  @Header('Cache-Control', 'no-store')
  async logout(@Req() req: Request, @Res({ passthrough: true }) res: Response) {
    await this.status.logout(
      req.cookies?.[cookie],
      req.cookies?.[refreshCookie],
    );
    trackingCookies(res, null);
    return { message: 'Logout successful.' };
  }
}
