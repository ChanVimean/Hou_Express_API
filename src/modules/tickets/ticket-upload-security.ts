import {
  CanActivate,
  ExecutionContext,
  ForbiddenException,
  Injectable,
  NestInterceptor,
  CallHandler,
  HttpException,
  HttpStatus,
} from '@nestjs/common';
import type { Request } from 'express';
import type { AuthenticatedUser } from '../auth/types/authenticated-user.type.js';
import { Observable, finalize } from 'rxjs';

let activeTicketUploads = 0;

@Injectable()
export class TicketUploadConcurrencyInterceptor implements NestInterceptor {
  intercept(_context: ExecutionContext, next: CallHandler): Observable<unknown> {
    if (activeTicketUploads >= 4) {
      throw new HttpException('Ticket uploads are busy. Try again shortly.', HttpStatus.TOO_MANY_REQUESTS);
    }
    activeTicketUploads += 1;
    return next.handle().pipe(finalize(() => { activeTicketUploads -= 1; }));
  }
}

const WINDOW_MS = 60_000;
const MAX_UPLOADS_PER_WINDOW = 10;
const uploadsByUser = new Map<string, number[]>();

@Injectable()
export class TicketUploadRateLimitGuard implements CanActivate {
  canActivate(context: ExecutionContext) {
    const request = context.switchToHttp().getRequest<Request & { user?: AuthenticatedUser }>();
    const userId = request.user?.userId;
    if (!userId) return false;
    const now = Date.now();
    const recent = (uploadsByUser.get(userId) ?? []).filter((time) => now - time < WINDOW_MS);
    if (uploadsByUser.size > 10_000) {
      for (const [id, times] of uploadsByUser) {
        if (!times.some((time) => now - time < WINDOW_MS)) uploadsByUser.delete(id);
      }
    }
    if (recent.length >= MAX_UPLOADS_PER_WINDOW) {
      throw new HttpException('Upload limit reached. Try again in a minute.', HttpStatus.TOO_MANY_REQUESTS);
    }
    recent.push(now);
    uploadsByUser.set(userId, recent);
    return true;
  }
}

@Injectable()
export class TicketUploadCsrfGuard implements CanActivate {
  canActivate(context: ExecutionContext) {
    const request = context.switchToHttp().getRequest<Request>();
    const source = request.get('origin') ?? request.get('referer');
    if (!source) throw new ForbiddenException('Request origin is required');

    let origin: string;
    try {
      origin = new URL(source).origin;
    } catch {
      throw new ForbiddenException('Invalid request origin');
    }

    const configured = (process.env.CSRF_TRUSTED_ORIGINS ?? '')
      .split(',')
      .map((value) => value.trim())
      .filter(Boolean)
      .map((value) => {
        try { return new URL(value).origin; } catch { return ''; }
      })
      .filter(Boolean);

    const localDev = process.env.NODE_ENV !== 'production' &&
      ['localhost', '127.0.0.1', '::1'].includes(new URL(origin).hostname);
    if (!configured.includes(origin) && !localDev) {
      throw new ForbiddenException('Request origin is not trusted');
    }
    const fetchSite = request.get('sec-fetch-site');
    if (fetchSite === 'cross-site') throw new ForbiddenException('Cross-site uploads are not allowed');
    return true;
  }
}
