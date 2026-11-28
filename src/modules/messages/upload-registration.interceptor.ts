import { CallHandler, ExecutionContext, Injectable, NestInterceptor } from '@nestjs/common';
import type { Request } from 'express';
import { finalize, Observable } from 'rxjs';
import { UploadOperationService } from './upload-operation.service.js';
import { uploadDiagnostic } from './upload-diagnostic.js';

type AuthenticatedRequest = Request & { user?: { userId?: string } };

@Injectable()
export class UploadRegistrationInterceptor implements NestInterceptor {
  constructor(private readonly uploads: UploadOperationService) {}

  intercept(context: ExecutionContext, next: CallHandler): Observable<unknown> {
    const request = context.switchToHttp().getRequest<AuthenticatedRequest>();
    const rawUploadId = request.headers['x-upload-id'];
    const uploadId = Array.isArray(rawUploadId) ? rawUploadId[0] : rawUploadId;
    const agentId = request.user?.userId;
    const rawConversationId = request.params.conversationId;
    const conversationId = Array.isArray(rawConversationId) ? rawConversationId[0] : rawConversationId;
    if (uploadId && agentId && conversationId) {
      uploadDiagnostic(uploadId, 'interceptor.request_seen', { conversationId, method: request.method, destroyed: request.destroyed });
      this.uploads.reserve(uploadId, agentId, conversationId, () => {
        uploadDiagnostic(uploadId, 'interceptor.incoming_request_abort');
        if (!request.destroyed) request.destroy();
      });
      request.once('aborted', () => this.uploads.abortFromIncomingRequest(uploadId));
    }
    return next.handle().pipe(finalize(() => {
      if (uploadId) this.uploads.finishUnregistered(uploadId);
      if (uploadId) uploadDiagnostic(uploadId, 'interceptor.finalize');
    }));
  }
}
