import { UnprocessableEntityException } from '@nestjs/common';
import { vi } from 'vitest';
import { FacebookRequestAbortedError, FacebookSendService } from './facebook-send.service.js';

describe('FacebookSendService', () => {
  const config = {
    get: vi.fn((key: string) =>
      key === 'FACEBOOK_GRAPH_VERSION' ? 'v23.0' : 'page-access-token',
    ),
  };

  afterEach(() => {
    vi.unstubAllGlobals();
    vi.clearAllMocks();
  });

  it('returns Meta’s real message ID from a mocked send response', async () => {
    const fetchMock = vi.fn().mockResolvedValue({
      ok: true,
      json: async () => ({ recipient_id: 'customer-1', message_id: 'mid.1' }),
    });
    vi.stubGlobal('fetch', fetchMock);
    const service = new FacebookSendService(config as never);

    await expect(
      service.sendMessage({
        pageMetaId: 'page-1',
        customerPsid: 'customer-1',
        text: 'Hello customer',
      }),
    ).resolves.toEqual({ message_id: 'mid.1' });

    expect(fetchMock).toHaveBeenCalledWith(
      'https://graph.facebook.com/v23.0/page-1/messages',
      expect.objectContaining({ method: 'POST' }),
    );
  });

  it('maps a mocked Messenger window rejection to a safe client error', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValue({
        ok: false,
        status: 400,
        json: async () => ({ error: { code: 551 } }),
      }),
    );
    const service = new FacebookSendService(config as never);

    await expect(
      service.sendMessage({
        pageMetaId: 'page-1',
        customerPsid: 'customer-1',
        text: 'Hello customer',
      }),
    ).rejects.toBeInstanceOf(UnprocessableEntityException);
  });

  it('uploads image bytes and sends the returned reusable attachment ID', async () => {
    const fetchMock = vi.fn()
      .mockResolvedValueOnce({ ok: true, json: async () => ({ attachment_id: 'attachment-1' }) })
      .mockResolvedValueOnce({ ok: true, json: async () => ({ message_id: 'mid-image-1' }) });
    vi.stubGlobal('fetch', fetchMock);
    const service = new FacebookSendService(config as never);

    const uploaded = await service.uploadAttachment({
      pageMetaId: 'page-1',
      buffer: Buffer.from([1, 2, 3]),
      mimeType: 'image/png',
      fileName: 'safe.png',
      type: 'image',
    });
    await expect(service.sendImageMessage({
      pageMetaId: 'page-1',
      customerPsid: 'customer-1',
      attachmentId: uploaded.attachment_id,
    })).resolves.toEqual({ message_id: 'mid-image-1' });

    expect(fetchMock.mock.calls[0][0]).toContain('/page-1/message_attachments');
    const sendBody = JSON.parse(fetchMock.mock.calls[1][1].body as string);
    expect(sendBody.message.attachment.payload.attachment_id).toBe('attachment-1');
  });

  it.each([
    ['image/png', 'image', Buffer.from([0x89, 0x50, 0x4e, 0x47])],
    ['application/pdf', 'file', Buffer.from('%PDF-1.7')],
    ['application/vnd.openxmlformats-officedocument.wordprocessingml.document', 'file', Buffer.from([0x50, 0x4b, 0x03, 0x04])],
  ])('propagates %s as attachment.type=%s during upload', async (mimeType, type, bytes) => {
    const fetchMock = vi.fn().mockResolvedValue({ ok: true, json: async () => ({ attachment_id: 'attachment-typed' }) });
    vi.stubGlobal('fetch', fetchMock);
    const service = new FacebookSendService(config as never);
    await service.uploadAttachment({ pageMetaId: 'page-1', buffer: bytes, mimeType, fileName: `upload.${type === 'image' ? 'png' : 'pdf'}`, type: type as 'image' | 'file' });
    const form = fetchMock.mock.calls[0][1].body as FormData;
    const messageMetadata = form.get('message');
    expect(typeof messageMetadata).toBe('string');
    const metadata = JSON.parse(messageMetadata as string);
    expect(metadata.attachment.type).toBe(type);
  });

  it('uploads MP4 metadata as attachment.type=video and sends it as a video', async () => {
    const fetchMock = vi.fn()
      .mockResolvedValueOnce({ ok: true, json: async () => ({ attachment_id: 'video-attachment' }) })
      .mockResolvedValueOnce({ ok: true, json: async () => ({ message_id: 'video-message' }) });
    vi.stubGlobal('fetch', fetchMock);
    const service = new FacebookSendService(config as never);
    const mp4 = Buffer.from([0, 0, 0, 24, 0x66, 0x74, 0x79, 0x70, 0x6d, 0x70, 0x34, 0x32]);

    await service.uploadAttachment({ pageMetaId: 'page-1', buffer: mp4, mimeType: 'video/mp4', fileName: 'clip.mp4', type: 'video' });
    const uploadForm = fetchMock.mock.calls[0][1].body as FormData;
    const messageMetadata = uploadForm.get('message');
    expect(typeof messageMetadata).toBe('string');
    expect(JSON.parse(messageMetadata as string).attachment.type).toBe('video');
    await expect(service.sendVideoMessage({ pageMetaId: 'page-1', customerPsid: 'customer-1', attachmentId: 'video-attachment' })).resolves.toEqual({ message_id: 'video-message' });
    expect(JSON.parse(fetchMock.mock.calls[1][1].body as string).message.attachment.type).toBe('video');
  });

  it.each([
    ['audio/mpeg', 'voice.mp3', Buffer.from('ID3audio')],
    ['audio/mp4', 'voice.m4a', Buffer.from([0, 0, 0, 24, 0x66, 0x74, 0x79, 0x70, 0x4d, 0x34, 0x41, 0x20])],
  ])('uploads %s using Meta attachment.type=audio', async (mimeType, fileName, bytes) => {
    const fetchMock = vi.fn().mockResolvedValue({ ok: true, json: async () => ({ attachment_id: 'audio-attachment' }) });
    vi.stubGlobal('fetch', fetchMock);
    const service = new FacebookSendService(config as never);
    await service.uploadAttachment({ pageMetaId: 'page-1', buffer: bytes, mimeType, fileName, type: 'audio' });
    const form = fetchMock.mock.calls[0][1].body as FormData;
    const metadata = form.get('message');
    expect(JSON.parse(metadata as string).attachment.type).toBe('audio');
  });

  it('uses one native attachments-array request for multiple images', async () => {
    const fetchMock = vi.fn().mockResolvedValue({
      ok: true,
      json: async () => ({ message_id: 'mid-grouped' }),
    });
    vi.stubGlobal('fetch', fetchMock);
    const service = new FacebookSendService(config as never);

    await expect(service.sendMultipleImages({
      pageMetaId: 'page-1',
      customerPsid: 'customer-1',
      attachmentIds: ['meta-1', 'meta-2', 'meta-3'],
    })).resolves.toEqual({ message_id: 'mid-grouped' });

    const body = JSON.parse(fetchMock.mock.calls[0][1].body as string);
    expect(body.message.attachments.map((item: { payload: { attachment_id: string } }) => item.payload.attachment_id)).toEqual([
      'meta-1', 'meta-2', 'meta-3',
    ]);
  });

  it('passes the operation AbortSignal into a delayed attachment send fetch', async () => {
    let receivedSignal: AbortSignal | undefined;
    const fetchMock = vi.fn((_url: string, init: RequestInit) => new Promise((_resolve, reject) => {
      receivedSignal = init.signal ?? undefined;
      receivedSignal?.addEventListener('abort', () => reject(receivedSignal?.reason), { once: true });
    }));
    vi.stubGlobal('fetch', fetchMock);
    const service = new FacebookSendService(config as never);
    const controller = new AbortController();
    const request = service.sendAttachmentMessage({
      pageMetaId: 'page-1', customerPsid: 'customer-1', attachmentId: 'attachment-1',
      type: 'file', signal: controller.signal,
    });

    await vi.waitFor(() => expect(receivedSignal).toBeDefined());
    controller.abort('agent cancelled');
    await expect(request).rejects.toBeInstanceOf(FacebookRequestAbortedError);
    expect(receivedSignal?.aborted).toBe(true);
  });
});
