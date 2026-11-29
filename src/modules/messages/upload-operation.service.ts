import { ConflictException, Injectable, NotFoundException } from '@nestjs/common';
import { uploadDiagnostic } from './upload-diagnostic.js';

export type UploadStage =
  | 'PREPARING' | 'UPLOADING' | 'SENDING' | 'CANCEL_REQUESTED'
  | 'CANCELLED' | 'SENT' | 'PARTIAL_SUCCESS' | 'FAILED' | 'UNCERTAIN';

export type UploadResult = {
  successful: number;
  notAttempted: number;
  uncertain?: number;
  messageIds?: string[];
  error?: string;
};

export type UploadOperation = {
  uploadId: string;
  agentId: string;
  conversationId: string;
  pageId?: string;
  stage: UploadStage;
  activeStage: 'PREPARING' | 'UPLOADING' | 'SENDING';
  controller: AbortController;
  cancellationRequested: boolean;
  registered: boolean;
  abortIncomingRequest?: () => void;
  result?: UploadResult;
  expiresAt: number;
};

const RETENTION_MS = 30 * 60_000;
const TERMINAL = new Set<UploadStage>(['CANCELLED', 'SENT', 'PARTIAL_SUCCESS', 'FAILED', 'UNCERTAIN']);

@Injectable()
export class UploadOperationService {
  private readonly operations = new Map<string, UploadOperation>();

  /** Runs before Multer so cancellation can terminate the incoming multipart body. */
  reserve(uploadId: string, agentId: string, conversationId: string, abortIncomingRequest?: () => void) {
    uploadDiagnostic(uploadId, 'operation.reserve.start', { conversationId, hasAbortIncomingRequest: Boolean(abortIncomingRequest) });
    this.validate(uploadId);
    const existing = this.operations.get(uploadId);
    if (existing) {
      this.assertOwner(existing, agentId, conversationId);
      if (existing.cancellationRequested && !existing.registered) {
        existing.abortIncomingRequest = abortIncomingRequest;
        abortIncomingRequest?.();
        uploadDiagnostic(uploadId, 'operation.reserve.reused_cancelled', { stage: existing.stage, aborted: existing.controller.signal.aborted });
        return existing;
      }
      throw new ConflictException('uploadId is already in use');
    }
    const operation = this.create(uploadId, agentId, conversationId);
    operation.abortIncomingRequest = abortIncomingRequest;
    this.operations.set(uploadId, operation);
    this.scheduleExpiry(operation);
    uploadDiagnostic(uploadId, 'operation.registered_reserved', { stage: operation.stage, aborted: operation.controller.signal.aborted });
    return operation;
  }

  /** Adds the authorized Page without replacing the controller reserved earlier. */
  register(uploadId: string, agentId: string, conversationId: string, pageId: string) {
    this.validate(uploadId);
    const operation = this.operations.get(uploadId) ?? this.create(uploadId, agentId, conversationId);
    this.assertOwner(operation, agentId, conversationId);
    if (operation.registered) throw new ConflictException('uploadId is already in use');
    if (operation.cancellationRequested || operation.controller.signal.aborted) {
      operation.registered = true;
      operation.pageId = pageId;
      operation.abortIncomingRequest = undefined;
      this.operations.set(uploadId, operation);
      this.complete(uploadId, 'CANCELLED', {
        successful: 0,
        notAttempted: 0,
        error: 'Upload was cancelled before processing started',
      });
      uploadDiagnostic(uploadId, 'operation.registration_rejected_cancelled', { pageId, aborted: operation.controller.signal.aborted });
      throw new ConflictException('Upload was cancelled before processing started');
    }
    operation.registered = true;
    operation.pageId = pageId;
    operation.abortIncomingRequest = undefined;
    this.operations.set(uploadId, operation);
    uploadDiagnostic(uploadId, 'operation.registered', { stage: operation.stage, pageId, aborted: operation.controller.signal.aborted });
    return operation;
  }

  cancel(uploadId: string, agentId: string, conversationId: string, pageId?: string) {
    uploadDiagnostic(uploadId, 'cancel.received', { conversationId, pageId });
    this.validate(uploadId);
    let operation = this.operations.get(uploadId);
    if (!operation) {
      uploadDiagnostic(uploadId, 'cancel.operation_not_found_create_pending');
      operation = this.create(uploadId, agentId, conversationId);
      this.operations.set(uploadId, operation);
      this.scheduleExpiry(operation);
    } else {
      uploadDiagnostic(uploadId, 'cancel.operation_found', { stage: operation.stage, aborted: operation.controller.signal.aborted, registered: operation.registered });
      this.assertOwner(operation, agentId, conversationId);
      this.assertPage(operation, pageId);
      if (TERMINAL.has(operation.stage)) return this.toResponse(operation);
    }
    if (pageId) operation.pageId = pageId;
    operation.cancellationRequested = true;
    operation.stage = 'CANCEL_REQUESTED';
    if (!operation.controller.signal.aborted) operation.controller.abort('cancelled by agent');
    operation.abortIncomingRequest?.();
    uploadDiagnostic(uploadId, 'cancel.applied', { stage: operation.stage, aborted: operation.controller.signal.aborted });
    return this.toResponse(operation);
  }

  status(uploadId: string, agentId: string, conversationId: string, pageId?: string) {
    this.validate(uploadId);
    const operation = this.operations.get(uploadId);
    if (!operation) {
      uploadDiagnostic(uploadId, 'status.operation_not_found');
      throw new NotFoundException('Upload operation not found');
    }
    this.assertOwner(operation, agentId, conversationId);
    this.assertPage(operation, pageId);
    const response = this.toResponse(operation);
    uploadDiagnostic(uploadId, 'status.final_or_current', { stage: operation.stage, aborted: operation.controller.signal.aborted, final: response.final });
    return response;
  }

  get(uploadId: string) { return this.operations.get(uploadId); }

  beginStage(uploadId: string, stage: 'PREPARING' | 'UPLOADING' | 'SENDING') {
    const operation = this.operations.get(uploadId);
    if (!operation || TERMINAL.has(operation.stage)) return;
    operation.activeStage = stage;
    if (!operation.cancellationRequested) operation.stage = stage;
    uploadDiagnostic(uploadId, 'operation.stage_changed', { stage: operation.stage, activeStage: stage, aborted: operation.controller.signal.aborted, cancellationRequested: operation.cancellationRequested });
  }

  complete(
    uploadId: string,
    stage: 'CANCELLED' | 'SENT' | 'PARTIAL_SUCCESS' | 'FAILED' | 'UNCERTAIN',
    result?: UploadResult,
  ) {
    const operation = this.operations.get(uploadId);
    if (!operation || TERMINAL.has(operation.stage)) return;
    operation.stage = stage;
    operation.result = result;
    operation.abortIncomingRequest = undefined;
    this.scheduleExpiry(operation);
    uploadDiagnostic(uploadId, 'operation.completed', { stage, aborted: operation.controller.signal.aborted, result });
  }

  finishUnregistered(uploadId: string) {
    const operation = this.operations.get(uploadId);
    if (operation && !operation.registered && !TERMINAL.has(operation.stage)) {
      this.complete(
        uploadId,
        operation.cancellationRequested ? 'CANCELLED' : 'FAILED',
        { successful: 0, notAttempted: 0, error: operation.cancellationRequested ? undefined : 'Multipart request ended before processing' },
      );
    }
  }

  assertActive(uploadId: string) {
    if (this.operations.get(uploadId)?.controller.signal.aborted) {
      throw new ConflictException('Upload was cancelled');
    }
  }

  /** Converts a client disconnect during multipart parsing into the same cancellation signal. */
  abortFromIncomingRequest(uploadId: string) {
    const operation = this.operations.get(uploadId);
    if (!operation || TERMINAL.has(operation.stage)) return;
    operation.cancellationRequested = true;
    operation.stage = 'CANCEL_REQUESTED';
    if (!operation.controller.signal.aborted) operation.controller.abort('incoming request aborted');
    uploadDiagnostic(uploadId, 'operation.incoming_request_aborted', { registered: operation.registered, aborted: operation.controller.signal.aborted });
  }

  private create(uploadId: string, agentId: string, conversationId: string): UploadOperation {
    return {
      uploadId, agentId, conversationId, stage: 'PREPARING', activeStage: 'PREPARING',
      controller: new AbortController(), cancellationRequested: false, registered: false,
      expiresAt: Date.now() + RETENTION_MS,
    };
  }

  private toResponse(operation: UploadOperation) {
    return {
      uploadId: operation.uploadId,
      status: operation.stage === 'SENT' ? 'ALREADY_SENT' : operation.stage,
      stage: operation.stage,
      activeStage: operation.activeStage,
      final: TERMINAL.has(operation.stage),
      result: operation.result ?? null,
    };
  }

  private assertOwner(operation: UploadOperation, agentId: string, conversationId: string) {
    if (operation.agentId !== agentId || operation.conversationId !== conversationId) {
      throw new NotFoundException('Upload operation not found');
    }
  }

  private assertPage(operation: UploadOperation, pageId?: string) {
    if (pageId && operation.pageId && operation.pageId !== pageId) {
      throw new NotFoundException('Upload operation not found');
    }
  }

  private scheduleExpiry(operation: UploadOperation) {
    operation.expiresAt = Date.now() + RETENTION_MS;
    const expiresAt = operation.expiresAt;
    setTimeout(() => {
      const current = this.operations.get(operation.uploadId);
      if (current?.expiresAt === expiresAt) this.operations.delete(operation.uploadId);
    }, RETENTION_MS).unref();
  }

  private validate(uploadId: string) {
    if (!/^[A-Za-z0-9_-]{8,128}$/.test(uploadId)) throw new ConflictException('Invalid uploadId');
  }
}
