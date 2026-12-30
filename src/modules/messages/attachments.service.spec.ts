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
          id: 'message-1',
          conversationId: 'conversation-1',
          attachments: [
            {
              id: attachmentId,
              type: url.includes('.mp4') ? 'video' : 'image',
              payload: {
                url,
                ...(url.startsWith('/') ? { mimeType: url.includes('.mp4') ? 'video/mp4' : 'image/png' } : {}),
              },
            },
          ],
        }),
        update: vi.fn().mockResolvedValue({}),
      },
    };
    const messages = { getAuthorizedConversation: vi.fn().mockResolvedValue({}) };
    const imageStorage = { open: vi.fn(), persistFromBytes: vi.fn() };
    return { service: new AttachmentsService(prisma as never, messages as never, imageStorage as never), prisma, messages, imageStorage };
  };

  afterEach(() => {
    vi.unstubAllGlobals();
    vi.clearAllMocks();
  });

  it('persists a trusted Facebook image and streams the local copy', async () => {
    const { service, messages, imageStorage, prisma } = makeService();
    const bytes = Buffer.from([1, 2, 3]);
    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValue({
        ok: true,
        status: 200,
        headers: new Headers({
          'content-type': 'image/jpeg',
          'content-length': '3',
        }),
        arrayBuffer: async () => bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength),
      }),
    );
    imageStorage.persistFromBytes.mockResolvedValue({
      id: attachmentId,
      url: `/api/v1/attachments/${attachmentId}/download`,
      originalName: 'attachment.jpg',
      mimeType: 'image/jpeg',
      size: 3,
    });
    imageStorage.open.mockResolvedValue({
      stream: Readable.from(bytes),
      path: `${attachmentId}.jpg`,
      fileName: `${attachmentId}.jpg`,
      mimeType: 'image/jpeg',
      size: 3,
    });

    const file = await service.download(attachmentId, 'agent-1');
    const received: Buffer[] = [];
    for await (const chunk of file.stream) received.push(Buffer.from(chunk));

    expect(Buffer.concat(received)).toEqual(bytes);
    expect(file).toMatchObject({ contentType: 'image/jpeg' });
    expect(imageStorage.persistFromBytes).toHaveBeenCalled();
    expect(prisma.message.update).toHaveBeenCalled();
    expect(messages.getAuthorizedConversation).toHaveBeenCalledWith(
      'conversation-1',
      'agent-1',
      { allowClosed: true, access: 'view' },
    );
  });

  it('persists a trusted Facebook video and supports Range requests', async () => {
    const { service, imageStorage } = makeService('https://lookaside.fbsbx.com/clip.mp4');
    const bytes = Buffer.from('0123456789');
    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValue({
        ok: true,
        status: 200,
        headers: new Headers({
          'content-type': 'video/mp4',
          'content-length': String(bytes.length),
        }),
        arrayBuffer: async () => bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength),
      }),
    );
    imageStorage.persistFromBytes.mockResolvedValue({
      id: attachmentId,
      url: `/api/v1/attachments/${attachmentId}/download`,
      originalName: 'attachment.mp4',
      mimeType: 'video/mp4',
      size: bytes.length,
    });
    imageStorage.open.mockResolvedValue({
      stream: Readable.from(bytes),
      path: 'package.json',
      fileName: `${attachmentId}.mp4`,
      mimeType: 'video/mp4',
      size: bytes.length,
    });
    const file = await service.download(attachmentId, 'agent-1', 'bytes=2-5');
    expect(file).toMatchObject({ statusCode: 206, contentLength: 4, contentRange: 'bytes 2-5/10', contentType: 'video/mp4' });
    file.stream.resume();
  });

  it('accepts Meta CDN host variants used by incoming audio and video messages', async () => {
    const { service, imageStorage } = makeService('https://video.xx.fbcdn.net/clip.mp4');
    const bytes = Buffer.from('0123456789');
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue({
      ok: true,
      status: 200,
      headers: new Headers({ 'content-type': 'video/mp4', 'content-length': String(bytes.length) }),
      arrayBuffer: async () => bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength),
    }));
    imageStorage.persistFromBytes.mockResolvedValue({
      id: attachmentId, url: `/api/v1/attachments/${attachmentId}/download`,
      originalName: 'attachment.mp4', mimeType: 'video/mp4', size: bytes.length,
    });
    imageStorage.open.mockResolvedValue({
      stream: Readable.from(bytes), path: 'clip.mp4', fileName: 'clip.mp4', mimeType: 'video/mp4', size: bytes.length,
    });
    const file = await service.download(attachmentId, 'agent-1');
    expect(file).toMatchObject({ contentType: 'video/mp4', statusCode: 200 });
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
