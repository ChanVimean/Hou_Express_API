import { BadGatewayException } from '@nestjs/common';
import { vi } from 'vitest';
import { AttachmentsService } from './attachments.service.js';
import { Readable } from 'node:stream';

describe('AttachmentsService', () => {
  const attachmentId = 'a1111111-1111-4111-8111-111111111111';
  const makeService = (url = 'https://lookaside.fbsbx.com/image.jpg') => {
    const prisma = {
      message: {
        findFirst: vi.fn().mockResolvedValue({
          conversationId: 'conversation-1',
          attachments: [
            {
              id: attachmentId,
              type: 'image',
              payload: {
                url,
                ...(url.startsWith('/') ? { mimeType: 'image/png' } : {}),
              },
            },
          ],
        }),
      },
    };
    const messages = { getAuthorizedConversation: vi.fn().mockResolvedValue({}) };
    const imageStorage = { open: vi.fn() };
    return { service: new AttachmentsService(prisma as never, messages as never, imageStorage as never), prisma, messages, imageStorage };
  };

  afterEach(() => {
    vi.unstubAllGlobals();
    vi.clearAllMocks();
  });

  it('proxies a trusted image without returning its source URL', async () => {
    const { service, messages } = makeService();
    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValue({
        ok: true,
        status: 200,
        headers: new Headers({
          'content-type': 'image/jpeg',
          'content-length': '3',
        }),
        body: new ReadableStream({
          start(controller) {
            controller.enqueue(new Uint8Array([1, 2, 3]));
            controller.close();
          },
        }),
      }),
    );

    const file = await service.download(attachmentId, 'agent-1');
    const bytes: Buffer[] = [];
    for await (const chunk of file.stream) bytes.push(Buffer.from(chunk));

    expect(Buffer.concat(bytes)).toEqual(Buffer.from([1, 2, 3]));
    expect(file).toMatchObject({
      contentType: 'image/jpeg',
      fileName: `attachment-${attachmentId}.jpg`,
    });
    expect(messages.getAuthorizedConversation).toHaveBeenCalledWith(
      'conversation-1',
      'agent-1',
      { allowClosed: true },
    );
  });

  it('rejects an untrusted stored URL before making an outbound request', async () => {
    const { service } = makeService('http://127.0.0.1/private');
    const fetchMock = vi.fn();
    vi.stubGlobal('fetch', fetchMock);

    await expect(service.download(attachmentId, 'agent-1')).rejects.toBeInstanceOf(
      BadGatewayException,
    );
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('streams a privately stored outgoing image through the authenticated endpoint', async () => {
    const url = `/api/v1/attachments/${attachmentId}/download`;
    const { service, messages, imageStorage } = makeService(url);
    const localStream = Readable.from(Buffer.from([1, 2, 3]));
    imageStorage.open.mockResolvedValue({
      stream: localStream,
      fileName: `${attachmentId}.png`,
      mimeType: 'image/png',
      size: 3,
    });
    const file = await service.download(attachmentId, 'agent-1');

    expect(file).toMatchObject({ contentType: 'image/png', contentLength: 3 });
    expect(imageStorage.open).toHaveBeenCalledWith(attachmentId, 'image/png', undefined);
    expect(messages.getAuthorizedConversation).toHaveBeenCalled();
  });

  it('supports partial content ranges for a privately stored video', async () => {
    const { service, imageStorage } = makeService('/api/v1/attachments/' + attachmentId + '/download');
    imageStorage.open.mockResolvedValue({
      stream: Readable.from(Buffer.from('0123456789')),
      path: 'package.json',
      fileName: 'video.mp4',
      mimeType: 'video/mp4',
      size: 10,
    });
    const file = await service.download(attachmentId, 'agent-1', 'bytes=2-5');
    expect(file).toMatchObject({ statusCode: 206, contentLength: 4, contentRange: 'bytes 2-5/10' });
    file.stream.resume();
  });

  it('returns the complete local MP4 bytes with the correct metadata', async () => {
    const { service, imageStorage } = makeService('/api/v1/attachments/' + attachmentId + '/download');
    const bytes = Buffer.from('fake-mp4-bytes');
    imageStorage.open.mockResolvedValue({
      stream: Readable.from(bytes),
      path: 'video.mp4',
      fileName: 'clip.mp4',
      mimeType: 'video/mp4',
      size: bytes.length,
    });
    const file = await service.download(attachmentId, 'agent-1');
    const received: Buffer[] = [];
    for await (const chunk of file.stream) received.push(Buffer.from(chunk));
    expect(Buffer.concat(received)).toEqual(bytes);
    expect(file).toMatchObject({ contentType: 'video/mp4', statusCode: 200, contentLength: bytes.length });
  });

  it.each([
    ['image/jpeg', 'photo.jpg'],
    ['image/png', 'photo.png'],
    ['application/pdf', 'document.pdf'],
  ])('preserves local %s bytes and filename', async (mimeType, fileName) => {
    const { service, imageStorage } = makeService('/api/v1/attachments/' + attachmentId + '/download');
    const bytes = Buffer.from('stored-bytes');
    imageStorage.open.mockResolvedValue({
      stream: Readable.from(bytes), path: fileName, fileName, mimeType, size: bytes.length,
    });
    const file = await service.download(attachmentId, 'agent-1');
    const received: Buffer[] = [];
    for await (const chunk of file.stream) received.push(Buffer.from(chunk));
    expect(Buffer.concat(received)).toEqual(bytes);
    expect(file).toMatchObject({ contentType: mimeType, fileName, contentLength: bytes.length });
  });
});
