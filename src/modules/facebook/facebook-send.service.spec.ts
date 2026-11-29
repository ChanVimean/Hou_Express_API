import {
  BadGatewayException,
  ForbiddenException,
  GatewayTimeoutException,
  HttpException,
  Logger,
  UnprocessableEntityException,
} from '@nestjs/common';
import { vi } from 'vitest';
import { FacebookRequestAbortedError, FacebookSendService } from './facebook-send.service.js';

async function expectFacebookError(
  promise: Promise<unknown>,
  exceptionType: abstract new (...args: never[]) => HttpException,
  errorCode: string,
  message: string,
) {
  const error = await promise.then(
    () => {
      throw new Error('expected Facebook send to fail');
    },
    (caught: unknown) => caught,
  );
  expect(error).toBeInstanceOf(exceptionType);
  expect(error).toMatchObject({ message });
  const response = (error as HttpException).getResponse();
  expect(response).toMatchObject({ message, errorCode });
  expect(JSON.stringify(response)).not.toMatch(/EAA|fbtrace|access_token|Bearer/i);
}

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
        text: 'Hello customer', messaging: { messaging_type: 'RESPONSE' },
      }),
    ).resolves.toEqual({ message_id: 'mid.1' });

    expect(fetchMock).toHaveBeenCalledWith(
      'https://graph.facebook.com/v23.0/page-1/messages',
      expect.objectContaining({ method: 'POST' }),
    );
    const body = JSON.parse(fetchMock.mock.calls[0][1].body as string);
    expect(body).toEqual({
      recipient: { id: 'customer-1' },
      messaging_type: 'RESPONSE',
      message: { text: 'Hello customer' },
    });
    expect(fetchMock.mock.calls[0][1].signal).toBeInstanceOf(AbortSignal);
  });

  it('maps a messaging-window subcode to a closed-window error, including HTTP 403', async () => {
    const errorSpy = vi.spyOn(Logger.prototype, 'error').mockImplementation(() => undefined);
    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValue({
        ok: false,
        status: 403,
        json: async () => ({
          error: {
            code: 10,
            error_subcode: 2018278,
            type: 'OAuthException',
            message: 'outside window access_token=EAABsupersecretvalue',
            fbtrace_id: 'trace-window',
            is_transient: false,
          },
        }),
      }),
    );
    const service = new FacebookSendService(config as never);

    await expectFacebookError(
      service.sendMessage({
        pageMetaId: 'page-1',
        customerPsid: 'customer-1',
        text: 'Hello customer', messaging: { messaging_type: 'RESPONSE' },
      }),
      UnprocessableEntityException,
      'FACEBOOK_MESSAGING_WINDOW_EXPIRED',
      'Facebook messaging window has closed for this recipient',
    );
    expect(errorSpy).toHaveBeenCalledTimes(1);
    const logged = String(errorSpy.mock.calls[0][0]);
    expect(logged).toContain('facebook.text_send.failed');
    expect(logged).toContain('trace-window');
    expect(logged).toContain('access_token=[redacted]');
    expect(logged).not.toContain('EAABsupersecretvalue');
    expect(logged).not.toContain('Hello customer');
    expect(logged).not.toContain('page-access-token');
    expect(logged).not.toContain('Bearer');
    errorSpy.mockRestore();
  });

  it.each([2534022, 2018065])('maps messaging-window subcode %s without treating code 10 as permission', async (subcode) => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue({
      ok: false,
      status: 400,
      json: async () => ({ error: { code: 10, error_subcode: subcode } }),
    }));
    const service = new FacebookSendService(config as never);
    await expectFacebookError(
      service.sendMessage({ pageMetaId: 'page-1', customerPsid: 'customer-1', text: 'Hello customer', messaging: { messaging_type: 'RESPONSE' } }),
      UnprocessableEntityException,
      'FACEBOOK_MESSAGING_WINDOW_EXPIRED',
      'Facebook messaging window has closed for this recipient',
    );
  });

  it('maps an invalid Page access token without exposing the Facebook body', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue({
      ok: false,
      status: 400,
      json: async () => ({ error: { code: 190, error_subcode: 463, message: 'Invalid OAuth access token.' } }),
    }));
    const service = new FacebookSendService(config as never);
    await expectFacebookError(
      service.sendMessage({ pageMetaId: 'page-1', customerPsid: 'customer-1', text: 'Hello customer', messaging: { messaging_type: 'RESPONSE' } }),
      BadGatewayException,
      'FACEBOOK_TOKEN_INVALID',
      'The configured Facebook Page access token is invalid, expired, or not authorized for this Page',
    );
  });

  it('maps a pages_messaging development-mode rejection separately from a local agent error', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue({
      ok: false,
      status: 403,
      json: async () => ({ error: { code: 200, error_subcode: 2018028, message: 'pages_messaging permission is required' } }),
    }));
    const service = new FacebookSendService(config as never);
    await expectFacebookError(
      service.sendMessage({ pageMetaId: 'page-1', customerPsid: 'customer-1', text: 'Hello customer', messaging: { messaging_type: 'RESPONSE' } }),
      ForbiddenException,
      'FACEBOOK_PERMISSION_DENIED',
      'Facebook denied permission for this Page request',
    );
  });

  it('does not treat code 10 without a window subcode as a closed messaging window', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue({
      ok: false,
      status: 400,
      json: async () => ({ error: { code: 10, message: 'Application does not have permission for this action' } }),
    }));
    const service = new FacebookSendService(config as never);
    await expectFacebookError(
      service.sendMessage({ pageMetaId: 'page-1', customerPsid: 'customer-1', text: 'Hello customer', messaging: { messaging_type: 'RESPONSE' } }),
      ForbiddenException,
      'FACEBOOK_PERMISSION_DENIED',
      'Facebook denied permission for this Page request',
    );
  });

  it('maps an unavailable recipient instead of a closed messaging window', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue({
      ok: false,
      status: 400,
      json: async () => ({ error: { code: 551, error_subcode: 1545041 } }),
    }));
    const service = new FacebookSendService(config as never);
    await expectFacebookError(
      service.sendMessage({ pageMetaId: 'page-1', customerPsid: 'customer-1', text: 'Hello customer', messaging: { messaging_type: 'RESPONSE' } }),
      UnprocessableEntityException,
      'FACEBOOK_RECIPIENT_UNAVAILABLE',
      'This Facebook recipient cannot receive messages right now',
    );
  });

  it.each([
    [{ code: 551 }],
    [{ code: 200, error_subcode: 1545041 }],
    [{ code: 10, error_subcode: 2018108 }],
    [{ code: 100, error_subcode: 2018001 }],
    [{ code: 100, error_subcode: 2534014 }],
  ])('maps recipient failure %j', async (error) => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue({
      ok: false,
      status: 400,
      json: async () => ({ error }),
    }));
    const service = new FacebookSendService(config as never);
    await expectFacebookError(
      service.sendMessage({ pageMetaId: 'page-1', customerPsid: 'customer-1', text: 'Hello customer', messaging: { messaging_type: 'RESPONSE' } }),
      UnprocessableEntityException,
      'FACEBOOK_RECIPIENT_UNAVAILABLE',
      'This Facebook recipient cannot receive messages right now',
    );
  });

  it.each([4, 17, 32, 613, 80006])('maps Facebook rate-limit code %s', async (code) => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue({
      ok: false,
      status: 400,
      json: async () => ({ error: { code, error_subcode: code === 613 ? 2534040 : undefined } }),
    }));
    const service = new FacebookSendService(config as never);
    await expectFacebookError(
      service.sendMessage({ pageMetaId: 'page-1', customerPsid: 'customer-1', text: 'Hello customer', messaging: { messaging_type: 'RESPONSE' } }),
      HttpException,
      'FACEBOOK_RATE_LIMITED',
      'Facebook is rate limiting Page messages',
    );
  });

  it('maps a request timeout separately from a network failure', async () => {
    vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new DOMException('The operation was aborted due to timeout', 'TimeoutError')));
    const service = new FacebookSendService(config as never);
    await expectFacebookError(
      service.sendMessage({ pageMetaId: 'page-1', customerPsid: 'customer-1', text: 'Hello customer', messaging: { messaging_type: 'RESPONSE' } }),
      GatewayTimeoutException,
      'FACEBOOK_REQUEST_TIMEOUT',
      'Facebook send request timed out',
    );
  });

  it('maps a network failure without sending the customer text to the log', async () => {
    const errorSpy = vi.spyOn(Logger.prototype, 'error').mockImplementation(() => undefined);
    vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new TypeError('fetch failed')));
    const service = new FacebookSendService(config as never);
    await expectFacebookError(
      service.sendMessage({ pageMetaId: 'page-1', customerPsid: 'customer-1', text: 'Hello customer', messaging: { messaging_type: 'RESPONSE' } }),
      BadGatewayException,
      'FACEBOOK_SEND_FAILED',
      'Unable to reach Facebook Messenger',
    );
    expect(String(errorSpy.mock.calls[0][0])).toContain('network_error');
    expect(String(errorSpy.mock.calls[0][0])).not.toContain('Hello customer');
    errorSpy.mockRestore();
  });

  it('keeps an aborted text send distinct from a timeout', async () => {
    let receivedSignal: AbortSignal | undefined;
    vi.stubGlobal('fetch', vi.fn((_url: string, init: RequestInit) => new Promise((_resolve, reject) => {
      receivedSignal = init.signal ?? undefined;
      receivedSignal?.addEventListener('abort', () => reject(receivedSignal?.reason), { once: true });
    })));
    const service = new FacebookSendService(config as never);
    const controller = new AbortController();
    const request = service.sendMessage({
      pageMetaId: 'page-1',
      customerPsid: 'customer-1',
      text: 'Hello customer', messaging: { messaging_type: 'RESPONSE' },
      signal: controller.signal,
    });
    await vi.waitFor(() => expect(receivedSignal).toBeDefined());
    controller.abort('agent cancelled');
    await expect(request).rejects.toBeInstanceOf(FacebookRequestAbortedError);
    expect(receivedSignal?.aborted).toBe(true);
  });

  it('rejects a successful response that has no message id', async () => {
    const json = vi.fn(async () => ({ recipient_id: 'customer-1' }));
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue({ ok: true, status: 200, json }));
    const service = new FacebookSendService(config as never);
    await expectFacebookError(
      service.sendMessage({ pageMetaId: 'page-1', customerPsid: 'customer-1', text: 'Hello customer', messaging: { messaging_type: 'RESPONSE' } }),
      BadGatewayException,
      'FACEBOOK_SEND_FAILED',
      'Facebook did not return a message ID',
    );
    expect(json).toHaveBeenCalledTimes(1);
  });

  it('classifies an attachment send with the same Facebook error details', async () => {
    const json = vi.fn(async () => ({ error: { code: 10, error_subcode: 2534022, message: 'window closed' } }));
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue({ ok: false, status: 400, json }));
    const service = new FacebookSendService(config as never);
    await expectFacebookError(
      service.sendImageMessage({ pageMetaId: 'page-1', customerPsid: 'customer-1', attachmentId: 'attachment-1', messaging: { messaging_type: 'RESPONSE' } }),
      UnprocessableEntityException,
      'FACEBOOK_MESSAGING_WINDOW_EXPIRED',
      'Facebook messaging window has closed for this recipient',
    );
    expect(json).toHaveBeenCalledTimes(1);
  });

  it('does not treat subcode 2534014 as a top-level messaging-window code', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue({
      ok: false,
      status: 400,
      json: async () => ({ error: { code: 2534014 } }),
    }));
    const service = new FacebookSendService(config as never);
    await expectFacebookError(
      service.sendMessage({ pageMetaId: 'page-1', customerPsid: 'customer-1', text: 'Hello customer', messaging: { messaging_type: 'RESPONSE' } }),
      BadGatewayException,
      'FACEBOOK_SEND_FAILED',
      'Facebook rejected the message',
    );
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
      messaging: { messaging_type: 'RESPONSE' },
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
    await expect(service.sendVideoMessage({ pageMetaId: 'page-1', customerPsid: 'customer-1', attachmentId: 'video-attachment', messaging: { messaging_type: 'RESPONSE' } })).resolves.toEqual({ message_id: 'video-message' });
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
      messaging: { messaging_type: 'RESPONSE' },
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
      pageMetaId: 'page-1', customerPsid: 'customer-1', attachmentId: 'attachment-1', messaging: { messaging_type: 'RESPONSE' },
      type: 'file', signal: controller.signal,
    });

    await vi.waitFor(() => expect(receivedSignal).toBeDefined());
    controller.abort('agent cancelled');
    await expect(request).rejects.toBeInstanceOf(FacebookRequestAbortedError);
    expect(receivedSignal?.aborted).toBe(true);
  });

  it('sends a Human Agent text payload only when the backend supplies that messaging value', async () => {
    const fetchMock = vi.fn().mockResolvedValue({
      ok: true,
      json: async () => ({ message_id: 'mid.human' }),
    });
    vi.stubGlobal('fetch', fetchMock);
    const service = new FacebookSendService(config as never);

    await service.sendMessage({
      pageMetaId: 'page-1',
      customerPsid: 'customer-1',
      text: 'We have investigated your delivery issue.',
      messaging: { messaging_type: 'MESSAGE_TAG', tag: 'HUMAN_AGENT' },
    });

    expect(JSON.parse(fetchMock.mock.calls[0][1].body as string)).toEqual({
      recipient: { id: 'customer-1' },
      messaging_type: 'MESSAGE_TAG',
      tag: 'HUMAN_AGENT',
      message: { text: 'We have investigated your delivery issue.' },
    });
  });

  it('sends a Human Agent image payload without tagging the upload request', async () => {
    const fetchMock = vi.fn()
      .mockResolvedValueOnce({ ok: true, json: async () => ({ attachment_id: 'meta-image' }) })
      .mockResolvedValueOnce({ ok: true, json: async () => ({ message_id: 'mid-image' }) });
    vi.stubGlobal('fetch', fetchMock);
    const service = new FacebookSendService(config as never);
    await service.uploadAttachment({
      pageMetaId: 'page-1',
      buffer: Buffer.from([1]),
      mimeType: 'image/png',
      fileName: 'safe.png',
      type: 'image',
    });
    await service.sendImageMessage({
      pageMetaId: 'page-1',
      customerPsid: 'customer-1',
      attachmentId: 'meta-image',
      messaging: { messaging_type: 'MESSAGE_TAG', tag: 'HUMAN_AGENT' },
    });
    const uploadMetadata = JSON.parse((fetchMock.mock.calls[0][1].body as FormData).get('message') as string);
    expect(uploadMetadata.messaging_type).toBeUndefined();
    expect(uploadMetadata.tag).toBeUndefined();
    expect(JSON.parse(fetchMock.mock.calls[1][1].body as string)).toEqual({
      recipient: { id: 'customer-1' },
      messaging_type: 'MESSAGE_TAG',
      tag: 'HUMAN_AGENT',
      message: { attachment: { type: 'image', payload: { attachment_id: 'meta-image' } } },
    });
  });

  it('keeps a missing Human Agent permission distinct from a closed messaging window', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue({
      ok: false,
      status: 400,
      json: async () => ({ error: { code: 10, error_subcode: 2534044, message: "App doesn't have Human Agent Tag Access." } }),
    }));
    const service = new FacebookSendService(config as never);
    await expectFacebookError(
      service.sendMessage({
        pageMetaId: 'page-1',
        customerPsid: 'customer-1',
        text: 'Hello customer',
        messaging: { messaging_type: 'MESSAGE_TAG', tag: 'HUMAN_AGENT' },
      }),
      UnprocessableEntityException,
      'FACEBOOK_HUMAN_AGENT_PERMISSION_REQUIRED',
      'Facebook has not granted Human Agent access for this app',
    );
  });
});
