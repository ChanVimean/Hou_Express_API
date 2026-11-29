import { NotFoundException } from '@nestjs/common';
import { UploadOperationService } from './upload-operation.service.js';

describe('UploadOperationService', () => {
  it('cancels idempotently and retains terminal status', () => {
    const service = new UploadOperationService();
    service.register('upload-123', 'agent-1', 'conversation-1', 'page-1');
    expect(service.cancel('upload-123', 'agent-1', 'conversation-1').status).toBe('CANCEL_REQUESTED');
    expect(service.cancel('upload-123', 'agent-1', 'conversation-1').final).toBe(false);
    service.complete('upload-123', 'CANCELLED', { successful: 0, notAttempted: 1 });
    expect(service.cancel('upload-123', 'agent-1', 'conversation-1').status).toBe('CANCELLED');
  });

  it('rejects another agent cancelling an operation', () => {
    const service = new UploadOperationService();
    service.register('upload-123', 'agent-1', 'conversation-1', 'page-1');
    expect(() => service.cancel('upload-123', 'agent-2', 'conversation-1')).toThrow(NotFoundException);
  });

  it('rejects reuse when cancellation was requested before registration', () => {
    const service = new UploadOperationService();
    expect(service.cancel('upload-123', 'agent-1', 'conversation-1').status).toBe('CANCEL_REQUESTED');
    expect(() => service.register('upload-123', 'agent-1', 'conversation-1', 'page-1')).toThrow('Upload was cancelled before processing started');
    expect(service.status('upload-123', 'agent-1', 'conversation-1').status).toBe('CANCELLED');
  });

  it('turns an incoming multipart disconnect into an aborted operation', () => {
    const service = new UploadOperationService();
    service.register('upload-123', 'agent-1', 'conversation-1', 'page-1');
    service.abortFromIncomingRequest('upload-123');
    expect(service.get('upload-123')?.controller.signal.aborted).toBe(true);
    expect(service.status('upload-123', 'agent-1', 'conversation-1').status).toBe('CANCEL_REQUESTED');
  });

  it('does not report an in-flight Meta send as cancelled before its outcome is known', () => {
    const service = new UploadOperationService();
    service.register('upload-123', 'agent-1', 'conversation-1', 'page-1');
    service.beginStage('upload-123', 'SENDING');
    const response = service.cancel('upload-123', 'agent-1', 'conversation-1');
    expect(response).toMatchObject({ status: 'CANCEL_REQUESTED', activeStage: 'SENDING', final: false });
  });
});
