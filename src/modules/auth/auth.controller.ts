import { Logger } from '@nestjs/common';
import { trackingCookies } from './merchant-status.controller.js';
import { MerchantStatusService } from './merchant-status.service.js';
import {
  Body,
  Controller,
  Get,
  HttpCode,
  HttpStatus,
  Post,
  Req,
  Res,
  UseGuards,
} from '@nestjs/common';
import type { Request, Response } from 'express';
import { JwtAuthGuard } from '../../common/guards/jwt-auth.guard.js';
import { AuthService } from './auth.service.js';
import type { AuthenticatedRequestDto } from './dto/authenticated-request.dto.js';
import { LoginDto } from './dto/login.dto.js';
import { RegisterMerchantDto } from './dto/register-merchant.dto.js';
import { RegisterDto } from './dto/register.dto.js';

@Controller('auth')
export class AuthController {
  constructor(
    private readonly authService: AuthService,
    private readonly status: MerchantStatusService,
  ) {}

  @Post('register')
  register(@Body() dto: RegisterDto) {
    return this.authService.register(dto);
  }

  @Post('register/merchant')
  async registerMerchant(
    @Body() dto: RegisterMerchantDto,
    @Res({ passthrough: true }) res: Response,
  ) {
    const result = await this.authService.registerMerchant(dto);
    // Registration is committed. A tracking outage must not invite duplicate submissions.
    try {
      trackingCookies(res, await this.status.start(result.data.id));
    } catch {
      trackingCookies(res, null);
      Logger.warn(
        'Merchant registered without tracking cookies',
        AuthController.name,
      );
    }
    return result;
  }

  @Post('login')
  async login(
    @Body() dto: LoginDto,
    @Res({ passthrough: true }) res: Response,
  ) {
    const result = await this.authService.login(dto);
    this.setAuthCookies(res, result.accessToken, result.refreshToken);

    return {
      message: 'Login successful',
      data: {
        user: result.user,
      },
    };
  }

  @Post('refresh')
  @HttpCode(HttpStatus.OK)
  async refresh(
    @Req() req: Request,
    @Res({ passthrough: true }) res: Response,
  ) {
    const result = await this.authService.refresh(req.cookies?.refresh_token);
    this.setAuthCookies(res, result.accessToken, result.refreshToken);
    return { success: true, message: 'Access token refreshed successfully' };
  }

  // Logout does not need an active access token.
  // This allows users to clear cookies even after access-token expiry.
  @Post('logout')
  async logout(@Req() req: Request, @Res({ passthrough: true }) res: Response) {
    await this.authService.logout(
      req.cookies?.refresh_token,
      req.cookies?.access_token,
    );
    this.clearAuthCookies(res);

    return {
      message: 'Logout successful.',
    };
  }

  @Get('me')
  @UseGuards(JwtAuthGuard)
  async getMe(@Req() req: AuthenticatedRequestDto) {
    return this.authService.getMe(req.user.userId);
  }

  private setAuthCookies(
    res: Response,
    accessToken: string,
    refreshToken: string,
  ) {
    const isProduction = process.env.NODE_ENV === 'production';
    res.cookie('access_token', accessToken, {
      httpOnly: true,
      secure: isProduction,
      sameSite: 'lax',
      path: '/',
    });
    res.cookie('refresh_token', refreshToken, {
      httpOnly: true,
      secure: isProduction,
      sameSite: 'lax',
      path: '/',
    });
  }

  private clearAuthCookies(res: Response) {
    const isProduction = process.env.NODE_ENV === 'production';
    const options = {
      httpOnly: true,
      secure: isProduction,
      sameSite: 'lax' as const,
      path: '/',
    };
    res.clearCookie('access_token', options);
    res.clearCookie('refresh_token', options);
  }
}
