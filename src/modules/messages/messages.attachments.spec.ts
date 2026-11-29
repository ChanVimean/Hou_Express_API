import { ForbiddenException, UnprocessableEntityException, UnsupportedMediaTypeException } from '@nestjs/common';
import { vi } from 'vitest';
import { MessagesService } from './messages.service.js';
import { ImageStorageService } from './image-storage.service.js';
import { UploadOperationService } from './upload-operation.service.js';

describe('Outgoing image messages', () => {
  const images = [1, 2].map((number) => ({
    id: `00000000-0000-4000-8000-00000000000${number}`,
    mimeType: 'image/png',
    fileName: `image-${number}.png`,
    originalName: `image-${number}.png`,
    size: 8,
    buffer: Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    url: `/api/v1/attachments/00000000-0000-4000-8000-00000000000${number}/download`,
  }));

  const makeService = () => {
    const tx = {
      message: {
        create: vi.fn(async ({ data }) => ({
          id: `db-${data.metaMessageId}`,
          ...data,
          agent: { id: data.agentId, name: 'Agent' },
        })),
      },
      conversation: { updateMany: vi.fn().mockResolvedValue({ count: 1 }) },
    };
    const prisma = {
      user: { findUnique: vi.fn().mockResolvedValue({ id: 'agent-1', status: 1, role: { name: 'ADMIN', permissions: [] } }) },
      conversation: { findUnique: vi.fn().mockResolvedValue({ id: 'conversation-1', pageId: 'page-1', customerPsid: 'psid-1', status: 'OPEN', page: { id: 'page-1', metaPageId: 'meta-page-1', isActive: true } }) },
      $transaction: vi.fn(async (callback) => callback(tx)),
    };
    const facebook = {
      uploadAttachment: vi.fn()
        .mockResolvedValueOnce({ attachment_id: 'meta-attachment-1' })
        .mockResolvedValueOnce({ attachment_id: 'meta-attachment-2' }),
      sendAttachmentMessage: vi.fn()
        .mockResolvedValueOnce({ message_id: 'mid-1' })
        .mockResolvedValueOnce({ message_id: 'mid-2' }),
      sendMultipleImages: vi.fn().mockResolvedValue({ message_id: 'mid-grouped' }),
      sendMessage: vi.fn(),
    };
    const storage = {
      storeAll: vi.fn().mockResolvedValue(images),
      removeAll: vi.fn().mockResolvedValue(undefined),
    };
    const gateway = { emitNewMessage: vi.fn() };
    const operations = new UploadOperationService();
    const messagingPolicy = {
      requireManualReply: vi.fn().mockResolvedValue({
        messaging: { messaging_type: 'RESPONSE' },
        canSend: true,
        mode: 'STANDARD',
      }),
    };
    const service = new MessagesService(
      prisma as never,
      gateway as never,
      {} as never,
      facebook as never,
      storage as never,
      operations,
      messagingPolicy as never,
    );
    return { service, tx, facebook, storage, gateway, operations, messagingPolicy };
  };

  it('sends and persists multiple images in order with the authenticated agent', async () => {
    const { service, tx, facebook, gateway } = makeService();
    const result = await service.sendAttachments(
      'conversation-1',
      [{} as never, {} as never],
      { type: 'image' },
      'agent-1',
    );

    expect(result.status).toBe('SUCCESS');
    expect(facebook.sendMultipleImages).toHaveBeenCalledWith({
      pageMetaId: 'meta-page-1',
      customerPsid: 'psid-1',
      attachmentIds: ['meta-attachment-1', 'meta-attachment-2'],
      messaging: { messaging_type: 'RESPONSE' },
    });
    expect(tx.message.create).toHaveBeenCalledTimes(1);
    expect(tx.message.create.mock.calls[0][0].data).toMatchObject({
      agentId: 'agent-1',
      metaMessageId: 'mid-grouped',
      senderType: 'AGENT',
      text: null,
    });
    expect(tx.conversation.updateMany.mock.calls.at(-1)?.[0].data.lastMessage).toBe('[2 Images]');
    expect(gateway.emitNewMessage).toHaveBeenCalledTimes(1);
  });

  it('sends one image and an optional caption as separate Meta messages', async () => {
    const { service, tx, facebook, storage } = makeService();
    storage.storeAll.mockResolvedValueOnce([images[0]]);
    facebook.sendMessage.mockResolvedValueOnce({ message_id: 'mid-caption' });

    const result = await service.sendAttachments(
      'conversation-1',
      [{} as never],
      { type: 'image', text: 'Optional caption' },
      'agent-1',
    );

    expect(result.status).toBe('SUCCESS');
    expect(facebook.sendAttachmentMessage).toHaveBeenCalledTimes(1);
    expect(facebook.sendMessage).toHaveBeenCalledWith({
      pageMetaId: 'meta-page-1',
      customerPsid: 'psid-1',
      text: 'Optional caption',
      messaging: { messaging_type: 'RESPONSE' },
    });
    expect(tx.message.create).toHaveBeenCalledTimes(2);
    expect(tx.conversation.updateMany.mock.calls.at(-1)?.[0].data.lastMessage).toBe('[Image]');
  });

  it('does not persist a grouped image message when the native send fails', async () => {
    const { service, facebook, storage } = makeService();
    facebook.sendMultipleImages.mockRejectedValueOnce(new ForbiddenException('rejected'));

    await expect(service.sendAttachments(
      'conversation-1',
      [{} as never, {} as never],
      { type: 'image' },
      'agent-1',
    )).rejects.toBeInstanceOf(ForbiddenException);
    expect(storage.removeAll).toHaveBeenCalledWith(images);
  });

  it('rejects a spoofed image MIME type based on its actual signature', async () => {
    const storage = new ImageStorageService();
    await expect(storage.storeAll([{
      originalname: 'fake.png',
      mimetype: 'image/png',
      size: 5,
      buffer: Buffer.from('hello'),
    }])).rejects.toBeInstanceOf(UnsupportedMediaTypeException);
  });

  it('sends multiple videos separately and uses the video preview', async () => {
    const { service, facebook, storage, tx } = makeService();
    const videos = images.map((image) => ({ ...image, mimeType: 'video/mp4', originalName: 'clip.mp4', type: 'video' as const }));
    storage.storeAll.mockResolvedValueOnce(videos);
    facebook.sendAttachmentMessage.mockReset()
      .mockResolvedValueOnce({ message_id: 'video-1' })
      .mockResolvedValueOnce({ message_id: 'video-2' });

    const result = await service.sendAttachments('conversation-1', [{} as never, {} as never], { type: 'video' }, 'agent-1');
    expect(result.status).toBe('SUCCESS');
    expect(facebook.sendAttachmentMessage.mock.calls.map((call) => call[0].type)).toEqual(['video', 'video']);
    expect(tx.conversation.updateMany.mock.calls.at(-1)?.[0].data.lastMessage).toBe('[2 Videos]');
  });

  it('stops before starting a Meta Send API request when attachment upload is cancelled', async () => {
    const { service, facebook, operations } = makeService();
    facebook.uploadAttachment.mockReset().mockImplementationOnce(async () => {
      operations.cancel('upload-cancel-1', 'agent-1', 'conversation-1');
      return { attachment_id: 'meta-attachment-1' };
    });

    await expect(service.sendAttachments(
      'conversation-1', [{} as never, {} as never], { type: 'image' }, 'agent-1', 'upload-cancel-1',
    )).rejects.toThrow('Upload was cancelled');
    expect(facebook.uploadAttachment).toHaveBeenCalledTimes(1);
    expect(facebook.sendMultipleImages).not.toHaveBeenCalled();
    expect(operations.status('upload-cancel-1', 'agent-1', 'conversation-1').status).toBe('CANCELLED');
  });

  it('does not start any Meta send when the operation was cancelled before processing', async () => {
    const { service, facebook, operations } = makeService();
    operations.cancel('upload-before-1', 'agent-1', 'conversation-1');

    await expect(service.sendAttachments(
      'conversation-1', [{} as never], { type: 'image' }, 'agent-1', 'upload-before-1',
    )).rejects.toThrow('Upload was cancelled before processing started');
    expect(facebook.uploadAttachment).not.toHaveBeenCalled();
    expect(facebook.sendAttachmentMessage).not.toHaveBeenCalled();
    expect(facebook.sendMultipleImages).not.toHaveBeenCalled();
  });

  it('stops at storage when cancellation arrives during temporary-file processing', async () => {
    const { service, facebook, storage, operations } = makeService();
    storage.storeAll.mockImplementationOnce(async () => {
      operations.cancel('upload-storage-1', 'agent-1', 'conversation-1');
      throw new Error('Upload was cancelled');
    });

    await expect(service.sendAttachments(
      'conversation-1', [{} as never], { type: 'image' }, 'agent-1', 'upload-storage-1',
    )).rejects.toThrow('Upload was cancelled');
    expect(facebook.uploadAttachment).not.toHaveBeenCalled();
    expect(facebook.sendAttachmentMessage).not.toHaveBeenCalled();
  });

  it('persists a confirmed Meta message when cancellation arrives after the provider confirms it', async () => {
    const { service, facebook, operations, tx, gateway, storage } = makeService();
    storage.storeAll.mockResolvedValueOnce([images[0]]);
    facebook.sendAttachmentMessage.mockReset().mockImplementationOnce(async () => {
      operations.cancel('upload-after-confirm-1', 'agent-1', 'conversation-1');
      return { message_id: 'confirmed-after-cancel' };
    });

    const result = await service.sendAttachments(
      'conversation-1', [{} as never], { type: 'image' }, 'agent-1', 'upload-after-confirm-1',
    );

    expect(result.status).toBe('SUCCESS');
    expect(tx.message.create.mock.calls[0][0].data.metaMessageId).toBe('confirmed-after-cancel');
    expect(gateway.emitNewMessage).toHaveBeenCalledTimes(1);
    expect(operations.status('upload-after-confirm-1', 'agent-1', 'conversation-1').status).toBe('ALREADY_SENT');
  });

  it('keeps a confirmed document and stops all remaining sends after cancellation', async () => {
    const { service, facebook, storage, tx, operations } = makeService();
    const documents = images.map((image, index) => ({
      ...image, mimeType: 'application/pdf', originalName: `document-${index + 1}.pdf`, type: 'file' as const,
    }));
    storage.storeAll.mockResolvedValueOnce(documents);
    facebook.sendAttachmentMessage.mockReset().mockImplementationOnce(async () => {
      operations.cancel('upload-docs-1', 'agent-1', 'conversation-1');
      return { message_id: 'document-mid-1' };
    });

    const result = await service.sendAttachments(
      'conversation-1', [{} as never, {} as never], { type: 'file' }, 'agent-1', 'upload-docs-1',
    );

    expect(result.status).toBe('PARTIAL_SUCCESS');
    expect(facebook.sendAttachmentMessage).toHaveBeenCalledTimes(1);
    expect(tx.message.create).toHaveBeenCalledTimes(1);
    expect(tx.message.create.mock.calls[0][0].data.metaMessageId).toBe('document-mid-1');
    expect(operations.status('upload-docs-1', 'agent-1', 'conversation-1')).toMatchObject({
      status: 'PARTIAL_SUCCESS', final: true,
    });
  });

  it('does not upload attachments when the messaging policy rejects the reply', async () => {
    const { service, facebook, storage, messagingPolicy } = makeService();
    messagingPolicy.requireManualReply.mockRejectedValueOnce(
      new UnprocessableEntityException('Human Agent replies are disabled', {
        errorCode: 'FACEBOOK_HUMAN_AGENT_DISABLED',
      }),
    );

    await expect(service.sendAttachments(
      'conversation-1',
      [{} as never],
      { type: 'image' },
      'agent-1',
    )).rejects.toBeInstanceOf(UnprocessableEntityException);
    expect(storage.storeAll).not.toHaveBeenCalled();
    expect(facebook.uploadAttachment).not.toHaveBeenCalled();
  });
});
