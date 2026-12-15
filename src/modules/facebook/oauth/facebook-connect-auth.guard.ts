import { CanActivate, ExecutionContext, Injectable, UnauthorizedException } from '@nestjs/common';
import { JwtService } from '@nestjs/jwt';
import type { Request, Response } from 'express';
import { AuthService } from '../../auth/auth.service.js';

type AuthenticatedRequest = Request & {
  cookies?: Record<string, string>;
  user?: { userId: string; email?: string; role?: string };
};

@Injectable()
export class FacebookConnectAuthGuard implements CanActivate {
  constructor(
    private readonly jwt: JwtService,
    private readonly auth: AuthService,
  ) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const request = context.switchToHttp().getRequest<AuthenticatedRequest>();
    request.user = await this.authenticate(request, context.switchToHttp().getResponse<Response>());
    return true;
  }

  async authenticate(request: Request, response: Response) {
    const accessUser = await this.readAccessUser(request.cookies?.access_token);
    if (accessUser) return accessUser;
    const refreshed = await this.auth.refresh(request.cookies?.refresh_token);
    this.setAuthCookies(response, refreshed.accessToken, refreshed.refreshToken);
    const user = await this.readAccessUser(refreshed.accessToken);
    if (!user) throw new UnauthorizedException('Active session is required');
    return user;
  }

  private async readAccessUser(token: string | undefined) {
    if (!token) return null;
    try {
      const payload = await this.jwt.verifyAsync<{ sub?: string; email?: string; role?: string }>(token);
      if (!payload.sub) return null;
      return { userId: payload.sub, email: payload.email, role: payload.role };
    } catch {
      return null;
    }
  }

  private setAuthCookies(response: Response, accessToken: string, refreshToken: string) {
    const isProduction = process.env.NODE_ENV === 'production';
    const options = { httpOnly: true, secure: isProduction, sameSite: 'lax' as const, path: '/' };
    response.cookie('access_token', accessToken, options);
    response.cookie('refresh_token', refreshToken, options);
  }
}
